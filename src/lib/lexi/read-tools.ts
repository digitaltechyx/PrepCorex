import { adminDb } from "@/lib/firebase-admin";
import { isIntegrationInventorySource } from "@/lib/integration-inventory-sources";
import { assertLexiCanManageClient, loadManagedClientProfiles } from "@/lib/lexi/access";
import { getInboundShippingName } from "@/lib/inbound-shipping-name";
import {
  isPendingReceiveInventoryRequest,
  pendingReceiveRemainingQty,
} from "@/lib/admin-pending-receive";
import { getCalendarPartsInNJ } from "@/lib/nj-date";
import { isDefaultNj2Warehouse } from "@/lib/warehouse-display";
import type { InventoryRequest, UserProfile } from "@/types";

type InventoryExpiryHit = {
  productName: string;
  sku?: string;
  quantity: number;
  expiryDate: string;
  daysUntilExpiry: number;
  status: "expired" | "expiring_soon";
};

function ymdFromMs(ms: number): string | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function expiryMsFromValue(value: unknown): number {
  if (value == null || value === "") return 0;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return 0;
    const iso = /^\d{4}-\d{2}-\d{2}/.test(trimmed)
      ? `${trimmed.slice(0, 10)}T12:00:00`
      : trimmed;
    const ms = new Date(iso).getTime();
    return Number.isFinite(ms) ? ms : 0;
  }
  const sec = Number((value as { seconds?: number }).seconds);
  if (Number.isFinite(sec) && sec > 0) return sec * 1000;
  const ms = Number((value as { _seconds?: number })._seconds);
  if (Number.isFinite(ms) && ms > 0) return ms * 1000;
  return 0;
}

/** Collect product-level + FEFO/lot expiry dates for inventory expiry answers. */
function collectInventoryExpiryDates(data: Record<string, unknown>): Array<{
  expiryDate: string;
  quantity: number;
  ms: number;
}> {
  const out: Array<{ expiryDate: string; quantity: number; ms: number }> = [];
  const seen = new Set<string>();

  const push = (ms: number, quantity: number) => {
    const ymd = ymdFromMs(ms);
    if (!ymd) return;
    const key = `${ymd}|${quantity}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ expiryDate: ymd, quantity: Math.max(0, Math.floor(quantity) || 0), ms });
  };

  const topMs = expiryMsFromValue(data.expiryDate);
  if (topMs > 0) {
    push(topMs, Math.max(0, Math.floor(Number(data.quantity) || 0)));
  }

  const lots = Array.isArray(data.fefoLots)
    ? data.fefoLots
    : Array.isArray(data.lots)
      ? data.lots
      : [];
  for (const lot of lots) {
    if (!lot || typeof lot !== "object") continue;
    const row = lot as Record<string, unknown>;
    const ms = expiryMsFromValue(row.expiryDate ?? row.expiry);
    if (ms <= 0) continue;
    push(ms, Math.max(0, Math.floor(Number(row.quantity) || 0)));
  }

  return out;
}

function njTodayStartMs(): number {
  const { year, month, day } = getCalendarPartsInNJ(new Date());
  return new Date(year, month - 1, day, 0, 0, 0, 0).getTime();
}

function daysBetweenCalendar(fromMs: number, toMs: number): number {
  const from = new Date(fromMs);
  const to = new Date(toMs);
  const a = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const b = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((b - a) / 86_400_000);
}

function norm(value: string | undefined | null): string {
  return (value ?? "").trim().toLowerCase();
}

function displayName(user: UserProfile): string {
  return String(user.name ?? user.email ?? user.uid ?? "Unknown").trim();
}

export async function lexiFindClients(
  adminProfile: UserProfile,
  query: string
): Promise<Array<{ uid: string; name: string; email?: string }>> {
  const q = norm(query);
  const clients = await loadManagedClientProfiles(adminProfile);
  const filtered = clients.filter((u) => {
    if (!q) return true;
    const name = norm(u.name);
    const email = norm(u.email);
    return name.includes(q) || email.includes(q) || norm(u.uid).includes(q);
  });
  return filtered.slice(0, 10).map((u) => ({
    uid: u.uid!,
    name: displayName(u),
    email: u.email ?? undefined,
    note: "Always pass uid (not name) as clientUserId in later tools.",
  }));
}

export async function lexiFindProducts(
  adminProfile: UserProfile,
  clientUserId: string,
  query: string
): Promise<
  Array<{
    id: string;
    productName: string;
    sku?: string;
    quantity: number;
  }>
> {
  await assertLexiCanManageClient(adminProfile, clientUserId);
  const q = norm(query);
  const snap = await adminDb().collection(`users/${clientUserId}/inventory`).get();
  const items = snap.docs.map((d: FirebaseFirestore.QueryDocumentSnapshot) => ({
    id: d.id,
    ...d.data(),
  })) as Array<{
    id: string;
    productName?: string;
    sku?: string;
    quantity?: number;
    source?: string;
  }>;

  const filtered = items.filter((item) => {
    // Match Inventory page / outbound pickers — warehouse stock only (not Other Resources).
    if (isIntegrationInventorySource(item.source)) return false;
    if (!q) return true;
    return norm(item.productName).includes(q) || norm(item.sku).includes(q);
  });

  return filtered.slice(0, 15).map((item) => ({
    id: item.id,
    productName: String(item.productName ?? "Unknown"),
    sku: item.sku ? String(item.sku) : undefined,
    quantity: Math.max(0, Number(item.quantity) || 0),
  }));
}

/** Full inventory counts — never truncated. Use for "how many SKUs" / My inventory / expiry. */
export async function lexiSummarizeInventory(
  adminProfile: UserProfile,
  clientUserId: string,
  opts?: { includeMarketplace?: boolean; expiringWithinDays?: number }
): Promise<Record<string, unknown>> {
  await assertLexiCanManageClient(adminProfile, clientUserId);
  const snap = await adminDb().collection(`users/${clientUserId}/inventory`).get();
  const includeMarketplace = opts?.includeMarketplace === true;
  const expiringWithinDays = Math.max(
    1,
    Math.min(365, Math.floor(Number(opts?.expiringWithinDays) || 30))
  );
  const todayMs = njTodayStartMs();
  let totalUnits = 0;
  let inStockSkus = 0;
  let outOfStockSkus = 0;
  let marketplaceSkusExcluded = 0;
  let marketplaceUnitsExcluded = 0;
  let productsWithExpiry = 0;
  let expiredSkuCount = 0;
  let expiringSoonSkuCount = 0;
  const outOfStockExamples: Array<{ productName: string; sku?: string; quantity: number }> = [];
  const lowStockExamples: Array<{
    productName: string;
    sku?: string;
    quantity: number;
  }> = [];
  const expiredExamples: InventoryExpiryHit[] = [];
  const expiringSoonExamples: InventoryExpiryHit[] = [];

  for (const doc of snap.docs) {
    const data = doc.data() as Record<string, unknown>;
    const qty = Math.max(0, Number(data.quantity) || 0);
    const source = data.source != null ? String(data.source) : undefined;
    if (!includeMarketplace && isIntegrationInventorySource(source)) {
      marketplaceSkusExcluded += 1;
      marketplaceUnitsExcluded += qty;
      continue;
    }
    totalUnits += qty;
    const productName = String(data.productName ?? "Unknown");
    const sku = data.sku != null && String(data.sku).trim() ? String(data.sku) : undefined;
    const row = { productName, sku, quantity: qty };
    if (qty <= 0) {
      outOfStockSkus += 1;
      if (outOfStockExamples.length < 15) outOfStockExamples.push(row);
    } else {
      inStockSkus += 1;
      if (qty > 0 && qty <= 5 && lowStockExamples.length < 10) {
        lowStockExamples.push(row);
      }
    }

    const expiries = collectInventoryExpiryDates(data);
    if (expiries.length === 0) continue;
    productsWithExpiry += 1;

    let productHasExpired = false;
    let productHasExpiringSoon = false;
    for (const expiry of expiries) {
      const daysUntilExpiry = daysBetweenCalendar(todayMs, expiry.ms);
      if (daysUntilExpiry < 0) {
        productHasExpired = true;
        if (expiredExamples.length < 15) {
          expiredExamples.push({
            productName,
            sku,
            quantity: expiry.quantity || qty,
            expiryDate: expiry.expiryDate,
            daysUntilExpiry,
            status: "expired",
          });
        }
      } else if (daysUntilExpiry <= expiringWithinDays) {
        productHasExpiringSoon = true;
        if (expiringSoonExamples.length < 15) {
          expiringSoonExamples.push({
            productName,
            sku,
            quantity: expiry.quantity || qty,
            expiryDate: expiry.expiryDate,
            daysUntilExpiry,
            status: "expiring_soon",
          });
        }
      }
    }
    if (productHasExpired) expiredSkuCount += 1;
    if (productHasExpiringSoon) expiringSoonSkuCount += 1;
  }

  expiredExamples.sort((a, b) => a.daysUntilExpiry - b.daysUntilExpiry);
  expiringSoonExamples.sort((a, b) => a.daysUntilExpiry - b.daysUntilExpiry);

  const totalSkus = inStockSkus + outOfStockSkus;
  return {
    clientUserId,
    scope: includeMarketplace
      ? "all_inventory_including_marketplace_other_resources"
      : "warehouse_inventory_only",
    totalSkus,
    totalUnits,
    inStockSkus,
    outOfStockSkus,
    marketplaceSkusExcluded,
    marketplaceUnitsExcluded,
    outOfStockExamples,
    lowStockExamples,
    productsWithExpiry,
    expiredSkuCount,
    expiringSoonSkuCount,
    expiringWithinDays,
    expiredExamples,
    expiringSoonExamples,
    note: includeMarketplace
      ? "Totals include marketplace Other Resources (Shopify/eBay/Amazon/etc.). find_products is still capped at 15 search matches."
      : "Totals match the Inventory page: warehouse stock only. Marketplace Other Resources (Shopify/eBay/Amazon/etc.) are excluded. find_products only returns up to 15 search matches — never use that list length as total SKU count.",
    expiryNote:
      "Expiry uses product expiryDate and FEFO/lot expiry when present. expiredSkuCount = already past expiry; expiringSoonSkuCount = expires within expiringWithinDays (default 30). If both counts are 0 and productsWithExpiry is 0, no expiry dates are stored on inventory yet.",
    accuracyRule:
      "When reporting inventory size, ALWAYS use totalSkus / totalUnits / outOfStockSkus from this summary. For expiry / expired / expiring soon questions, ALWAYS use expiredSkuCount, expiringSoonSkuCount, expiredExamples, expiringSoonExamples. Default is warehouse-only unless the client explicitly asks to include marketplace / Other Resources.",
  };
}

export async function lexiGetInboundRequest(
  adminProfile: UserProfile,
  clientUserId: string,
  requestId?: string,
  productName?: string
): Promise<Record<string, unknown> | null> {
  await assertLexiCanManageClient(adminProfile, clientUserId);
  const col = adminDb().collection(`users/${clientUserId}/inventoryRequests`);

  if (requestId?.trim()) {
    const snap = await col.doc(requestId.trim()).get();
    if (!snap.exists) return null;
    return formatRequest(snap.id, snap.data()!);
  }

  const snap = await col.limit(50).get();
  const sorted = snap.docs.sort((a: FirebaseFirestore.QueryDocumentSnapshot, b: FirebaseFirestore.QueryDocumentSnapshot) => {
    const aSec = Number(a.data().requestedAt?.seconds ?? a.data().addDate?.seconds ?? 0);
    const bSec = Number(b.data().requestedAt?.seconds ?? b.data().addDate?.seconds ?? 0);
    return bSec - aSec;
  });
  const q = norm(productName);
  for (const doc of sorted) {
    const data = doc.data();
    if (!q) return formatRequest(doc.id, data);
    if (norm(data.productName).includes(q) || norm(data.sku).includes(q)) {
      return formatRequest(doc.id, data);
    }
  }
  return null;
}

function formatExpiryYmd(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || null;
  }
  const sec = Number((value as { seconds?: number }).seconds);
  if (!Number.isFinite(sec) || sec <= 0) return null;
  const d = new Date(sec * 1000);
  if (Number.isNaN(d.getTime())) return null;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function formatRequest(id: string, data: FirebaseFirestore.DocumentData): Record<string, unknown> {
  const expected =
    Number(data.receivedQuantity) ||
    Number(data.requestedQuantity) ||
    Number(data.quantity) ||
    0;
  const received = Math.max(0, Number(data.warehouseGoodReceivedQty) || 0);
  const remaining = Math.max(0, expected - received);
  const status = String(data.status ?? "");

  return {
    requestId: id,
    productName: data.productName ?? "",
    sku: data.sku ?? "",
    status,
    fulfillmentStatus: data.fulfillmentStatus ?? null,
    quantity: expected,
    remainingToReceive: remaining,
    productSubType: data.productSubType ?? null,
    inventoryType: data.inventoryType ?? "product",
    retailIdentifier: data.retailIdentifier ?? "",
    expiryDate: formatExpiryYmd(data.expiryDate),
    remarks: data.remarks ?? "",
    unitLengthIn: data.unitLengthIn ?? null,
    unitWidthIn: data.unitWidthIn ?? null,
    unitHeightIn: data.unitHeightIn ?? null,
    unitWeightLb: data.unitWeightLb ?? null,
    canUpdateWhilePending: status.toLowerCase() === "pending",
    note:
      status.toLowerCase() === "pending"
        ? "Client/admin can update fields while pending via propose_inbound_update (do not cancel+recreate for field edits)."
        : undefined,
  };
}

export async function lexiGetOutboundRequest(
  adminProfile: UserProfile,
  clientUserId: string,
  requestId?: string,
  productName?: string
): Promise<Record<string, unknown> | null> {
  await assertLexiCanManageClient(adminProfile, clientUserId);
  const col = adminDb().collection(`users/${clientUserId}/shipmentRequests`);

  if (requestId?.trim()) {
    const snap = await col.doc(requestId.trim()).get();
    if (!snap.exists) return null;
    return formatOutbound(snap.id, snap.data()!);
  }

  const snap = await col.limit(50).get();
  const sorted = snap.docs.sort(
    (a: FirebaseFirestore.QueryDocumentSnapshot, b: FirebaseFirestore.QueryDocumentSnapshot) => {
      const aSec = Number(a.data().requestedAt?.seconds ?? a.data().date?.seconds ?? 0);
      const bSec = Number(b.data().requestedAt?.seconds ?? b.data().date?.seconds ?? 0);
      return bSec - aSec;
    }
  );
  const q = norm(productName);
  for (const doc of sorted) {
    const data = doc.data();
    const first = Array.isArray(data.shipments) ? data.shipments[0] : null;
    const name = String(first?.productName ?? data.productName ?? "");
    const sku = String(first?.sku ?? "");
    if (!q) return formatOutbound(doc.id, data);
    if (norm(name).includes(q) || norm(sku).includes(q)) {
      return formatOutbound(doc.id, data);
    }
  }
  return null;
}

function formatOutbound(id: string, data: FirebaseFirestore.DocumentData): Record<string, unknown> {
  const summary = outboundShipmentSummary(data);
  return {
    requestId: id,
    status: data.status ?? "",
    shipmentType: data.shipmentType ?? "product",
    service: data.service ?? null,
    productName: summary.productName,
    sku: summary.lines[0]?.sku ?? "",
    productId: summary.lines[0]?.productId ?? "",
    lineCount: summary.lineCount,
    quantity: summary.totalLineQty,
    totalUnits: summary.totalUnits,
    lines: summary.lines,
    warehousePickStatus: data.warehousePickStatus ?? null,
    warehouseDispatchStatus: data.warehouseDispatchStatus ?? null,
    invoiceStatus: data.invoiceStatus ?? null,
    invoiceNumber: data.invoiceNumber ?? null,
  };
}

/** Same normalization as admin Notifications tabs. */
function normRequestStatus(status: unknown): string {
  return String(status ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^\w]/g, "")
    .replace(/_+/g, "_");
}

/** Notifications → Pending tab (awaiting admin approval). */
function isNotificationsPendingStatus(status: unknown): boolean {
  const s = normRequestStatus(status);
  return s === "pending" || s === "pending_approval";
}

function inboundRequestQty(data: FirebaseFirestore.DocumentData): number {
  return (
    Number(data.quantity) ||
    Number(data.requestedQty) ||
    Number(data.requestedQuantity) ||
    Number(data.receivedQuantity) ||
    0
  );
}

function outboundShipmentSummary(data: FirebaseFirestore.DocumentData): {
  productName: string;
  lineCount: number;
  totalLineQty: number;
  totalUnits: number;
  lines: Array<{
    productName: string;
    sku?: string;
    productId?: string;
    quantity: number;
    packOf: number;
    totalUnits: number;
  }>;
} {
  const shipments = Array.isArray(data.shipments) ? data.shipments : [];
  const lines = shipments.map((shipment) => {
    const quantity = Math.max(0, Number(shipment.quantity) || 0);
    const packOf = Math.max(1, Number(shipment.packOf) || 1);
    return {
      productName: String(shipment.productName ?? ""),
      sku: shipment.sku ? String(shipment.sku) : undefined,
      productId: shipment.productId ? String(shipment.productId) : undefined,
      quantity,
      packOf,
      totalUnits: quantity * packOf,
    };
  });
  const lineCount = lines.length;
  const totalLineQty = lines.reduce((sum, line) => sum + line.quantity, 0);
  const totalUnits = lines.reduce((sum, line) => sum + line.totalUnits, 0);
  const productName =
    lineCount === 0
      ? "Outbound request"
      : lineCount === 1
        ? lines[0].productName || "Outbound request"
        : `${lines[0].productName || "Outbound"} + ${lineCount - 1} more`;
  return { productName, lineCount, totalLineQty, totalUnits, lines };
}

async function loadMultiLineInboundBatchIds(
  db: FirebaseFirestore.Firestore,
  uid: string
): Promise<Set<string>> {
  const snap = await db.collection(`users/${uid}/inboundBatches`).get();
  return new Set(
    snap.docs
      .filter((d) => Number(d.data().totalLines || 0) > 1)
      .map((d) => d.id)
  );
}

async function loadMultiLineDisposeBatchIds(
  db: FirebaseFirestore.Firestore,
  uid: string
): Promise<Set<string>> {
  try {
    const snap = await db.collection(`users/${uid}/disposeBatches`).get();
    return new Set(
      snap.docs
        .filter((d) => Number(d.data().totalLines || 0) > 1)
        .map((d) => d.id)
    );
  } catch {
    return new Set();
  }
}

export async function lexiListPending(
  adminProfile: UserProfile,
  clientUserId: string
): Promise<Record<string, unknown>> {
  await assertLexiCanManageClient(adminProfile, clientUserId);
  const db = adminDb();
  const uid = clientUserId;
  const multiLineInboundBatchIds = await loadMultiLineInboundBatchIds(db, uid);
  const multiLineDisposeBatchIds = await loadMultiLineDisposeBatchIds(db, uid);

  async function pendingOf(
    path: string,
    type: string,
    nameOf: (data: FirebaseFirestore.DocumentData) => string,
    extra?: (data: FirebaseFirestore.DocumentData) => boolean,
    qtyOf?: (data: FirebaseFirestore.DocumentData) => number,
    mapExtra?: (id: string, data: FirebaseFirestore.DocumentData) => Record<string, unknown>
  ) {
    try {
      const snap = await db.collection(path).get();
      const rows = snap.docs
        .filter((d: FirebaseFirestore.QueryDocumentSnapshot) => {
          const data = d.data();
          if (extra && !extra(data)) return false;
          return isNotificationsPendingStatus(data.status);
        })
        .map((d: FirebaseFirestore.QueryDocumentSnapshot) => {
          const data = d.data();
          return {
            type,
            clientUserId: uid,
            requestId: d.id,
            status: data.status ?? "",
            productName: nameOf(data),
            quantity: qtyOf ? qtyOf(data) : inboundRequestQty(data),
            ...(mapExtra ? mapExtra(d.id, data) : {}),
          };
        });
      return {
        count: rows.length,
        items: rows.slice(0, 25),
      };
    } catch (error) {
      return {
        count: 0,
        items: [],
        error: error instanceof Error ? error.message : "lookup failed",
      };
    }
  }

  const inbound = await pendingOf(
    `users/${uid}/inventoryRequests`,
    "inbound",
    (d) => String(d.productName ?? d.newProductName ?? ""),
    (d) => {
      const batchId = String(d.batchId ?? "");
      if (batchId && multiLineInboundBatchIds.has(batchId)) return false;
      return true;
    }
  );

  const inboundBatches = await pendingOf(
    `users/${uid}/inboundBatches`,
    "inbound_batch",
    (d) => `Inbound batch (${Number(d.totalLines || 0)} lines)`,
    (d) => Number(d.totalLines || 0) > 1
  );

  const outbound = await pendingOf(
    `users/${uid}/shipmentRequests`,
    "outbound",
    (d) => outboundShipmentSummary(d).productName,
    undefined,
    (d) => outboundShipmentSummary(d).totalLineQty,
    (_id, d) => {
      const summary = outboundShipmentSummary(d);
      return {
        lineCount: summary.lineCount,
        totalUnits: summary.totalUnits,
        lines: summary.lines,
      };
    }
  );

  const returns = await pendingOf(
    `users/${uid}/productReturns`,
    "return",
    (d) => String(d.productName ?? d.newProductName ?? "")
  );
  const dispose = await pendingOf(
    `users/${uid}/disposeRequests`,
    "dispose",
    (d) => String(d.productName ?? ""),
    (d) => {
      const batchId = String(d.batchId ?? "");
      if (batchId && multiLineDisposeBatchIds.has(batchId)) return false;
      return true;
    }
  );
  const disposeBatches = await pendingOf(
    `users/${uid}/disposeBatches`,
    "dispose_batch",
    (d) => `Dispose batch (${Number(d.totalLines || 0)} lines)`,
    (d) => Number(d.totalLines || 0) > 1
  );
  const deletes = await pendingOf(
    `users/${uid}/deleteRequests`,
    "delete",
    (d) => String(d.productName ?? "")
  );
  const refunds = await pendingOf(
    `users/${uid}/labelRefundRequests`,
    "label_refund",
    () => "Label refund"
  );
  const topups = await pendingOf(
    `users/${uid}/labelWalletTopupRequests`,
    "label_topup",
    () => "Wallet top-up"
  );
  const apiFees = await pendingOf(
    `users/${uid}/labelApiFeePaymentRequests`,
    "label_api_fee",
    () => "API fee"
  );

  let quarantine: { count: number; items: Array<Record<string, unknown>> } = { count: 0, items: [] };
  try {
    const qSnap = await db.collection("quarantineRequests").where("userId", "==", uid).get();
    const items = qSnap.docs
      .filter((d: FirebaseFirestore.QueryDocumentSnapshot) =>
        isNotificationsPendingStatus(d.data().status)
      )
      .map((d: FirebaseFirestore.QueryDocumentSnapshot) => ({
        type: "quarantine",
        requestId: d.id,
        status: d.data().status,
        productName: String(d.data().productName ?? ""),
        quantity: inboundRequestQty(d.data()),
      }));
    quarantine = { count: items.length, items: items.slice(0, 25) };
  } catch {
    quarantine = { count: 0, items: [] };
  }

  let pendingReceive: { count: number; items: Array<Record<string, unknown>> } = { count: 0, items: [] };
  try {
    const snap = await db.collection(`users/${uid}/inventoryRequests`).get();
    const items = snap.docs
      .filter((d: FirebaseFirestore.QueryDocumentSnapshot) => {
        const data = d.data() as InventoryRequest;
        const batchId = String((data as InventoryRequest & { batchId?: string }).batchId ?? "");
        if (batchId && multiLineInboundBatchIds.has(batchId)) return false;
        return isPendingReceiveInventoryRequest(data);
      })
      .map((d: FirebaseFirestore.QueryDocumentSnapshot) => {
        const data = d.data() as InventoryRequest;
        return {
          type: "inbound_pending_receive",
          clientUserId: uid,
          requestId: d.id,
          status: data.status ?? "",
          fulfillmentStatus: data.fulfillmentStatus ?? null,
          productName: String(data.productName ?? (data as InventoryRequest & { newProductName?: string }).newProductName ?? ""),
          quantity: pendingReceiveRemainingQty(data),
        };
      })
      .filter((row: { quantity: number }) => Number(row.quantity) > 0);
    pendingReceive = { count: items.length, items: items.slice(0, 25) };
  } catch {
    pendingReceive = { count: 0, items: [] };
  }

  const totalPending =
    Number(inbound.count) +
    Number(inboundBatches.count) +
    Number(outbound.count) +
    Number(returns.count) +
    Number(dispose.count) +
    Number(disposeBatches.count) +
    Number(deletes.count) +
    Number(quarantine.count) +
    Number(refunds.count) +
    Number(topups.count) +
    Number(apiFees.count);

  const sections = [
    {
      heading: "Pending inbounds",
      count: Number(inbound.count) || 0,
      items: (inbound.items || []).slice(0, 10),
    },
    {
      heading: "Pending inbound batches",
      count: Number(inboundBatches.count) || 0,
      items: (inboundBatches.items || []).slice(0, 10),
    },
    {
      heading: "Pending outbounds",
      count: Number(outbound.count) || 0,
      items: (outbound.items || []).slice(0, 10),
    },
    {
      heading: "Pending product returns",
      count: Number(returns.count) || 0,
      items: (returns.items || []).slice(0, 10),
    },
    {
      heading: "Pending dispose",
      count: Number(dispose.count) || 0,
      items: (dispose.items || []).slice(0, 10),
    },
    {
      heading: "Pending dispose batches",
      count: Number(disposeBatches.count) || 0,
      items: (disposeBatches.items || []).slice(0, 10),
    },
    {
      heading: "Pending delete requests",
      count: Number(deletes.count) || 0,
      items: (deletes.items || []).slice(0, 10),
    },
    {
      heading: "Pending quarantine",
      count: Number(quarantine.count) || 0,
      items: (quarantine.items || []).slice(0, 10),
    },
    {
      heading: "Pending label refunds",
      count: Number(refunds.count) || 0,
      items: (refunds.items || []).slice(0, 10),
    },
    {
      heading: "Pending wallet top-ups",
      count: Number(topups.count) || 0,
      items: (topups.items || []).slice(0, 10),
    },
    {
      heading: "Pending API fee payments",
      count: Number(apiFees.count) || 0,
      items: (apiFees.items || []).slice(0, 10),
    },
    {
      heading: "Awaiting warehouse receive",
      count: Number(pendingReceive.count) || 0,
      items: (pendingReceive.items || []).slice(0, 10),
      note: "Approved inbound still waiting for warehouse receive (not in totalPending).",
    },
  ].filter((section) => section.count > 0);

  return {
    clientUserId: uid,
    totalPending,
    pendingReceive,
    inbound,
    inboundBatches,
    outbound,
    returns,
    dispose,
    disposeBatches,
    deletes,
    quarantine,
    labelRefunds: refunds,
    labelTopups: topups,
    labelApiFees: apiFees,
    sections,
    replyFormat:
      "Present professionally: start with totalPending, then each sections[].heading as a markdown heading, then bullet each item (product/name, qty, status, requestId). Skip empty sections. Mention awaiting warehouse receive separately if present.",
    note:
      "totalPending matches Admin → Notifications → Pending tab (awaiting approval). pendingReceive is separate (approved inbound awaiting warehouse receive). Outbound quantity comes from shipment lines, not the parent doc. Notifications rows labeled Unknown are orphaned under a wrong user path.",
  };
}

const PENDING_ITEM_KEYS = [
  "inbound",
  "inboundBatches",
  "outbound",
  "returns",
  "dispose",
  "disposeBatches",
  "deletes",
  "quarantine",
  "labelRefunds",
  "labelTopups",
  "labelApiFees",
] as const;

function flattenPendingItems(pending: Record<string, unknown>, limit = 12): Array<Record<string, unknown>> {
  const items: Array<Record<string, unknown>> = [];
  for (const key of PENDING_ITEM_KEYS) {
    const block = pending[key] as { items?: Array<Record<string, unknown>> } | undefined;
    if (block?.items?.length) items.push(...block.items);
  }
  return items.slice(0, limit);
}

/** Platform-wide pending across all managed clients (matches Notifications → Pending tab). */
export async function lexiListAllPending(
  adminProfile: UserProfile
): Promise<Record<string, unknown>> {
  const clients = await loadManagedClientProfiles(adminProfile);
  const BATCH_SIZE = 8;
  const byClient: Array<{
    clientUserId: string;
    clientUserName: string;
    totalPending: number;
    pendingReceiveCount: number;
    items: Array<Record<string, unknown>>;
  }> = [];

  let grandTotalPending = 0;
  let grandPendingReceive = 0;

  for (let i = 0; i < clients.length; i += BATCH_SIZE) {
    const chunk = clients.slice(i, i + BATCH_SIZE);
    const results = await Promise.all(
      chunk.map(async (client) => {
        const uid = String(client.uid ?? "").trim();
        if (!uid) return null;
        const pending = await lexiListPending(adminProfile, uid);
        const totalPending = Number(pending.totalPending) || 0;
        const pendingReceiveCount = Number(
          (pending.pendingReceive as { count?: number } | undefined)?.count
        ) || 0;
        return {
          clientUserId: uid,
          clientUserName: displayName(client),
          totalPending,
          pendingReceiveCount,
          items: flattenPendingItems(pending),
        };
      })
    );

    for (const row of results) {
      if (!row) continue;
      grandTotalPending += row.totalPending;
      grandPendingReceive += row.pendingReceiveCount;
      if (row.totalPending > 0) {
        byClient.push(row);
      }
    }
  }

  byClient.sort((a, b) => b.totalPending - a.totalPending || a.clientUserName.localeCompare(b.clientUserName));

  return {
    grandTotalPending,
    grandPendingReceive,
    clientsWithPending: byClient.length,
    managedClientCount: clients.length,
    byClient: byClient.slice(0, 25),
    note:
      "grandTotalPending matches Admin → Notifications → Pending tab across all managed clients. pendingReceive is separate (Notifications → Pending receive). When grandTotalPending > 0, never say there are no pending requests. Use list_pending_requests for one client's full breakdown.",
  };
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "object" && value !== null && "toDate" in value && typeof (value as { toDate: () => Date }).toDate === "function") {
    try {
      return (value as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return null;
    }
  }
  if (typeof value === "object" && value !== null && "seconds" in value) {
    const sec = Number((value as { seconds: number }).seconds);
    if (Number.isFinite(sec)) return new Date(sec * 1000).toISOString();
  }
  return String(value);
}

export async function lexiGetClientProfile(
  adminProfile: UserProfile,
  clientUserId: string
): Promise<Record<string, unknown> | null> {
  await assertLexiCanManageClient(adminProfile, clientUserId);
  const snap = await adminDb().collection("users").doc(clientUserId).get();
  if (!snap.exists) return null;
  const d = snap.data()!;
  const billing = d.outboundBilling as { prepcorexCreateInvoice?: boolean } | undefined;
  const prepcorexCreateInvoice = billing?.prepcorexCreateInvoice !== false;
  const assignedLocationIds: string[] = Array.isArray(d.locations)
    ? d.locations
        .map((id: unknown) => String(id || "").trim())
        .filter(Boolean)
    : [];
  const shippingName = getInboundShippingName({
    inboundShippingName:
      typeof d.inboundShippingName === "string" ? d.inboundShippingName : null,
  });
  const clientId = String(d.clientId ?? "").trim();

  // Match Dashboard "Shipment address": default inbound warehouse (isDefaultInbound / NJ-02),
  // not every historical location still listed on the user record.
  const clientOrgId = String(d.organizationId || "").trim();
  const clientOpsOn = d.organizationWarehouseOpsEnabled === true;
  const partnerClient = Boolean(clientOrgId) && clientOrgId !== "prepcorex";
  const locationsSnap =
    partnerClient && !clientOpsOn
      ? { docs: [] as Array<{ id: string; data: () => Record<string, unknown> }> }
      : partnerClient
        ? await adminDb().collection("locations").where("organizationId", "==", clientOrgId).get()
        : await adminDb().collection("locations").get();
  type LocBuilt = {
    locationId: string;
    locationName: string;
    active: boolean;
    isDefaultInbound: boolean;
    street1: string | null;
    street2: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
    country: string | null;
    shippingName: string;
    clientId: string | null;
    displayAddress: string | null;
  };
  const activeLocations: LocBuilt[] = [];
  for (const locDoc of locationsSnap.docs) {
    const loc = locDoc.data() as Record<string, unknown>;
    if (loc.active === false) continue;
    const locOrg = String(loc.organizationId || "").trim();
    if (!partnerClient && locOrg && locOrg !== "prepcorex") continue;
    if (partnerClient && locOrg !== clientOrgId) continue;
    const stateRaw = String(loc.stateOrProvince ?? loc.state ?? "").trim();
    const street2WithClientId = [String(loc.street2 ?? "").trim(), clientId]
      .filter(Boolean)
      .join(", ");
    const displayAddress = [
      shippingName,
      String(loc.street1 ?? "").trim(),
      street2WithClientId,
      String(loc.city ?? "").trim(),
      stateRaw,
      String(loc.zip ?? "").trim(),
      String(loc.country ?? "").trim(),
    ]
      .filter(Boolean)
      .join(", ");
    if (!displayAddress && !String(loc.street1 ?? "").trim()) continue;
    activeLocations.push({
      locationId: locDoc.id,
      locationName: String(loc.name ?? locDoc.id),
      active: true,
      isDefaultInbound: loc.isDefaultInbound === true,
      street1: String(loc.street1 ?? "").trim() || null,
      street2: String(loc.street2 ?? "").trim() || null,
      city: String(loc.city ?? "").trim() || null,
      state: stateRaw || null,
      zip: String(loc.zip ?? "").trim() || null,
      country: String(loc.country ?? "").trim() || null,
      shippingName,
      clientId: clientId || null,
      displayAddress: displayAddress || null,
    });
  }

  const hasAddress = (row: LocBuilt) =>
    Boolean(row.street1 || row.city || row.state || row.zip || row.country);
  const flaggedDefault = activeLocations.filter((row) => row.isDefaultInbound && hasAddress(row));
  const legacyNj2 = activeLocations.filter(
    (row) => isDefaultNj2Warehouse(row.locationName) && hasAddress(row)
  );
  const assignedActive = assignedLocationIds
    .map((id) => activeLocations.find((row) => row.locationId === id && hasAddress(row)))
    .filter((row): row is LocBuilt => Boolean(row));

  // Same preference order as dashboard sidebar default warehouse selection.
  const shipmentAddress =
    flaggedDefault[0] ||
    legacyNj2[0] ||
    assignedActive[0] ||
    activeLocations.find(hasAddress) ||
    null;

  return {
    uid: snap.id,
    name: d.name ?? null,
    email: d.email ?? null,
    companyName: d.companyName ?? null,
    phone: d.phone ?? null,
    address: d.address ?? null,
    city: d.city ?? null,
    state: d.state ?? null,
    zipCode: d.zipCode ?? null,
    country: d.country ?? null,
    status: d.status ?? d.accountStatus ?? null,
    roles: d.roles ?? null,
    shippingName,
    assignedLocationIds,
    shipmentAddress,
    // Intentionally omit other/old warehouses — shipping-address answers must match Dashboard only.
    shipmentAddresses: shipmentAddress ? [shipmentAddress] : [],
    shippingAddressNote:
      "shipmentAddress is the Dashboard shipment address (default inbound warehouse). Answer shipping-address questions with this only — never mention old or other warehouses.",
    outboundBilling: {
      prepcorexCreateInvoice,
      mode: prepcorexCreateInvoice ? "prepcorex" : "crm_draft",
    },
  };
}

/** Read-only: whether Create Invoice is On (PrepCorex) or Off (CRM consolidated draft). */
export async function lexiLookupOutboundBilling(
  adminProfile: UserProfile,
  clientUserId: string
): Promise<Record<string, unknown>> {
  await assertLexiCanManageClient(adminProfile, clientUserId);
  const snap = await adminDb().collection("users").doc(clientUserId).get();
  if (!snap.exists) throw new Error("Client not found.");
  const d = snap.data()!;
  const billing = d.outboundBilling as { prepcorexCreateInvoice?: boolean } | undefined;
  const prepcorexCreateInvoice = billing?.prepcorexCreateInvoice !== false;
  return {
    clientUserId,
    clientUserName: String(d.name ?? d.email ?? clientUserId),
    prepcorexCreateInvoice,
    mode: prepcorexCreateInvoice ? "prepcorex" : "crm_draft",
    meaning: prepcorexCreateInvoice
      ? "On — propose_outbound_invoice creates a PrepCorex client invoice after Confirm."
      : "Off — propose_outbound_invoice appends lines to the consolidated CRM draft after Confirm.",
  };
}

export async function lexiListWarehouses(
  adminProfile?: UserProfile | null
): Promise<Array<{ id: string; name: string; active: boolean }>> {
  const orgId = String(adminProfile?.organizationId || "").trim();
  const partner = Boolean(orgId) && orgId !== "prepcorex";
  if (partner && adminProfile?.organizationWarehouseOpsEnabled !== true) {
    return [];
  }
  const snap = partner
    ? await adminDb().collection("warehouses").where("organizationId", "==", orgId).limit(40).get()
    : await adminDb().collection("warehouses").limit(40).get();
  return snap.docs
    .filter((d: FirebaseFirestore.QueryDocumentSnapshot) => {
      const data = d.data();
      const recordOrg = String(data.organizationId || "").trim();
      if (partner) return recordOrg === orgId;
      return !recordOrg || recordOrg === "prepcorex";
    })
    .map((d: FirebaseFirestore.QueryDocumentSnapshot) => {
      const data = d.data();
      return {
        id: d.id,
        name: String(data.name ?? d.id),
        active: data.active !== false,
      };
    });
}

export async function lexiLookupClientRecords(
  adminProfile: UserProfile,
  clientUserId: string,
  topic: string,
  query?: string
): Promise<unknown> {
  await assertLexiCanManageClient(adminProfile, clientUserId);
  const db = adminDb();
  const q = norm(query);
  const uid = clientUserId;

  async function recent(path: string, limitN: number, mapFn: (id: string, data: FirebaseFirestore.DocumentData) => Record<string, unknown>) {
    try {
      const snap = await db.collection(path).limit(40).get();
      const rows = snap.docs.map((d: FirebaseFirestore.QueryDocumentSnapshot) => mapFn(d.id, d.data()));
      const filtered = q
        ? rows.filter((r: Record<string, unknown>) => JSON.stringify(r).toLowerCase().includes(q))
        : rows;
      return filtered.slice(0, limitN);
    } catch {
      return [];
    }
  }

  switch (topic) {
    case "profile":
      return lexiGetClientProfile(adminProfile, uid);
    case "invoices":
      return recent(`users/${uid}/invoices`, 10, (id, d) => ({
        invoiceId: id,
        invoiceNumber: d.invoiceNumber ?? d.number ?? null,
        status: d.status ?? null,
        total: d.total ?? d.amount ?? d.grandTotal ?? null,
        createdAt: toIso(d.createdAt ?? d.date ?? d.invoiceDate),
      }));
    case "shipped":
      return recent(`users/${uid}/shipped`, 10, (id, d) => ({
        shippedId: id,
        productName: d.productName ?? null,
        shippedQty: d.shippedQty ?? d.quantity ?? null,
        service: d.service ?? null,
        date: toIso(d.date ?? d.createdAt ?? d.dispatchedAt),
      }));
    case "restock_history":
      return recent(`users/${uid}/restockHistory`, 10, (id, d) => ({
        id,
        productName: d.productName ?? null,
        restockedQuantity: d.restockedQuantity ?? null,
        newQuantity: d.newQuantity ?? null,
        restockedBy: d.restockedBy ?? null,
        restockedAt: toIso(d.restockedAt),
      }));
    case "inventory":
      // Full accurate counts — not the capped find_products search list.
      return lexiSummarizeInventory(adminProfile, uid);
    case "returns":
      return recent(`users/${uid}/productReturns`, 10, (id, d) => ({
        requestId: id,
        productName: d.productName ?? d.newProductName ?? null,
        status: d.status ?? null,
        quantity: d.quantity ?? null,
      }));
    case "labels":
    case "label_purchases":
    case "purchased_labels": {
      // Buy Labels purchases live in labelPurchases — NOT under Invoices.
      try {
        let snap: FirebaseFirestore.QuerySnapshot;
        try {
          snap = await db
            .collection(`users/${uid}/labelPurchases`)
            .orderBy("createdAt", "desc")
            .limit(100)
            .get();
        } catch {
          snap = await db.collection(`users/${uid}/labelPurchases`).limit(100).get();
        }
        const rows = snap.docs.map((d: FirebaseFirestore.QueryDocumentSnapshot) => {
          const data = d.data();
          return {
            purchaseId: d.id,
            status: data.status ?? null,
            paymentStatus: data.paymentStatus ?? null,
            refundStatus: data.refundStatus ?? null,
            paymentAmount: data.paymentAmount ?? null,
            paymentCurrency: data.paymentCurrency ?? null,
            paymentMethod: data.paymentMethod ?? null,
            carrier: data.selectedRate?.provider ?? null,
            serviceLevel: data.selectedRate?.serviceLevel ?? null,
            trackingNumber: data.trackingNumber ?? null,
            createdAt: toIso(data.createdAt),
            labelPurchasedAt: toIso(data.labelPurchasedAt),
          };
        });
        const filtered = q
          ? rows.filter((r) => JSON.stringify(r).toLowerCase().includes(q))
          : rows;
        const byStatus: Record<string, number> = {};
        const byPaymentStatus: Record<string, number> = {};
        for (const row of filtered) {
          const st = String(row.status || "unknown");
          const pay = String(row.paymentStatus || "unknown");
          byStatus[st] = (byStatus[st] || 0) + 1;
          byPaymentStatus[pay] = (byPaymentStatus[pay] || 0) + 1;
        }
        return {
          totalPurchases: filtered.length,
          byStatus,
          byPaymentStatus,
          note:
            filtered.length >= 100
              ? "Showing latest 100 purchases. Open Buy Labels → Purchased Labels for the full list."
              : "Purchased labels from Buy Labels (not Invoices).",
          uiPath: "Client dashboard → Labels → Buy Labels → Purchased Labels tab",
          recent: filtered.slice(0, 20),
        };
      } catch {
        return {
          totalPurchases: 0,
          byStatus: {},
          byPaymentStatus: {},
          recent: [],
          error: "Could not load label purchases.",
        };
      }
    }
    default:
      return {
        error: `Unknown topic "${topic}". Use profile, inventory, invoices, shipped, restock_history, returns, or labels.`,
      };
  }
}
