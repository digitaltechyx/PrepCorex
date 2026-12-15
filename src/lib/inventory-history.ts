import { format } from "date-fns";
import { excelMultilineCsvFormula } from "@/lib/csv-utils";
import { getReceivedQuantity, getRequestedQuantity } from "@/lib/inventory-qty-display";
import type {
  DeleteLog,
  EditLog,
  InboundReceiveLog,
  InventoryChangeLog,
  InventoryItem,
  InventoryRequest,
  InventoryTransfer,
  RecycledInventoryItem,
  RestockHistory,
  ShippedItem,
} from "@/types";

export type InventoryHistoryEventType =
  | "created"
  | "inbound_request"
  | "received"
  | "restock"
  | "shipped"
  | "edited"
  | "deleted"
  | "disposed"
  | "quarantine"
  | "transfer";

export interface InventoryHistoryRow {
  seq: number;
  timestamp: number;
  dateLabel: string;
  timeLabel: string;
  event: string;
  eventType: InventoryHistoryEventType;
  qtyBefore: number | null;
  qtyChange: number | null;
  qtyAfter: number | null;
  details: string;
  user: string;
  /** Present for outbound reserve/restore/dispatch change-log rows. */
  shipmentRequestId?: string | null;
}

export type InventoryHistorySources = {
  editLogs: EditLog[];
  deleteLogs: DeleteLog[];
  restockHistory: RestockHistory[];
  shipped: ShippedItem[];
  inventoryRequests: InventoryRequest[];
  inventoryTransfers: InventoryTransfer[];
  recycledInventory: RecycledInventoryItem[];
  inventoryChangeLogs?: InventoryChangeLog[];
  /** Warehouse putaway — authoritative inbound qty for v2 receive (Overview was missing these). */
  inboundReceiveLogs?: InboundReceiveLog[];
  /** Used to resolve pack/boxes for awaiting-ship logs that predate pack fields. */
  shipmentRequests?: Array<{
    id: string;
    warehouseDispatchStatus?: string;
    /** Admin-confirmed / selected ship date (preferred over client request date). */
    date?: unknown;
    status?: string;
    shipments?: Array<{
      productId?: string;
      productName?: string;
      quantity?: number;
      packOf?: number;
    }>;
  }>;
};

export type StockOutSummary = {
  timestamp: number;
  event: string;
  qtyBefore: number | null;
  qtyChange: number | null;
  qtyAfter: number | null;
  details: string;
};

type RawEvent = {
  timestamp: number;
  event: string;
  eventType: InventoryHistoryEventType;
  qtyBefore?: number | null;
  qtyChange?: number | null;
  qtyAfter?: number | null;
  details: string;
  user: string;
  /** Links reserve / restore / dispatch rows for the same outbound request. */
  shipmentRequestId?: string | null;
  /**
   * reserve = awaiting-ship (defines Line #);
   * restore / dispatch share that Line # when request ids match.
   */
  outboundLinkKind?: "reserve" | "restore" | "dispatch" | null;
  /** Stable tie-break when timestamps collide (e.g. shipped doc id). */
  sourceId?: string;
};

function norm(value: string | undefined | null): string {
  return (value ?? "").trim().toLowerCase();
}

function namesMatch(item: InventoryItem, name: string | undefined | null): boolean {
  if (!name?.trim()) return false;
  return norm(name) === norm(item.productName);
}

function skusMatch(item: InventoryItem, sku: string | undefined | null): boolean {
  if (!sku?.trim() || !item.sku?.trim()) return false;
  return norm(sku) === norm(item.sku);
}

function productIdsMatch(item: InventoryItem, productId: string | undefined | null): boolean {
  const id = String(productId ?? "").trim();
  if (!id) return false;
  // Do not auto-include mergedFromInventoryIds here — that would fold B’s +inbound into A’s
  // running balance on top of the merge +qty and warp every Before/After. Linked ship rows
  // from merged products are appended separately in the history dialog.
  return id === item.id;
}

function inventoryChangeLogMatchesItem(log: InventoryChangeLog, item: InventoryItem): boolean {
  return (
    productIdsMatch(item, log.inventoryId) ||
    skusMatch(item, log.sku) ||
    namesMatch(item, log.productName)
  );
}

function isOutboundInventoryChangeLog(log: InventoryChangeLog): boolean {
  const type = String(log.eventType ?? "");
  return (
    type.startsWith("outbound_") ||
    type === "shopify_quick_fulfill" ||
    type === "shopify_qf_product_correct_debit" ||
    type === "ebay_quick_fulfill" ||
    type === "dispose"
  );
}

type AdminShippedCorrectionView = {
  event: string;
  qtyChange: number;
  details: string;
};

/** Post-dispatch admin edits. Same-product undo+redo pairs fold into one net restore or deduct. */
function isAdminShippedCorrectionType(eventType: string): boolean {
  return (
    eventType === "admin_shipped_correct_credit" ||
    eventType === "admin_shipped_correct_debit" ||
    eventType === "admin_shipped_line_removed"
  );
}

function adminShippedCorrectionView(log: InventoryChangeLog): AdminShippedCorrectionView | null {
  const type = String(log.eventType ?? "");
  if (!isAdminShippedCorrectionType(type)) return null;
  const change = changeLogQtyDelta(log);
  const stored = String(log.details ?? "").trim();
  if (type === "admin_shipped_line_removed") {
    const units = Math.abs(change);
    return {
      event: "Line removed — qty restored",
      qtyChange: change || units,
      details:
        stored ||
        `Line removed after dispatch. ${units} units restored to inventory.`,
    };
  }
  if (type === "admin_shipped_correct_credit") {
    const units = Math.abs(change);
    return {
      event: "Qty restored",
      qtyChange: change || units,
      details: stored || `${units} units restored to inventory.`,
    };
  }
  if (type === "admin_shipped_correct_debit") {
    const units = Math.abs(change);
    return {
      event: "Qty deducted",
      qtyChange: change || -units,
      details: stored || `${units} units deducted from inventory.`,
    };
  }
  return null;
}

/**
 * Older corrections wrote a full restore and a full deduct for one qty edit.
 * Fold that pair into the net change so history shows one restore or one deduct.
 */
function foldAdminShippedCorrectionPairs(logs: InventoryChangeLog[]): {
  skipIds: Set<string>;
  viewById: Map<string, AdminShippedCorrectionView>;
} {
  const skipIds = new Set<string>();
  const viewById = new Map<string, AdminShippedCorrectionView>();
  const groups = new Map<string, InventoryChangeLog[]>();

  for (const log of logs) {
    const type = String(log.eventType ?? "");
    if (type !== "admin_shipped_correct_credit" && type !== "admin_shipped_correct_debit") continue;
    const id = String(log.id ?? "").trim();
    if (!id) continue;
    const shippedId = String(log.shippedId ?? "").trim();
    const inventoryId = String(log.inventoryId ?? "").trim();
    if (!shippedId || !inventoryId) continue;
    const key = `${shippedId}::${inventoryId}`;
    const list = groups.get(key) ?? [];
    list.push(log);
    groups.set(key, list);
  }

  for (const group of groups.values()) {
    const credits = group
      .filter((l) => l.eventType === "admin_shipped_correct_credit")
      .slice()
      .sort((a, b) => toTimestamp(a.at) - toTimestamp(b.at));
    const debits = group
      .filter((l) => l.eventType === "admin_shipped_correct_debit")
      .slice()
      .sort((a, b) => toTimestamp(a.at) - toTimestamp(b.at));
    const usedDebits = new Set<string>();
    for (const credit of credits) {
      const creditId = String(credit.id ?? "");
      const creditAt = toTimestamp(credit.at);
      const debit = debits.find((d) => {
        const debitId = String(d.id ?? "");
        if (!debitId || usedDebits.has(debitId)) return false;
        return Math.abs(toTimestamp(d.at) - creditAt) <= 15_000;
      });
      if (!debit) continue;
      const debitId = String(debit.id ?? "");
      usedDebits.add(debitId);
      const restored = Math.abs(changeLogQtyDelta(credit));
      const deducted = Math.abs(changeLogQtyDelta(debit));
      const net = restored - deducted;
      skipIds.add(debitId);
      if (net === 0) {
        skipIds.add(creditId);
        continue;
      }
      viewById.set(
        creditId,
        net > 0
          ? {
              event: "Qty restored",
              qtyChange: net,
              details: `Shipped units ${restored} → ${deducted}. ${net} units restored to inventory.`,
            }
          : {
              event: "Qty deducted",
              qtyChange: net,
              details: `Shipped units ${restored} → ${deducted}. ${Math.abs(net)} units deducted from inventory.`,
            }
      );
    }
  }

  return { skipIds, viewById };
}

function adminCorrectionStockDelta(
  logs: InventoryChangeLog[] | undefined,
  shippedId: string,
  item: InventoryItem
): number {
  let sum = 0;
  for (const log of logs ?? []) {
    if (!isAdminShippedCorrectionType(String(log.eventType ?? ""))) continue;
    if (String(log.shippedId ?? "").trim() !== shippedId) continue;
    if (!inventoryChangeLogMatchesItem(log, item)) continue;
    sum += changeLogQtyDelta(log);
  }
  return sum;
}

function productIdsOnShippedRecord(record: ShippedItem): string[] {
  const ids = new Set<string>();
  if (record.items?.length) {
    for (const line of record.items) {
      const id = String(line.productId ?? "").trim();
      if (id) ids.add(id);
    }
  }
  return [...ids];
}

/** Sellable units removed by a shipped line (never count boxes alone when packOf > 1). */
function unitsShippedFromLine(line: {
  shippedQty?: number;
  boxesShipped?: number;
  packOf?: number;
}): number {
  const shippedQty = Number(line.shippedQty);
  if (Number.isFinite(shippedQty) && shippedQty > 0) return Math.floor(shippedQty);
  const boxes = Math.max(0, Math.floor(Number(line.boxesShipped) || 0));
  const packOf = Math.max(1, Math.floor(Number(line.packOf) || 1));
  return boxes > 0 ? boxes * packOf : 0;
}

/** Merge row keeps net +qty on A; details summarize source restock/ship (e.g. +444, −4 → 440). */
function formatProductMergeDetails(
  log: InventoryChangeLog,
  sources: InventoryHistorySources
): string {
  const sourceId = String(
    (log as InventoryChangeLog & { sourceInventoryId?: string | null }).sourceInventoryId ?? ""
  ).trim();
  const sourceSku = String(
    (log as InventoryChangeLog & { sourceSku?: string | null }).sourceSku ?? log.sku ?? ""
  ).trim();
  const mergedQty = Math.max(
    0,
    Math.floor(
      Number(
        (log as InventoryChangeLog & { sourceQtyMerged?: number | null }).sourceQtyMerged ??
          log.qtyChange
      ) || 0
    )
  );

  let receivedUnits = 0;
  if (sourceId) {
    for (const row of sources.inboundReceiveLogs ?? []) {
      if (String(row.inventoryId ?? "").trim() !== sourceId) continue;
      receivedUnits += Math.max(0, Math.floor(Number(row.goodQty) || 0));
    }
    for (const req of sources.inventoryRequests ?? []) {
      if (String(req.productId ?? "").trim() !== sourceId) continue;
      if (req.status !== "approved") continue;
      // Prefer putaway totals when present; else approved receive qty.
      const qty = Math.max(
        0,
        Math.floor(Number(req.receivedQuantity ?? req.quantity) || 0)
      );
      if (qty > receivedUnits) receivedUnits = qty;
    }
  }

  let shippedUnits = 0;
  if (sourceId) {
    for (const s of sources.shipped ?? []) {
      if (s.items?.length) {
        for (const line of s.items) {
          if (String(line.productId ?? "").trim() !== sourceId) continue;
          shippedUnits += unitsShippedFromLine(line);
        }
      } else if (String((s as ShippedItem & { productId?: string }).productId ?? "").trim() === sourceId) {
        shippedUnits += unitsShippedFromLine({
          shippedQty: s.shippedQty ?? s.totalUnits,
          boxesShipped: s.boxesShipped ?? s.totalBoxes,
          packOf: s.packOf,
        });
      }
    }
  }

  const fromLabel = sourceSku || sourceId || "merged product";
  const idSuffix = sourceId && sourceId !== fromLabel ? ` (${sourceId})` : "";
  const head = `Merged ${mergedQty} units from ${fromLabel}${idSuffix}`;

  if (receivedUnits > 0 || shippedUnits > 0) {
    const bits: string[] = [];
    if (receivedUnits > 0) bits.push(`+${receivedUnits} received`);
    if (shippedUnits > 0) bits.push(`−${shippedUnits} shipped`);
    bits.push(`${mergedQty} on hand`);
    return `${head}. Source: ${bits.join(", ")}.`;
  }

  const stored = String(log.details ?? "").trim();
  if (stored) return stored;
  return `${head}. Source restock/ship history stays on that row.`;
}

function stockSnapshotFromRemaining(remainingQty: unknown, unitsShipped: number): {
  qtyBefore: number;
  qtyAfter: number;
} | null {
  if (remainingQty == null || !Number.isFinite(Number(remainingQty)) || unitsShipped <= 0) {
    return null;
  }
  const qtyAfter = Math.max(0, Math.floor(Number(remainingQty)));
  return { qtyBefore: qtyAfter + unitsShipped, qtyAfter };
}

export function toTimestamp(value: unknown): number {
  if (!value) return 0;
  if (typeof value === "string") {
    const t = new Date(value).getTime();
    return Number.isFinite(t) ? t : 0;
  }
  if (typeof value === "object" && value !== null && "seconds" in value) {
    const sec = Number((value as { seconds: number }).seconds);
    return Number.isFinite(sec) ? sec * 1000 : 0;
  }
  if (value instanceof Date) return value.getTime();
  return 0;
}

function formatLabels(ts: number): { dateLabel: string; timeLabel: string } {
  if (!ts) return { dateLabel: "—", timeLabel: "—" };
  const d = new Date(ts);
  return {
    dateLabel: format(d, "MMM d, yyyy"),
    timeLabel: format(d, "h:mm a"),
  };
}

/** Local calendar-day key (midnight) for same-day inbound-before-outbound ordering. */
function calendarDayKey(ts: number): number {
  if (!ts) return 0;
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** True when a DatePicker-style value has no meaningful clock time (local or UTC midnight). */
function isLikelyDateOnlyTimestamp(ts: number): boolean {
  if (!ts) return false;
  const d = new Date(ts);
  const localMidnight =
    d.getHours() === 0 &&
    d.getMinutes() === 0 &&
    d.getSeconds() === 0 &&
    d.getMilliseconds() === 0;
  const utcMidnight =
    d.getUTCHours() === 0 &&
    d.getUTCMinutes() === 0 &&
    d.getUTCSeconds() === 0 &&
    d.getUTCMilliseconds() === 0;
  return localMidnight || utcMidnight;
}

/**
 * Business outbound timestamp for history:
 * prefer selected ship `date` over system `createdAt`, and pin date-only values
 * to local end-of-day so same-day inbound (real receive times) stay first.
 */
function businessOutboundTimestamp(dateValue: unknown, createdAtValue?: unknown): number {
  const business = toTimestamp(dateValue);
  if (business) {
    if (!isLikelyDateOnlyTimestamp(business)) return business;
    const d = new Date(business);
    // UTC midnight from some pickers → use that UTC calendar day in local wall time.
    if (
      d.getUTCHours() === 0 &&
      d.getUTCMinutes() === 0 &&
      d.getUTCSeconds() === 0 &&
      d.getUTCMilliseconds() === 0 &&
      d.getHours() !== 0
    ) {
      return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999).getTime();
    }
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime();
  }
  return toTimestamp(createdAtValue) || 0;
}

function isInboundHistoryEvent(e: RawEvent): boolean {
  // Outbound reserve/restore/dispatch must never count as inbound — same-day
  // "receive before ship" reordering was putting line restores above earlier reserves
  // and rewriting Before/After via the running ledger.
  if (
    e.outboundLinkKind === "restore" ||
    e.outboundLinkKind === "reserve" ||
    e.outboundLinkKind === "dispatch"
  ) {
    return false;
  }
  if (e.eventType === "received" || e.eventType === "restock" || e.eventType === "created") {
    return true;
  }
  if ((e.qtyChange ?? 0) > 0 && e.eventType !== "shipped") return true;
  return false;
}

/**
 * Same-day "inbound before outbound" is only for warehouse receive / initial stock.
 * Admin Restock keeps its wall-clock `restockedAt` — forcing it before later same-day
 * ships made Newest-first disagree with Date/Time (e.g. restock 10:21 under ships 9:33).
 */
function isSameDayInboundPriorityEvent(e: RawEvent): boolean {
  if (!isInboundHistoryEvent(e)) return false;
  if (e.eventType === "restock") return false;
  return e.eventType === "received" || e.eventType === "created";
}

function isOutboundHistoryEvent(e: RawEvent): boolean {
  if (
    e.eventType === "shipped" ||
    e.eventType === "disposed" ||
    e.eventType === "quarantine" ||
    e.eventType === "transfer"
  ) {
    return true;
  }
  if (
    e.outboundLinkKind === "dispatch" ||
    e.outboundLinkKind === "reserve" ||
    e.outboundLinkKind === "restore"
  ) {
    return true;
  }
  if ((e.qtyChange ?? 0) < 0) return true;
  return false;
}

function isQuarantineChangeLog(log: InventoryChangeLog): boolean {
  const type = String(log.eventType ?? "");
  return (
    type === "quarantine_hold" ||
    type === "quarantine_release" ||
    type === "quarantine_dispose" ||
    type === "dispose"
  );
}

/** Firebase Auth UIDs are opaque IDs — never show them in the By column. */
function isLikelyAuthUid(value: string): boolean {
  return /^[A-Za-z0-9]{20,36}$/.test(value.trim());
}

function formatHistoryBy(user: string, event: string): string {
  const v = (user ?? "").trim();
  if (!v || v === "—") return v || "—";
  if (!isLikelyAuthUid(v)) return v;
  if (event === "Inbound requested" || event === "Restock requested") return "Client";
  return "PSF Operations";
}

function isPackDetailsChangeLog(log: InventoryChangeLog): boolean {
  if (log.eventType === "outbound_line_pack_updated") return true;
  const change = Number(log.qtyChange);
  const before = Number(log.qtyBefore);
  const after = Number(log.qtyAfter);
  if (!Number.isFinite(change) || change !== 0) return false;
  if (!Number.isFinite(before) || !Number.isFinite(after) || before !== after) return false;
  const d = String(log.details ?? "").toLowerCase();
  return (
    d.includes("repacked") ||
    d.includes("pack details") ||
    (d.includes("was ") && d.includes(" now ")) ||
    (d.includes("pack of") && Boolean(String(log.shipmentRequestId ?? "").trim()))
  );
}

/** Outbound Details column: "qty 4 pack of 12" plus request id when present. */
/** Human-readable lot take: "10 from Oct 31, 2026, 8 from Nov 1, 2026". */
function formatConsumedLotsDetail(
  batches:
    | Array<{ expiry?: string | null; quantity?: number | null; lot?: string | null }>
    | null
    | undefined
): string | null {
  if (!Array.isArray(batches) || batches.length === 0) return null;
  const parts = batches
    .map((b) => {
      const expiry = String(b.expiry || "").trim();
      const qty = Math.max(0, Math.floor(Number(b.quantity) || 0));
      if (!expiry || qty <= 0) return "";
      let label = expiry;
      try {
        if (/^\d{4}-\d{2}-\d{2}$/.test(expiry)) {
          const [y, m, d] = expiry.split("-").map(Number);
          label = new Date(y!, m! - 1, d!).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
          });
        }
      } catch {
        /* keep iso */
      }
      return `${qty} from ${label}`;
    })
    .filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : null;
}

function lotBreakdownFromChangeLog(log: InventoryChangeLog): string | null {
  const fromField = formatConsumedLotsDetail(log.consumedExpiryBatches);
  if (fromField) return fromField;
  const fromAlloc = formatConsumedLotsDetail(log.lotAllocations);
  if (fromAlloc) return fromAlloc;
  // Older logs only embedded "Batches: 10× exp 2026-10-31, …" in details text.
  const stored = String(log.details ?? "");
  const match = stored.match(/Batches:\s*([^·]+)/i);
  if (!match?.[1]) return null;
  const parsed = match[1]
    .split(",")
    .map((chunk) => {
      const m = chunk.trim().match(/^(\d+)\s*[×x]\s*exp\s*(\d{4}-\d{2}-\d{2})/i);
      if (!m) return null;
      return { quantity: Number(m[1]), expiry: m[2] };
    })
    .filter(Boolean) as Array<{ quantity: number; expiry: string }>;
  return formatConsumedLotsDetail(parsed);
}

function formatOutboundShipmentDetails(input: {
  units?: number | null;
  packOf?: number | null;
  boxesShipped?: number | null;
  fallbackText?: string | null;
  shipmentRequestId?: string | null;
  /** Optional cancel reason for restore rows. */
  cancelReason?: string | null;
  /** e.g. "10 from Oct 31, 2026, 8 from Nov 1, 2026" */
  lotBreakdown?: string | null;
}): string {
  const packOfRaw = Number(input.packOf);
  const boxesRaw = Number(input.boxesShipped);
  const unitsRaw = Math.abs(Number(input.units) || 0);

  const packOf =
    Number.isFinite(packOfRaw) && packOfRaw > 0 ? Math.floor(packOfRaw) : null;
  const boxesShipped =
    Number.isFinite(boxesRaw) && boxesRaw > 0 ? Math.floor(boxesRaw) : null;

  let base = "";
  if (packOf != null && boxesShipped != null) {
    base = `qty ${boxesShipped} pack of ${packOf}`;
  } else if (packOf != null && unitsRaw > 0) {
    const packCount = Math.max(1, Math.round(unitsRaw / packOf));
    base = `qty ${packCount} pack of ${packOf}`;
  } else if (boxesShipped != null) {
    base = `qty ${boxesShipped} pack of 1`;
  } else if (unitsRaw > 0) {
    base = `qty ${unitsRaw} pack of 1`;
  } else {
    base = String(input.fallbackText ?? "").trim();
  }

  const parts: string[] = [];
  if (base) parts.push(base);

  const lots = String(input.lotBreakdown ?? "").trim();
  if (lots) parts.push(lots);

  const requestId = String(input.shipmentRequestId ?? "").trim();
  if (requestId) {
    // Same id on awaiting-ship and cancel-restore so identical qtys can be matched.
    parts.push(`Request ${requestId}`);
  }

  const reason = String(input.cancelReason ?? "").trim();
  if (reason) {
    parts.push(reason.toLowerCase().startsWith("reason:") ? reason : `Reason: ${reason}`);
  }

  return parts.length > 0 ? parts.join(" · ") : "—";
}

function cancelReasonFromChangeLogDetails(details: string | null | undefined): string | null {
  const text = String(details ?? "");
  const match = text.match(/(?:^|·)\s*Reason:\s*([^·]+)/i);
  const reason = match?.[1]?.trim();
  return reason || null;
}

function parsePackOfFromText(text: string | null | undefined): number | null {
  const m = String(text ?? "").match(/pack\s*of\s*(\d+)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function findPackFromShipmentRequest(
  sources: InventoryHistorySources,
  log: InventoryChangeLog,
  item: InventoryItem
): { packOf?: number; boxesShipped?: number } | null {
  const requestId = String(log.shipmentRequestId ?? "").trim();
  if (!requestId) return null;
  const req = (sources.shipmentRequests ?? []).find((r) => r.id === requestId);
  if (!req?.shipments?.length) return null;

  for (const shipment of req.shipments) {
    const productId = String(shipment.productId ?? "").trim();
    if (productIdsMatch(item, productId)) {
      const packOf = Math.max(1, Math.floor(Number(shipment.packOf) || 1));
      const boxesShipped = Math.max(0, Math.floor(Number(shipment.quantity) || 0));
      return { packOf, boxesShipped: boxesShipped || undefined };
    }
  }
  for (const shipment of req.shipments) {
    if (!namesMatch(item, shipment.productName)) continue;
    const packOf = Math.max(1, Math.floor(Number(shipment.packOf) || 1));
    const boxesShipped = Math.max(0, Math.floor(Number(shipment.quantity) || 0));
    return { packOf, boxesShipped: boxesShipped || undefined };
  }
  return null;
}

function findShippedLineForChangeLog(
  shipped: ShippedItem[],
  log: InventoryChangeLog,
  item: InventoryItem
): { units: number; packOf?: number; boxesShipped?: number } | null {
  const shippedId = log.shippedId != null ? String(log.shippedId).trim() : "";
  if (!shippedId) return null;
  const record = shipped.find((s) => s.id === shippedId);
  if (!record) return null;

  if (record.items?.length) {
    const line =
      record.items.find((l) => namesMatch(item, l.productName)) ||
      record.items.find((l) => namesMatch({ productName: log.productName } as InventoryItem, l.productName));
    if (!line) return null;
    return {
      units: line.shippedQty ?? Math.abs(log.qtyChange) ?? 0,
      packOf: line.packOf,
      boxesShipped: line.boxesShipped,
    };
  }

  if (namesMatch(item, record.productName) || namesMatch(item, log.productName)) {
    return {
      units: record.shippedQty ?? record.totalUnits ?? Math.abs(log.qtyChange) ?? 0,
      packOf: record.packOf,
      boxesShipped: record.boxesShipped ?? record.totalBoxes,
    };
  }
  return null;
}

/** Parse `…_line22_edit_…` / `…_line0` from inventoryChangeLogs doc ids. */
function shipmentLineIndexFromChangeLogId(id: string | null | undefined): number | null {
  const m = String(id ?? "").match(/_line(\d+)(?:_|$)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/** Qty delta for a change log (prefer qtyChange; fall back to before/after). */
function changeLogQtyDelta(log: InventoryChangeLog): number {
  if (log.qtyChange != null && Number.isFinite(Number(log.qtyChange))) {
    return Math.trunc(Number(log.qtyChange));
  }
  const before = Number(log.qtyBefore);
  const after = Number(log.qtyAfter);
  if (Number.isFinite(before) && Number.isFinite(after)) {
    return Math.trunc(after - before);
  }
  return 0;
}

/**
 * One history row per outbound (like production) — edit/ship/cancel stay in Details.
 * Details use numbered bullets (one per line):
 *   1. Nov 4 outbound scheduled 98 units
 *   2. Nov 5 outbound edited 98 units → 20 units · 78 units restored
 *   3. Nov 5 outbound shipped 20 units
 * Cancel:
 *   1. Nov 4 outbound scheduled 98 units
 *   2. Nov 5 outbound cancelled 98 units restored
 */
const OUTBOUND_LIFECYCLE_EVENT_TYPES = new Set([
  "outbound_awaiting_ship",
  "outbound_dispatch",
  "outbound_shipped",
  "outbound_line_reserved",
  "outbound_line_restored",
  "outbound_restored",
]);

function outboundLifecycleGroupKey(log: InventoryChangeLog): string | null {
  const type = String(log.eventType ?? "");
  if (!OUTBOUND_LIFECYCLE_EVENT_TYPES.has(type)) return null;
  const reqId = String(log.shipmentRequestId ?? "").trim();
  if (!reqId) return null;
  const lineIdx = shipmentLineIndexFromChangeLogId(log.id);
  const productId = String(log.inventoryId ?? "").trim();
  return `${reqId}::${lineIdx ?? "na"}::${productId}`;
}

type OutboundLifecycleStep = {
  kind: "scheduled" | "edited" | "shipped" | "cancelled";
  at: number;
  units?: number;
  fromUnits?: number;
  toUnits?: number;
  restored?: number;
  added?: number;
};

type OutboundLifecycleFold = {
  /** Net stock delta for the single history row (usually −finalUnits; 0 if cancelled). */
  netQty: number;
  originalUnits: number;
  finalUnits: number;
  steps: OutboundLifecycleStep[];
  reasons: string[];
  lotBreakdown: string | null;
  /** Row Date/Time — last timeline step (never before a later edit). */
  displayTimestamp: number;
  cancelled?: boolean;
};

type OutboundLifecyclePlan = {
  /** Line-edit log ids hidden (folded into primary Details). */
  skipIds: Set<string>;
  /** Primary reserve/ship log id → folded net + clear Details timeline. */
  byPrimaryId: Map<string, OutboundLifecycleFold>;
};

function shortHistoryDate(ts: number): string {
  if (!ts) return "";
  try {
    return format(new Date(ts), "MMM d");
  } catch {
    return "";
  }
}

function buildOutboundLifecyclePlan(
  logs: InventoryChangeLog[],
  item: InventoryItem,
  options?: {
    dispatchedRequestIds?: Set<string>;
    cancelledRequestIds?: Set<string>;
    shipTimestampForRequest?: (requestId: string) => number;
  }
): OutboundLifecyclePlan {
  const skipIds = new Set<string>();
  const byPrimaryId = new Map<string, OutboundLifecycleFold>();
  const groups = new Map<string, InventoryChangeLog[]>();

  for (const log of logs) {
    if (!inventoryChangeLogMatchesItem(log, item)) continue;
    const key = outboundLifecycleGroupKey(log);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(log);
    groups.set(key, list);
  }

  for (const group of groups.values()) {
    const stockDebits = group
      .filter((l) => {
        const type = String(l.eventType ?? "");
        if (
          type !== "outbound_awaiting_ship" &&
          type !== "outbound_dispatch" &&
          type !== "outbound_shipped"
        ) {
          return false;
        }
        return changeLogQtyDelta(l) !== 0;
      })
      .slice()
      .sort((a, b) => toTimestamp(a.at) - toTimestamp(b.at));

    const primary =
      group.find((l) => l.eventType === "outbound_awaiting_ship") ??
      stockDebits[0] ??
      group.find((l) => l.eventType === "outbound_dispatch") ??
      group.find((l) => l.eventType === "outbound_shipped") ??
      null;
    if (!primary?.id) continue;

    const reqId = String(primary.shipmentRequestId ?? "").trim();
    const cancelRestores = group
      .filter((l) => l.eventType === "outbound_restored" && changeLogQtyDelta(l) !== 0)
      .slice()
      .sort((a, b) => toTimestamp(a.at) - toTimestamp(b.at));
    const isCancelled =
      cancelRestores.length > 0 ||
      Boolean(reqId && options?.cancelledRequestIds?.has(reqId));

    const edits = group
      .filter(
        (l) =>
          (l.eventType === "outbound_line_reserved" ||
            l.eventType === "outbound_line_restored") &&
          changeLogQtyDelta(l) !== 0
      )
      .slice()
      .sort((a, b) => toTimestamp(a.at) - toTimestamp(b.at));

    // Fold when edited, shipped, or cancelled (single row; story lives in Details).
    const isDispatched = Boolean(reqId && options?.dispatchedRequestIds?.has(reqId));
    if (edits.length === 0 && !isDispatched && !isCancelled) continue;

    let units = Math.abs(changeLogQtyDelta(primary));
    if (units <= 0) {
      for (const l of stockDebits) {
        const d = changeLogQtyDelta(l);
        if (d !== 0) {
          units = Math.abs(d);
          break;
        }
      }
    }
    const originalUnits = units;
    const steps: OutboundLifecycleStep[] = [
      {
        kind: "scheduled",
        at: toTimestamp(primary.at),
        units: originalUnits,
      },
    ];

    const reasons: string[] = [];
    for (const edit of edits) {
      const stockDelta = changeLogQtyDelta(edit);
      const fromUnits = units;
      const toUnits = Math.max(0, units - stockDelta);
      const step: OutboundLifecycleStep = {
        kind: "edited",
        at: toTimestamp(edit.at),
        fromUnits,
        toUnits,
      };
      if (stockDelta > 0) step.restored = stockDelta;
      else if (stockDelta < 0) step.added = Math.abs(stockDelta);
      steps.push(step);
      units = toUnits;
      const reason = cancelReasonFromChangeLogDetails(edit.details);
      if (reason && !reasons.includes(reason)) reasons.push(reason);
      if (edit.id) skipIds.add(String(edit.id));
    }

    const finalUnits = units;
    let displayTimestamp = Math.max(0, ...steps.map((s) => s.at || 0), toTimestamp(primary.at));
    let cancelled = false;

    if (isCancelled && cancelRestores.length > 0) {
      cancelled = true;
      const restore = cancelRestores[cancelRestores.length - 1]!;
      const restoreUnits = Math.abs(changeLogQtyDelta(restore)) || originalUnits;
      const cancelAt = Math.max(toTimestamp(restore.at), toTimestamp(primary.at));
      steps.push({
        kind: "cancelled",
        at: cancelAt,
        units: restoreUnits,
      });
      // Row Date/Time stays on the original schedule day; cancel day lives in Details only.
      displayTimestamp = toTimestamp(primary.at) || displayTimestamp;
      for (const r of cancelRestores) {
        if (r.id) skipIds.add(String(r.id));
        const reason = cancelReasonFromChangeLogDetails(r.details);
        if (reason && !reasons.includes(reason)) reasons.push(reason);
      }
    } else if (isDispatched) {
      // Admin ship date can be earlier than a later edit write-time — never show
      // "shipped" before the last schedule/edit step in the bullet timeline.
      const adminShipAt = options?.shipTimestampForRequest?.(reqId) ?? 0;
      const lastStepAt = Math.max(0, ...steps.map((s) => s.at || 0));
      const groupLatestAt = Math.max(
        0,
        ...group.map((l) => toTimestamp(l.at)),
        toTimestamp(primary.at)
      );
      const shipAt = Math.max(adminShipAt, lastStepAt, groupLatestAt);
      steps.push({
        kind: "shipped",
        at: shipAt,
        units: finalUnits,
      });
      displayTimestamp = shipAt;
    }

    // Net stock for the one row = sum of primary + folded edits (matches production −20).
    let netQty = 0;
    for (const l of group) {
      if (l.eventType === "outbound_line_pack_updated") continue;
      if (cancelled && l.eventType === "outbound_restored") {
        netQty += changeLogQtyDelta(l);
        continue;
      }
      // Skip extra zero/non-primary ship logs; include primary + edits.
      if (
        (l.eventType === "outbound_dispatch" || l.eventType === "outbound_shipped") &&
        l.id &&
        String(l.id) !== String(primary.id) &&
        changeLogQtyDelta(l) === 0
      ) {
        continue;
      }
      if (
        (l.eventType === "outbound_dispatch" || l.eventType === "outbound_shipped") &&
        l.id &&
        String(l.id) !== String(primary.id) &&
        changeLogQtyDelta(l) !== 0 &&
        primary.eventType === "outbound_awaiting_ship"
      ) {
        // Awaiting already reserved; ignore duplicate debit on dispatch.
        continue;
      }
      if (l.eventType === "outbound_restored") continue;
      netQty += changeLogQtyDelta(l);
    }
    if (cancelled) {
      // Schedule −N + restore +N → no lasting stock move on the single row.
      netQty = 0;
    } else if (isDispatched && edits.length > 0) {
      netQty = -finalUnits;
    } else if (isDispatched && edits.length === 0 && netQty === 0) {
      netQty = -finalUnits;
    }

    // Hide non-primary stock debits that would double-count (e.g. ship log when awaiting exists).
    for (const l of group) {
      if (!l.id || String(l.id) === String(primary.id)) continue;
      if (
        l.eventType === "outbound_line_reserved" ||
        l.eventType === "outbound_line_restored" ||
        l.eventType === "outbound_restored"
      ) {
        continue; // already in skipIds when nonzero
      }
      if (
        l.eventType === "outbound_dispatch" ||
        l.eventType === "outbound_shipped" ||
        l.eventType === "outbound_awaiting_ship"
      ) {
        skipIds.add(String(l.id));
      }
    }

    byPrimaryId.set(String(primary.id), {
      netQty,
      originalUnits,
      finalUnits: cancelled ? 0 : finalUnits,
      steps,
      reasons,
      lotBreakdown: lotBreakdownFromChangeLog(primary),
      displayTimestamp,
      cancelled,
    });
  }

  return { skipIds, byPrimaryId };
}

/** Numbered bullet Details for one folded outbound row (one bullet per line). */
function formatOutboundLifecycleDetails(input: {
  fold: OutboundLifecycleFold;
  shipmentRequestId?: string | null;
}): string {
  const lines: string[] = [];
  let stepNo = 1;
  for (const step of input.fold.steps) {
    const date = shortHistoryDate(step.at);
    const prefix = date ? `${stepNo}. ${date}` : `${stepNo}.`;
    if (step.kind === "scheduled") {
      lines.push(`${prefix} outbound scheduled ${step.units ?? 0} units`);
    } else if (step.kind === "edited") {
      const from = step.fromUnits ?? 0;
      const to = step.toUnits ?? 0;
      let line = `${prefix} outbound edited ${from} units → ${to} units`;
      if (step.restored != null && step.restored > 0) {
        line += ` · ${step.restored} units restored`;
      } else if (step.added != null && step.added > 0) {
        line += ` · ${step.added} units more added`;
      }
      lines.push(line);
    } else if (step.kind === "shipped") {
      lines.push(`${prefix} outbound shipped ${step.units ?? 0} units`);
    } else if (step.kind === "cancelled") {
      lines.push(`${prefix} outbound cancelled ${step.units ?? 0} units restored`);
    }
    stepNo += 1;
  }

  // Lot expiry + Request id omitted — timeline steps are enough. Keep Reason if present.
  for (const reason of input.fold.reasons) {
    const text = reason.trim();
    if (!text) continue;
    lines.push(text.toLowerCase().startsWith("reason:") ? text : `Reason: ${text}`);
  }

  return lines.length > 0 ? lines.join("\n") : "—";
}

/**
 * Annotate with the real shipment-request line index (0-based in Firestore → display as #N+1
 * so admins can find the row on the request). Do not reuse history sequence numbers — that
 * previously showed e.g. "Line #15" when the actual request line was 22.
 */
function appendShipmentRequestLineNumber(details: string, lineIndex0: number): string {
  const displayLine = lineIndex0 + 1;
  const text = String(details ?? "").trim();
  const label = `Request line #${displayLine}`;
  if (!text || text === "—") return label;
  if (text.includes(label) || text.includes(`Line #${displayLine}`)) return text;
  const qtyMatch = text.match(/^(qty\s+\d+\s+pack\s+of\s+\d+)/i);
  if (qtyMatch) {
    const rest = text.slice(qtyMatch[1].length).replace(/^\s*·\s*/, "");
    return rest ? `${qtyMatch[1]} · ${label} · ${rest}` : `${qtyMatch[1]} · ${label}`;
  }
  return `${label} · ${text}`;
}

/**
 * True when this change log did not move sellable stock (noise in Overview).
 * Dispatch docs often omit qtyChange when stock was already reserved at create —
 * those still render as "Shipped … 0" unless we drop them here.
 */
function isZeroStockChangeLog(log: InventoryChangeLog): boolean {
  if (isPackDetailsChangeLog(log)) return true;
  const hasChangeField = log.qtyChange != null && Number.isFinite(Number(log.qtyChange));
  const change = hasChangeField ? Math.trunc(Number(log.qtyChange)) : null;
  if (change === 0) return true;
  const before = Number(log.qtyBefore);
  const after = Number(log.qtyAfter);
  if (Number.isFinite(before) && Number.isFinite(after) && before === after) {
    return true;
  }
  // Upgrade-only dispatch/ship/cancel rows (no qty fields) — not a second stock move.
  if (
    change == null &&
    (log.eventType === "outbound_dispatch" ||
      log.eventType === "outbound_shipped" ||
      log.eventType === "outbound_restored")
  ) {
    return true;
  }
  const details = String(log.details ?? "").toLowerCase();
  if (
    (log.eventType === "outbound_dispatch" || log.eventType === "outbound_shipped") &&
    details.includes("reserved at request create") &&
    (change == null || change === 0)
  ) {
    return true;
  }
  return false;
}

function outboundEventSortKey(e: RawEvent): number {
  // Same request: schedule → edit → cancel restore → ship
  if (e.event === "Outbound Scheduled") return 10;
  if (e.event === "Outbound edited") return 20;
  if (e.event === "Outbound cancelled" || e.event === "Outbound cancelled — restored") return 30;
  if (e.event === "Outbound shipped" || e.event === "Shipped") return 40;
  if (e.outboundLinkKind === "reserve") return 10;
  if (e.outboundLinkKind === "dispatch") return 40;
  if (e.outboundLinkKind === "restore") return 30;
  return 0;
}

/** Prefer selected ship date over system createdAt for history date/order. */
function shippedEventTimestamp(s: ShippedItem): number {
  return businessOutboundTimestamp(s.date, s.createdAt);
}

/** Small slack so same-second / clock-skew events can still chain. */
const CHAIN_TIMESTAMP_SLACK_MS = 60_000;

/** True when `a` may precede `b` in the stock chain without jumping backward in time. */
function timestampAllowsPrecede(a: RawEvent, b: RawEvent): boolean {
  if (!a.timestamp || !b.timestamp) return true;
  return a.timestamp <= b.timestamp + CHAIN_TIMESTAMP_SLACK_MS;
}

function canLinkStockChain(a: RawEvent, b: RawEvent): boolean {
  if (a.qtyAfter == null || b.qtyBefore == null) return false;
  if (a.qtyAfter !== b.qtyBefore) return false;
  return timestampAllowsPrecede(a, b);
}

/** Pick next event when several are valid — stock chain only when time order agrees. */
function compareHistoryEventsTiebreak(a: RawEvent, b: RawEvent): number {
  // Same calendar day: warehouse receive / created before outbound (backdated ships must not
  // precede putaway). Do NOT apply this to Restock — restockedAt is wall-clock and must sort
  // with Date/Time so Newest-first stays consistent for every client.
  if (a.timestamp && b.timestamp && calendarDayKey(a.timestamp) === calendarDayKey(b.timestamp)) {
    const bothOutboundLinked = Boolean(a.outboundLinkKind) && Boolean(b.outboundLinkKind);
    if (!bothOutboundLinked) {
      const aIn = isSameDayInboundPriorityEvent(a);
      const bIn = isSameDayInboundPriorityEvent(b);
      const aOut = isOutboundHistoryEvent(a);
      const bOut = isOutboundHistoryEvent(b);
      if (aIn && bOut) return -1;
      if (aOut && bIn) return 1;
    }
  }

  // Calendar time first so Overview # / Newest-first matches Date+Time.
  const timeDiff = a.timestamp - b.timestamp;
  if (Math.abs(timeDiff) > CHAIN_TIMESTAMP_SLACK_MS) return timeDiff;

  if (canLinkStockChain(a, b)) return -1;
  if (canLinkStockChain(b, a)) return 1;

  const outboundOrder = outboundEventSortKey(a) - outboundEventSortKey(b);
  if (outboundOrder !== 0) return outboundOrder;

  const aDecrease = (a.qtyChange ?? 0) < 0;
  const bDecrease = (b.qtyChange ?? 0) < 0;
  if (aDecrease && bDecrease) {
    const aBefore = a.qtyBefore;
    const bBefore = b.qtyBefore;
    if (aBefore != null && bBefore != null && aBefore !== bBefore) {
      return bBefore - aBefore;
    }
    const aAfter = a.qtyAfter;
    const bAfter = b.qtyAfter;
    if (aAfter != null && bAfter != null && aAfter !== bAfter) {
      return bAfter - aAfter;
    }
  }

  const aIncrease = (a.qtyChange ?? 0) > 0;
  const bIncrease = (b.qtyChange ?? 0) > 0;
  if (aIncrease && bIncrease) {
    const aBefore = a.qtyBefore;
    const bBefore = b.qtyBefore;
    if (aBefore != null && bBefore != null && aBefore !== bBefore) {
      return aBefore - bBefore;
    }
    const aAfter = a.qtyAfter;
    const bAfter = b.qtyAfter;
    if (aAfter != null && bAfter != null && aAfter !== bAfter) {
      return aAfter - bAfter;
    }
  }

  const aInc = (a.qtyChange ?? 0) > 0;
  const bDec = (b.qtyChange ?? 0) < 0;
  if (
    aInc &&
    bDec &&
    a.qtyBefore != null &&
    b.qtyAfter != null &&
    a.qtyBefore === b.qtyAfter &&
    timestampAllowsPrecede(b, a)
  ) {
    return 1;
  }
  if (
    bIncrease &&
    aDecrease &&
    b.qtyBefore != null &&
    a.qtyAfter != null &&
    b.qtyBefore === a.qtyAfter &&
    timestampAllowsPrecede(a, b)
  ) {
    return -1;
  }

  if (timeDiff !== 0) return timeDiff;

  const aId = String(a.sourceId ?? "");
  const bId = String(b.sourceId ?? "");
  if (aId && bId && aId !== bId) return aId.localeCompare(bId);

  return 0;
}

/**
 * Order by business date/time (ship date, receive time, etc.).
 * Do not reorder by stored Before/After — backdated writes snapshot today's stock
 * and those links scramble the ledger. Every input event is kept.
 */
function sortHistoryEventsByChain(events: RawEvent[]): RawEvent[] {
  if (events.length <= 1) return events;
  return [...events].sort(compareHistoryEventsTiebreak);
}

function isInformationalOutboundDispatch(e: RawEvent): boolean {
  if (e.outboundLinkKind !== "dispatch") return false;
  if (e.qtyChange != null && e.qtyChange !== 0) return false;
  if (e.event === "Outbound shipped" || e.event === "Shipped") return true;
  return String(e.details ?? "").toLowerCase().includes("reserved at request create");
}

function resolveEventQtyChange(e: RawEvent): number | null {
  if (e.qtyChange != null && Number.isFinite(Number(e.qtyChange))) {
    return Math.trunc(Number(e.qtyChange));
  }
  if (
    e.qtyBefore != null &&
    e.qtyAfter != null &&
    Number.isFinite(Number(e.qtyBefore)) &&
    Number.isFinite(Number(e.qtyAfter))
  ) {
    return Math.trunc(Number(e.qtyAfter) - Number(e.qtyBefore));
  }
  return null;
}

/**
 * Rebuild Before/After as a continuous ledger in business-date order.
 * Stored snapshots are ignored for chaining (they freeze write-time stock and break
 * when admin backdates). Deltas are kept; levels are shifted so the last After
 * matches current on-hand quantity when known.
 */
function applyRunningBalances(
  events: RawEvent[],
  options?: { currentQuantity?: number | null }
): InventoryHistoryRow[] {
  const sorted = sortHistoryEventsByChain(events);
  let running = 0;
  const rows: Array<InventoryHistoryRow & { outboundLinkKind?: RawEvent["outboundLinkKind"] }> =
    [];

  for (const e of sorted) {
    const storedBefore = e.qtyBefore ?? null;
    const storedAfter = e.qtyAfter ?? null;
    let qtyChange = resolveEventQtyChange(e);

    const packLayoutOnly =
      qtyChange === 0 &&
      storedBefore != null &&
      storedAfter != null &&
      storedBefore === storedAfter;

    let qtyBefore: number | null;
    let qtyAfter: number | null;

    if (packLayoutOnly || isInformationalOutboundDispatch(e)) {
      qtyBefore = running;
      qtyAfter = running;
      qtyChange = 0;
    } else if (qtyChange != null && qtyChange !== 0) {
      qtyBefore = running;
      qtyAfter = running + qtyChange;
      running = qtyAfter;
    } else {
      // Non-stock row (notes / zero-delta): keep the running level, never drop the event.
      qtyBefore = running;
      qtyAfter = running;
      qtyChange = qtyChange ?? 0;
    }

    const { dateLabel, timeLabel } = formatLabels(e.timestamp);
    rows.push({
      seq: 0,
      timestamp: e.timestamp,
      dateLabel,
      timeLabel,
      event: e.event,
      eventType: e.eventType,
      qtyBefore,
      qtyChange,
      qtyAfter,
      details: e.details,
      user: formatHistoryBy(e.user, e.event),
      shipmentRequestId: e.shipmentRequestId ?? null,
      outboundLinkKind: e.outboundLinkKind ?? null,
    });
  }

  const currentQty =
    options?.currentQuantity != null && Number.isFinite(Number(options.currentQuantity))
      ? Math.max(0, Math.floor(Number(options.currentQuantity)))
      : null;
  if (currentQty != null && rows.length > 0) {
    const shift = currentQty - running;
    if (shift !== 0) {
      for (const r of rows) {
        if (r.qtyBefore != null) r.qtyBefore += shift;
        if (r.qtyAfter != null) r.qtyAfter += shift;
      }
    }
  }

  const withSeq = rows.map((r, i) => ({ ...r, seq: i + 1 }));

  return withSeq.map(({ outboundLinkKind, ...r }) => {
    if (!outboundLinkKind) return r;
    const lineIndex = shipmentLineIndexFromChangeLogId(r.sourceId);
    if (lineIndex == null) return r;
    return {
      ...r,
      details: appendShipmentRequestLineNumber(r.details, lineIndex),
    };
  });
}

export function buildInventoryHistory(
  item: InventoryItem,
  sources: InventoryHistorySources,
  options?: { includeInternalEvents?: boolean }
): InventoryHistoryRow[] {
  const includeInternal = options?.includeInternalEvents === true;
  const raw: RawEvent[] = [];
  const sourceRequestId = (item as InventoryItem & { sourceRequestId?: string }).sourceRequestId;
  const dispatchedOutboundRequestIds = new Set(
    (sources.shipmentRequests ?? [])
      .filter(
        (r) =>
          String(r.warehouseDispatchStatus ?? "")
            .trim()
            .toLowerCase() === "dispatched"
      )
      .map((r) => r.id)
  );
  /** Rejected / cancelled outbound requests — reserve rows stay for audit but are labeled clearly. */
  const cancelledOutboundRequestIds = new Set(
    (sources.shipmentRequests ?? [])
      .filter((r) => {
        const status = String(r.status ?? "")
          .trim()
          .toLowerCase();
        return status === "rejected" || status === "cancelled";
      })
      .map((r) => r.id)
  );

  const itemInboundLogs = inboundReceiveLogsForItem(item, sources.inboundReceiveLogs ?? []);
  const mergedInboundPutaway = mergeInboundReceiveLogs(itemInboundLogs);
  const requestById = new Map(sources.inventoryRequests.map((req) => [req.id, req]));
  const putawayRequestIds = new Set<string>();
  for (const log of itemInboundLogs) {
    const reqId = String(log.inventoryRequestId ?? "").trim();
    if (reqId) putawayRequestIds.add(reqId);
  }

  for (const row of mergedInboundPutaway) {
    if (row.goodQty <= 0) continue;
    const linkedRequest = row.inventoryRequestId
      ? requestById.get(row.inventoryRequestId) ?? null
      : null;
    const returnCredit = /product return/i.test(row.remarks ?? "");
    raw.push({
      timestamp: row.putawayAtMs,
      event: returnCredit
        ? "Product return received"
        : row.eventType === "restock"
          ? "Inbound restock (putaway)"
          : "Inbound received (putaway)",
      eventType: row.eventType === "restock" ? "restock" : "received",
      qtyBefore: row.goodQtyBefore,
      qtyAfter: row.goodQtyAfter,
      qtyChange: row.goodQty,
      details: formatInboundPutawayDetails(row, linkedRequest),
      user: "PSF Operations",
    });
  }

  for (const req of sources.inventoryRequests) {
    const linked = sourceRequestId && req.id === sourceRequestId;
    const byProductId = productIdsMatch(item, req.productId);
    const byName = namesMatch(item, req.productName) || skusMatch(item, req.sku);
    if (!linked && !byName && !byProductId) continue;

    const ts = toTimestamp(req.approvedAt ?? req.rejectedAt ?? req.requestedAt ?? req.addDate);
    const qty = req.receivedQuantity ?? req.quantity ?? 0;

    if (req.status === "approved") {
      // V2 putaway already recorded sellable qty — skip request approval to avoid double-count.
      if (putawayRequestIds.has(req.id)) continue;
      const isRestock = req.productSubType === "restock";
      raw.push({
        timestamp: ts,
        // receivedQuantity is units added this receive — not the on-hand total.
        // Leave qtyAfter unset so applyRunningBalances keeps a continuous stock line.
        event: isRestock ? "Restock" : "Inbound approved",
        eventType: isRestock ? "restock" : "received",
        qtyChange: qty > 0 ? qty : null,
        details: [
          req.inventoryType ? `Type: ${req.inventoryType}` : "",
          isRestock ? "Inbound restock" : "",
          req.remarks?.trim() ? `Remarks: ${req.remarks.trim()}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        user: req.approvedBy ?? "Admin",
      });
    } else if (req.status === "pending") {
      const isRestock =
        req.productSubType === "restock" ||
        (req.productSubType !== "new" && Boolean(String(req.productId || "").trim()));
      const qty = req.requestedQuantity ?? req.quantity;
      raw.push({
        timestamp: toTimestamp(req.requestedAt ?? req.addDate),
        event: isRestock ? "Restock requested" : "Inbound requested",
        eventType: "inbound_request",
        details: isRestock
          ? `Restock requested ${qty} units · not received yet · ${req.inventoryType ?? "product"}`
          : `Requested ${qty} units · ${req.inventoryType ?? "product"}`,
        user: req.requestedBy ?? "Client",
      });
    } else if (req.status === "rejected") {
      const isRestock =
        req.productSubType === "restock" ||
        (req.productSubType !== "new" && Boolean(String(req.productId || "").trim()));
      raw.push({
        timestamp: ts,
        event: isRestock ? "Restock rejected" : "Inbound rejected",
        eventType: "inbound_request",
        details: req.rejectionReason?.trim() || "Request rejected",
        user: req.rejectedBy ?? "Admin",
      });
    }
  }

  const addedTs = toTimestamp(item.dateAdded);
  const hasInboundQtyEvent = raw.some(
    (e) =>
      e.eventType === "received" ||
      e.eventType === "restock" ||
      (e.qtyChange != null && e.qtyChange > 0)
  );
  if (!hasInboundQtyEvent && addedTs > 0) {
    const remarks = String((item as InventoryItem & { remarks?: string }).remarks ?? "").trim();
    const addedMatch = remarks.match(/Added To Inventory:\s*(\d+)/i);
    const addedQty = addedMatch ? Math.max(0, Math.floor(Number(addedMatch[1]))) : null;
    const isReturn = remarks.includes("[Return Completed]");
    raw.push({
      timestamp: addedTs,
      event: isReturn ? "Product return received" : "Added to inventory",
      eventType: isReturn ? "received" : "created",
      qtyBefore: isReturn && addedQty != null ? 0 : null,
      qtyAfter: isReturn && addedQty != null ? addedQty : null,
      qtyChange: isReturn && addedQty != null ? addedQty : null,
      details: remarks || (item.source ? `Source: ${item.source}` : "Initial stock record"),
      user: isReturn ? "PSF Operations" : "System",
    });
  }

  for (const r of sources.restockHistory) {
    if (
      !productIdsMatch(item, (r as { productId?: string }).productId) &&
      !skusMatch(item, (r as { sku?: string }).sku) &&
      !namesMatch(item, r.productName)
    ) {
      continue;
    }
    raw.push({
      timestamp: toTimestamp(r.restockedAt),
      event: "Restock",
      eventType: "restock",
      qtyBefore: r.previousQuantity,
      qtyAfter: r.newQuantity,
      qtyChange: r.restockedQuantity,
      details: r.remarks?.trim() || `+${r.restockedQuantity} units`,
      user: r.restockedBy,
      sourceId: r.id ? String(r.id) : undefined,
    });
  }

  for (const e of sources.editLogs) {
    if (!namesMatch(item, e.productName) && !namesMatch(item, e.previousProductName)) continue;
    raw.push({
      timestamp: toTimestamp(e.editedAt),
      event: "Quantity / status edit",
      eventType: "edited",
      qtyBefore: e.previousQuantity,
      qtyAfter: e.newQuantity,
      details: [
        e.reason?.trim() ? e.reason.trim() : "",
        e.previousStatus !== e.newStatus
          ? `Status: ${e.previousStatus} → ${e.newStatus}`
          : "",
        e.previousProductName && e.previousProductName !== e.productName
          ? `Renamed from "${e.previousProductName}"`
          : "",
      ]
        .filter(Boolean)
        .join(" · "),
      user: e.editedBy,
    });
  }

  const outboundLifecycle = buildOutboundLifecyclePlan(
    sources.inventoryChangeLogs ?? [],
    item,
    {
      dispatchedRequestIds: dispatchedOutboundRequestIds,
      cancelledRequestIds: cancelledOutboundRequestIds,
      shipTimestampForRequest: (requestId) => {
        const fromShipped = sources.shipped.find(
          (s) =>
            String(
              (s as ShippedItem & { shipmentRequestId?: string }).shipmentRequestId ?? ""
            ).trim() === requestId
        );
        if (fromShipped) return shippedEventTimestamp(fromShipped) || 0;
        return businessOutboundTimestamp(
          (sources.shipmentRequests ?? []).find((r) => r.id === requestId)?.date
        );
      },
    }
  );

  const adminCorrectionPlan = foldAdminShippedCorrectionPairs(sources.inventoryChangeLogs ?? []);

  for (const log of sources.inventoryChangeLogs ?? []) {
    if (!inventoryChangeLogMatchesItem(log, item)) {
      continue;
    }
    const logId = log.id ? String(log.id) : "";
    if (logId && adminCorrectionPlan.skipIds.has(logId)) {
      continue;
    }
    if (logId && outboundLifecycle.skipIds.has(logId)) {
      continue;
    }
    const packDetailsChange = isPackDetailsChangeLog(log);
    const lifecycleFold = logId ? outboundLifecycle.byPrimaryId.get(logId) : undefined;

    // Hide no-op cancel-restore and zero-delta dispatch (stock already moved on reserve).
    if (
      !packDetailsChange &&
      !lifecycleFold &&
      isZeroStockChangeLog(log) &&
      (log.eventType === "outbound_restored" ||
        log.eventType === "outbound_dispatch" ||
        log.eventType === "outbound_shipped")
    ) {
      continue;
    }

    const reqIdForLabel = String(log.shipmentRequestId ?? "").trim();
    const requestAlreadyDispatched =
      Boolean(reqIdForLabel) && dispatchedOutboundRequestIds.has(reqIdForLabel);
    const requestCancelled =
      Boolean(reqIdForLabel) && cancelledOutboundRequestIds.has(reqIdForLabel);
    const lifecycleDispatched = Boolean(lifecycleFold) && requestAlreadyDispatched;

    const adminCorrection =
      (logId ? adminCorrectionPlan.viewById.get(logId) : undefined) ??
      adminShippedCorrectionView(log);

    const eventLabel = adminCorrection
      ? adminCorrection.event
      : packDetailsChange
      ? "Pack details change"
      : lifecycleFold
        ? lifecycleFold.cancelled
          ? "Outbound cancelled"
          : lifecycleDispatched
            ? "Shipped"
            : "Outbound Scheduled"
        : log.eventType === "outbound_awaiting_ship"
          ? "Outbound Scheduled"
          : log.eventType === "outbound_restored"
            ? "Outbound cancelled — restored"
            : log.eventType === "outbound_line_restored"
              ? String(log.details ?? "")
                  .toLowerCase()
                  .includes("removed")
                ? "Outbound line removed — restored"
                : "Outbound line edited — restored"
              : log.eventType === "outbound_line_reserved"
                ? requestAlreadyDispatched
                  ? "Shipped — admin added units to request"
                  : String(log.details ?? "")
                        .toLowerCase()
                        .includes("added")
                    ? "Outbound line added — reserved"
                    : "Outbound line edited — additional reserve"
                : log.eventType === "outbound_dispatch" || log.eventType === "outbound_shipped"
                  ? "Shipped"
                  : log.eventType === "quarantine_hold"
                    ? "Moved to quarantine"
                    : log.eventType === "quarantine_release"
                      ? "Released from quarantine"
                      : log.eventType === "quarantine_dispose" || log.eventType === "dispose"
                        ? "Disposed from quarantine"
                        : log.eventType === "shopify_quick_fulfill" ||
                            log.eventType === "shopify_qf_product_correct_credit" ||
                            log.eventType === "shopify_qf_product_correct_debit"
                          ? "Shopify quick fulfill"
                          : log.eventType === "ebay_quick_fulfill"
                            ? "eBay quick fulfill"
                            : log.eventType === "inventory_product_merge"
                              ? "Products merged"
                              : Number(log.qtyChange) === 0 &&
                                  Number.isFinite(Number(log.qtyBefore)) &&
                                  Number(log.qtyBefore) === Number(log.qtyAfter)
                                ? "Pack details change"
                                : "Stock removed";

    const shippedLine = findShippedLineForChangeLog(sources.shipped, log, item);
    const requestPack = findPackFromShipmentRequest(sources, log, item);
    const packOf =
      (log.packOf != null && Number(log.packOf) > 0 ? Math.floor(Number(log.packOf)) : null) ??
      shippedLine?.packOf ??
      requestPack?.packOf ??
      parsePackOfFromText(log.details) ??
      parsePackOfFromText(log.shipTo);
    const boxesShipped =
      (log.boxesShipped != null && Number(log.boxesShipped) > 0
        ? Math.floor(Number(log.boxesShipped))
        : null) ??
      shippedLine?.boxesShipped ??
      requestPack?.boxesShipped ??
      null;
    const isProductMerge = log.eventType === "inventory_product_merge";

    const details = (() => {
      if (adminCorrection) return adminCorrection.details;
      if (isProductMerge) {
        return formatProductMergeDetails(log, sources);
      }
      if (packDetailsChange) {
        const stored = String(log.details ?? "").trim();
        if (stored) return stored;
      }
      if (isQuarantineChangeLog(log)) {
        return String(log.details ?? "").trim() || eventLabel;
      }
      const isShopifyQf =
        log.eventType === "shopify_quick_fulfill" ||
        log.eventType === "shopify_qf_product_correct_credit" ||
        log.eventType === "shopify_qf_product_correct_debit";
      if (isShopifyQf) {
        const stored = String(log.details ?? "").trim();
        const orderName = String(
          (log as InventoryChangeLog & { shopifyOrderName?: string | null }).shopifyOrderName ?? ""
        ).trim();
        if (stored) return stored;
        if (orderName) return `Shopify quick fulfill · ${orderName}`;
      }
      if (lifecycleFold) {
        return formatOutboundLifecycleDetails({
          fold: lifecycleFold,
          shipmentRequestId: log.shipmentRequestId,
        });
      }
      if (log.eventType === "outbound_restored") {
        const units = Math.abs(Number(log.qtyChange) || 0);
        const date = shortHistoryDate(toTimestamp(log.at));
        const reason = cancelReasonFromChangeLogDetails(log.details);
        const lines = [
          `${date ? `1. ${date}` : "1."} outbound cancelled ${units} units restored`,
        ];
        if (reason) {
          lines.push(
            reason.toLowerCase().startsWith("reason:") ? reason : `Reason: ${reason}`
          );
        }
        return lines.join("\n");
      }
      return formatOutboundShipmentDetails({
        units: shippedLine?.units ?? Math.abs(Number(log.qtyChange) || 0),
        packOf,
        boxesShipped,
        fallbackText: log.details,
        shipmentRequestId: log.shipmentRequestId,
        lotBreakdown: lotBreakdownFromChangeLog(log),
        cancelReason:
          log.eventType === "outbound_line_restored" ||
          log.eventType === "outbound_line_reserved"
            ? cancelReasonFromChangeLogDetails(log.details)
            : null,
      });
    })();

    const isPackLayoutOnly = packDetailsChange;

    const historyEventType = adminCorrection
      ? ("edited" as const)
      : lifecycleFold
      ? lifecycleFold.cancelled
        ? ("restock" as const)
        : lifecycleDispatched
          ? ("shipped" as const)
          : ("edited" as const)
      : log.eventType === "outbound_line_restored" || log.eventType === "outbound_line_reserved"
        ? ("edited" as const)
        : log.eventType === "outbound_restored" ||
            log.eventType === "shopify_qf_product_correct_credit" ||
            log.eventType === "quarantine_release" ||
            isProductMerge
          ? ("restock" as const)
          : isQuarantineChangeLog(log)
            ? log.eventType === "quarantine_dispose" || log.eventType === "dispose"
              ? ("disposed" as const)
              : ("quarantine" as const)
            : ("shipped" as const);

    const isReservedAtCreateDispatch =
      !lifecycleFold &&
      log.eventType === "outbound_dispatch" &&
      String(log.details ?? "").toLowerCase().includes("reserved at request create") &&
      (log.qtyChange == null || Number(log.qtyChange) === 0);

    if (isReservedAtCreateDispatch) {
      continue;
    }

    const isLineEditEvent =
      Boolean(adminCorrection) ||
      (!lifecycleFold &&
        (log.eventType === "outbound_line_reserved" ||
          log.eventType === "outbound_line_restored" ||
          log.eventType === "outbound_line_pack_updated" ||
          log.eventType === "outbound_restored"));
    const linkedShipped =
      !isLineEditEvent && log.shippedId != null
        ? sources.shipped.find((s) => s.id === String(log.shippedId).trim())
        : undefined;
    const shippedByRequest =
      !linkedShipped &&
      (lifecycleDispatched || requestAlreadyDispatched || log.eventType === "outbound_dispatch") &&
      reqIdForLabel
        ? sources.shipped.find(
            (s) =>
              String(
                (s as ShippedItem & { shipmentRequestId?: string }).shipmentRequestId ?? ""
              ).trim() === reqIdForLabel
          )
        : undefined;
    const requestShipDateMs =
      (lifecycleDispatched ||
        ((requestAlreadyDispatched || log.eventType === "outbound_dispatch") &&
          !requestCancelled &&
          !isLineEditEvent)) &&
      reqIdForLabel
        ? businessOutboundTimestamp(
            (sources.shipmentRequests ?? []).find((r) => r.id === reqIdForLabel)?.date
          )
        : 0;
    const changeLogTimestamp = adminCorrection
      ? toTimestamp(log.at)
      : (lifecycleFold?.displayTimestamp && lifecycleFold.displayTimestamp > 0
        ? lifecycleFold.displayTimestamp
        : 0) ||
      (lifecycleDispatched
        ? requestShipDateMs ||
          (linkedShipped || shippedByRequest
            ? shippedEventTimestamp(linkedShipped ?? shippedByRequest!) || 0
            : 0)
        : 0) ||
      (linkedShipped || shippedByRequest
        ? shippedEventTimestamp(linkedShipped ?? shippedByRequest!) || 0
        : 0) ||
      requestShipDateMs ||
      toTimestamp(log.at);

    const actedBy = String(
      (log as InventoryChangeLog & { actedByName?: string | null }).actedByName ?? ""
    ).trim();

    raw.push({
      timestamp: changeLogTimestamp,
      event: eventLabel,
      eventType: historyEventType,
      qtyBefore: adminCorrection || isPackLayoutOnly || lifecycleFold ? null : log.qtyBefore,
      qtyAfter: adminCorrection || isPackLayoutOnly || lifecycleFold ? null : log.qtyAfter,
      qtyChange: isPackLayoutOnly
        ? null
        : adminCorrection
          ? adminCorrection.qtyChange
          : lifecycleFold
            ? lifecycleFold.netQty
            : log.qtyChange,
      details,
      user: adminCorrection
        ? actedBy ||
          String(
            (log as InventoryChangeLog & { correctedByName?: string | null }).correctedByName ?? ""
          ).trim() ||
          "Admin"
        : isProductMerge
          ? "System"
          : isQuarantineChangeLog(log)
            ? actedBy || "Quarantine"
            : "Fulfillment",
      shipmentRequestId: log.shipmentRequestId ?? null,
      sourceId: log.id ? String(log.id) : undefined,
      outboundLinkKind: lifecycleFold
        ? lifecycleDispatched
          ? "dispatch"
          : "reserve"
        : log.eventType === "outbound_dispatch" || log.eventType === "outbound_shipped"
          ? "dispatch"
          : log.eventType === "outbound_awaiting_ship" || log.eventType === "outbound_line_reserved"
            ? "reserve"
            : log.eventType === "outbound_restored" || log.eventType === "outbound_line_restored"
              ? "restore"
              : null,
    });
  }

  // Only suppress shipped[] fallback when a change log for THIS product actually
  // renders (non-zero). Zero-delta dispatch/ship logs are hidden above but used to
  // still block fallback via shippedId — that dropped real Shipped rows from history.
  const shippedIdsFromChangeLogs = new Set(
    (sources.inventoryChangeLogs ?? [])
      .filter((log) => inventoryChangeLogMatchesItem(log, item))
      .filter((log) => {
        if (isAdminShippedCorrectionType(String(log.eventType ?? ""))) return false;
        if (
          !isPackDetailsChangeLog(log) &&
          isZeroStockChangeLog(log) &&
          (log.eventType === "outbound_restored" ||
            log.eventType === "outbound_dispatch" ||
            log.eventType === "outbound_shipped")
        ) {
          return false;
        }
        return Boolean(log.shippedId != null && String(log.shippedId).trim());
      })
      .map((log) => String(log.shippedId).trim())
  );
  const outboundQtyByRequestProduct = new Set<string>();
  for (const log of sources.inventoryChangeLogs ?? []) {
    if (!inventoryChangeLogMatchesItem(log, item)) continue;
    if (!isOutboundInventoryChangeLog(log)) continue;
    if (log.qtyChange == null || log.qtyChange === 0) continue;
    const reqId = String(log.shipmentRequestId ?? "").trim();
    const productId = String(log.inventoryId ?? item.id).trim();
    if (reqId && productId) {
      outboundQtyByRequestProduct.add(`${reqId}:${productId}`);
    }
  }

  for (const s of sources.shipped) {
    // Avoid double-counting when inventoryChangeLogs already recorded this shipment.
    if (s.id && shippedIdsFromChangeLogs.has(s.id)) continue;
    const shipmentRequestId = String(
      (s as ShippedItem & { shipmentRequestId?: string }).shipmentRequestId ?? ""
    ).trim();
    if (shipmentRequestId) {
      const coveredByChangeLog = productIdsOnShippedRecord(s).some((productId) =>
        outboundQtyByRequestProduct.has(`${shipmentRequestId}:${productId}`)
      );
      if (coveredByChangeLog) continue;
    }
    if ((s as ShippedItem & { quickFulfill?: boolean }).quickFulfill === true) continue;
    const lines: Array<{
      name: string;
      units: number;
      packOf?: number;
      boxesShipped?: number;
      qtyBefore?: number | null;
      qtyAfter?: number | null;
    }> = [];
    const correctionDelta = s.id
      ? adminCorrectionStockDelta(sources.inventoryChangeLogs, String(s.id), item)
      : 0;
    let appliedCorrection = false;
    if (s.items?.length) {
      for (const line of s.items) {
        const matchesLine =
          productIdsMatch(item, line.productId) ||
          namesMatch(item, line.productName) ||
          skusMatch(item, line.sku);
        if (!matchesLine) continue;
        let units = unitsShippedFromLine(line);
        if (!appliedCorrection) {
          units += correctionDelta;
          appliedCorrection = true;
        }
        if (units <= 0) continue;
        const snapshot = stockSnapshotFromRemaining(line.remainingQty, units);
        lines.push({
          name: line.productName,
          units,
          packOf: line.packOf,
          boxesShipped: line.boxesShipped,
          qtyBefore: snapshot?.qtyBefore ?? null,
          qtyAfter: snapshot?.qtyAfter ?? null,
        });
      }
    } else if (namesMatch(item, s.productName) || productIdsMatch(item, (s as ShippedItem & { productId?: string }).productId)) {
      let units = unitsShippedFromLine({
        shippedQty: s.shippedQty ?? s.totalUnits,
        boxesShipped: s.boxesShipped ?? s.totalBoxes,
        packOf: s.packOf,
      });
      units += correctionDelta;
      appliedCorrection = true;
      if (units > 0) {
        const snapshot = stockSnapshotFromRemaining(s.remainingQty, units);
        lines.push({
          name: s.productName!,
          units,
          packOf: s.packOf,
          boxesShipped: s.boxesShipped ?? s.totalBoxes,
          qtyBefore: snapshot?.qtyBefore ?? null,
          qtyAfter: snapshot?.qtyAfter ?? null,
        });
      }
    }
    if (!appliedCorrection && correctionDelta > 0) {
      lines.push({
        name: item.productName,
        units: correctionDelta,
      });
    }

    const returnDirectShip =
      (s as ShippedItem & { returnDirectShip?: boolean }).returnDirectShip === true ||
      Boolean(String((s as ShippedItem & { returnRequestId?: string }).returnRequestId ?? "").trim());

    for (const line of lines) {
      const qtyChange = returnDirectShip ? 0 : -line.units;
      // Skip zero-stock "Shipped" rows (already reserved/dispatched elsewhere).
      if (!returnDirectShip && qtyChange === 0) continue;
      raw.push({
        timestamp: shippedEventTimestamp(s),
        event: "Shipped",
        eventType: "shipped",
        qtyBefore: returnDirectShip ? null : line.qtyBefore,
        qtyAfter: returnDirectShip ? null : line.qtyAfter,
        qtyChange,
        details: returnDirectShip
          ? [
              `Shipped ${line.units} units`,
              s.shipTo ? `to ${s.shipTo}` : "",
              "Product return (not taken from on-hand stock)",
              s.remarks?.trim() || "",
        ]
          .filter(Boolean)
              .join(" · ")
          : formatOutboundShipmentDetails({
              units: line.units,
              packOf: line.packOf,
              boxesShipped: line.boxesShipped,
            }),
        user: "Fulfillment",
        sourceId: s.id ? `${s.id}:${line.name}` : undefined,
      });
    }
  }

  if (includeInternal) {
    for (const t of sources.inventoryTransfers) {
      if (!productIdsMatch(item, t.inventoryId) && !namesMatch(item, t.productName)) continue;
      raw.push({
        timestamp: toTimestamp(t.movedAt),
        event: "Internal transfer",
        eventType: "transfer",
        qtyChange: -t.quantity,
        details: [
          t.fromLocationName || t.fromLocationId
            ? `From: ${t.fromLocationName ?? t.fromLocationId}`
            : "",
          t.toLocationName || t.toLocationId
            ? `To: ${t.toLocationName ?? t.toLocationId}`
            : "",
          t.reason?.trim() ? t.reason.trim() : "",
        ]
          .filter(Boolean)
          .join(" · "),
        user: t.movedBy ?? "Admin",
      });
    }
  }

  for (const d of sources.deleteLogs) {
    if (!namesMatch(item, d.productName)) continue;
    raw.push({
      timestamp: toTimestamp(d.deletedAt),
      event: "Deleted",
      eventType: "deleted",
      qtyBefore: d.quantity,
      qtyAfter: 0,
      qtyChange: -d.quantity,
      details: d.reason?.trim() || `Was ${d.status}`,
      user: d.deletedBy,
    });
  }

  for (const r of sources.recycledInventory) {
    if (!namesMatch(item, r.productName)) continue;
    raw.push({
      timestamp: toTimestamp(r.recycledAt),
      event: "Disposed / recycled",
      eventType: "disposed",
      qtyBefore: r.quantity,
      qtyAfter: 0,
      qtyChange: -r.quantity,
      details: r.remarks?.trim() || "Removed from active inventory",
      user: r.recycledBy,
    });
  }

  if (raw.length === 0 && item.quantity != null) {
    raw.push({
      timestamp: addedTs || Date.now(),
      event: "Current stock",
      eventType: "created",
      qtyAfter: item.quantity,
      details: "No historical events found — showing current quantity only.",
      user: "—",
    });
  }

  // Merged-away rows are qty 0 on purpose — do not shift their historical +restock/−ship
  // chain down to zero (that would rewrite e.g. +444 / −4 into nonsense before/after).
  const mergedAway = Boolean(String(item.mergedIntoInventoryId ?? "").trim());
  return applyRunningBalances(raw, {
    currentQuantity: mergedAway ? null : item.quantity,
  });
}

export function formatQtyCell(n: number | null): string {
  if (n == null || Number.isNaN(n)) return "—";
  return String(n);
}

export function formatChangeCell(n: number | null): string {
  if (n == null || Number.isNaN(n)) return "—";
  if (n > 0) return `+${n}`;
  return String(n);
}

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function inventoryHistoryToCsv(
  item: InventoryItem,
  rows: InventoryHistoryRow[],
  ownerLabel?: string
): string {
  const header = [
    "Sequence",
    "Date",
    "Time",
    "Event",
    "Qty Before",
    "Action (+/-)",
    "Qty After",
    "Details",
    "User",
    "Product",
    "SKU",
    "Account",
  ];
  const lines = [
    header.join(","),
    ...rows.map((r) =>
      [
        r.seq,
        r.dateLabel,
        r.timeLabel,
        r.event,
        formatQtyCell(r.qtyBefore),
        formatChangeCell(r.qtyChange),
        formatQtyCell(r.qtyAfter),
        r.details,
        r.user,
        item.productName,
        item.sku ?? "",
        ownerLabel ?? "",
      ]
        .map((c) => csvEscape(String(c ?? "")))
        .join(",")
    ),
  ];
  if (item.quantity != null) {
    lines.push(
      [
        rows.length + 1,
        format(new Date(), "MMM d, yyyy"),
        format(new Date(), "h:mm a"),
        "Current on hand",
        "",
        "",
        item.quantity,
        "As of export",
        "",
        item.productName,
        item.sku ?? "",
        ownerLabel ?? "",
      ]
        .map((c) => csvEscape(String(c)))
        .join(",")
    );
  }
  return lines.join("\r\n");
}

export function downloadInventoryHistoryCsv(
  item: InventoryItem,
  rows: InventoryHistoryRow[],
  ownerLabel?: string
): void {
  const csv = inventoryHistoryToCsv(item, rows, ownerLabel);
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const slug = (item.sku || item.productName)
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  const a = document.createElement("a");
  a.href = url;
  a.download = `inventory-history-${slug || "product"}-${format(new Date(), "yyyy-MM-dd")}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export type InventorySheetProductFields = {
  productName: string;
  sku: string;
  quantity: number;
  status: string;
  expiryLots: string;
  dateAdded: string;
};

/**
 * History for one Excel/CSV cell: one compact line per event, then joined with
 * Excel CHAR(10) formula so the sheet stays 1 row/product and Wrap Text works.
 */
export function formatInventoryHistoryForCsvCell(rows: InventoryHistoryRow[]): string {
  if (rows.length === 0) return "";
  const lines = rows.map((r) => {
    const change = formatChangeCell(r.qtyChange);
    const before = formatQtyCell(r.qtyBefore);
    const after = formatQtyCell(r.qtyAfter);
    const stock =
      before || change || after
        ? ` | ${before || "—"} → ${change || "—"} → ${after || "—"}`
        : "";
    const details = String(r.details ?? "")
      .trim()
      .replace(/\s+/g, " ");
    const user = String(r.user ?? "").trim();
    return [
      `${r.seq}. ${r.dateLabel} ${r.timeLabel} · ${r.event}${stock}`,
      details || null,
      user ? `By: ${user}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
  });
  return excelMultilineCsvFormula(lines);
}

/**
 * One sheet, one row per product; full history in a single multiline History cell.
 */
export function buildInventoryWithHistorySheetRows(
  products: Array<{ item: InventoryItem; fields: InventorySheetProductFields }>,
  sources: InventoryHistorySources
): Array<{
  "Product Name": string;
  SKU: string;
  Quantity: number;
  Status: string;
  "Expiry Lots": string;
  "Date Added": string;
  History: string;
}> {
  return products.map(({ item, fields }) => {
    const history = buildInventoryHistory(item, sources, { includeInternalEvents: false }).filter(
      (r) => r.eventType !== "transfer"
    );
    return {
      "Product Name": fields.productName,
      SKU: fields.sku,
      Quantity: fields.quantity,
      Status: fields.status,
      "Expiry Lots": fields.expiryLots,
      "Date Added": fields.dateAdded,
      History: formatInventoryHistoryForCsvCell(history),
    };
  });
}

/** Inbound putaway logs linked to this inventory row (SKU, request, or id). */
export function inboundReceiveLogsForItem(
  item: InventoryItem,
  logs: InboundReceiveLog[]
): InboundReceiveLog[] {
  const sourceRequestId = (item as InventoryItem & { sourceRequestId?: string }).sourceRequestId;
  return logs
    .filter((log) => {
      if (productIdsMatch(item, log.inventoryId)) return true;
      if (sourceRequestId && log.inventoryRequestId === sourceRequestId) return true;
      if (skusMatch(item, log.sku)) return true;
      return namesMatch(item, log.productName);
    })
    .sort((a, b) => toTimestamp(b.putawayAt) - toTimestamp(a.putawayAt));
}

/** Total units received on an inbound request (warehouse putaway or legacy approve). */
export function getInboundRequestReceivedTotal(req: InventoryRequest): number {
  const whGood = req.warehouseGoodReceivedQty;
  const whDamaged = req.warehouseDamagedReceivedQty;
  if (typeof whGood === "number" || typeof whDamaged === "number") {
    return Math.max(0, Number(whGood ?? 0)) + Math.max(0, Number(whDamaged ?? 0));
  }
  const approved = getReceivedQuantity(req);
  if (approved != null) return approved;
  return 0;
}

/** Cumulative received after this putaway (sellable after, else this session total). */
export function inboundReceivedAfterPutaway(
  row: Pick<MergedInboundReceiveRow, "goodQtyAfter" | "totalReceived" | "goodQty" | "damagedQty">
): number {
  if (row.goodQtyAfter != null && Number.isFinite(row.goodQtyAfter)) {
    return Math.max(0, Math.floor(row.goodQtyAfter));
  }
  return Math.max(0, Math.floor(Number(row.totalReceived) || row.goodQty + row.damagedQty || 0));
}

/** Overview / CSV details for one inbound putaway session. */
export function formatInboundPutawayDetails(
  row: Pick<
    MergedInboundReceiveRow,
    | "goodQty"
    | "damagedQty"
    | "goodBinPath"
    | "damagedLocation"
    | "remarks"
    | "totalReceived"
    | "goodQtyAfter"
  >,
  request: InventoryRequest | null
): string {
  const parts: string[] = [];
  if (request) {
    const requested = getRequestedQuantity(request);
    if (requested > 0) {
      // Per-event cumulative after this putaway — not the (possibly double-counted) request total.
      const receivedTotal = inboundReceivedAfterPutaway(row);
      parts.push(`Requested: ${requested} · Received: ${receivedTotal}`);
    }
  }
  parts.push(`+${row.goodQty} sellable units`);
  if (row.goodBinPath) parts.push(`Bin: ${row.goodBinPath}`);
  if (row.damagedQty > 0) parts.push(`${row.damagedQty} damaged (not sellable)`);
  if (row.damagedLocation) parts.push(`Damaged bin: ${row.damagedLocation}`);
  if (row.remarks?.trim()) parts.push(row.remarks.trim());
  return parts.filter(Boolean).join(" · ");
}

/** One display row per receive session (good + damaged putaway merged). */
export type MergedInboundReceiveRow = {
  id: string;
  eventType: "initial" | "restock";
  putawayAtMs: number;
  inventoryRequestId: string | null;
  totalReceived: number;
  goodQty: number;
  damagedQty: number;
  goodBinPath: string | null;
  damagedLocation: string | null;
  goodQtyBefore: number | null;
  goodQtyAfter: number | null;
  remarks: string | null;
  photoUrls: string[];
  sourceLogIds: string[];
};

function inboundMergeKey(log: InboundReceiveLog): string {
  // 2-minute window so good + damaged putaways from one receive land together
  const window = Math.floor(toTimestamp(log.putawayAt) / 120_000);
  const eventType = log.eventType === "restock" ? "restock" : "initial";
  const req = (log.inventoryRequestId ?? "").trim();
  if (req) return `req:${req}|${eventType}|${window}`;
  const carton = (log.cartonId ?? "").trim();
  if (carton) return `carton:${carton}|${eventType}|${window}`;
  // Logs are already filtered to one product — same window = one operation
  const sku = (log.sku ?? "").trim().toLowerCase();
  const name = (log.productName ?? "").trim().toLowerCase();
  const inv = (log.inventoryId ?? "").trim();
  return `item:${inv || sku || name}|${eventType}|${window}`;
}

function areComplementaryInboundLogs(a: InboundReceiveLog, b: InboundReceiveLog): boolean {
  const aGood = Math.max(0, Number(a.goodQty) || 0);
  const aDamaged = Math.max(0, Number(a.damagedQty) || 0);
  const bGood = Math.max(0, Number(b.goodQty) || 0);
  const bDamaged = Math.max(0, Number(b.damagedQty) || 0);
  const aOnlyDamaged = aDamaged > 0 && aGood === 0;
  const aOnlyGood = aGood > 0 && aDamaged === 0;
  const bOnlyDamaged = bDamaged > 0 && bGood === 0;
  const bOnlyGood = bGood > 0 && bDamaged === 0;
  return (aOnlyGood && bOnlyDamaged) || (aOnlyDamaged && bOnlyGood);
}

/** Merge separate good/damaged putaway docs from the same receive into one row. */
export function mergeInboundReceiveLogs(logs: InboundReceiveLog[]): MergedInboundReceiveRow[] {
  const groups = new Map<string, InboundReceiveLog[]>();
  for (const log of logs) {
    const key = inboundMergeKey(log);
    const list = groups.get(key) ?? [];
    list.push(log);
    groups.set(key, list);
  }

  // Second pass: if request/carton keys still split a good-only + damaged-only pair
  // at the same time, fold them together (common when lineIds differ).
  let groupList = [...groups.values()];
  const used = new Set<number>();
  const folded: InboundReceiveLog[][] = [];
  for (let i = 0; i < groupList.length; i++) {
    if (used.has(i)) continue;
    let combined = [...groupList[i]];
    const eventType = combined[0]?.eventType === "restock" ? "restock" : "initial";
    const ts = Math.max(...combined.map((l) => toTimestamp(l.putawayAt)));
    for (let j = i + 1; j < groupList.length; j++) {
      if (used.has(j)) continue;
      const other = groupList[j];
      const otherType = other[0]?.eventType === "restock" ? "restock" : "initial";
      if (otherType !== eventType) continue;
      const otherTs = Math.max(...other.map((l) => toTimestamp(l.putawayAt)));
      if (Math.abs(ts - otherTs) > 120_000) continue;
      const canFold = combined.some((a) => other.some((b) => areComplementaryInboundLogs(a, b)));
      if (!canFold) continue;
      combined = [...combined, ...other];
      used.add(j);
    }
    used.add(i);
    folded.push(combined);
  }
  groupList = folded;

  const merged: MergedInboundReceiveRow[] = [];
  for (const group of groupList) {
    const sorted = [...group].sort((a, b) => toTimestamp(b.putawayAt) - toTimestamp(a.putawayAt));
    let goodQty = 0;
    let damagedQty = 0;
    let goodBinPath: string | null = null;
    let damagedLocation: string | null = null;
    let goodQtyBefore: number | null = null;
    let goodQtyAfter: number | null = null;
    let beforeTs = Number.POSITIVE_INFINITY;
    let afterTs = 0;
    const remarks: string[] = [];
    const photoUrls: string[] = [];
    const sourceLogIds: string[] = [];
    let putawayAtMs = 0;
    let inventoryRequestId: string | null = null;
    let eventType: "initial" | "restock" = sorted[0]?.eventType === "restock" ? "restock" : "initial";

    for (const log of sorted) {
      sourceLogIds.push(log.id);
      const reqId = String(log.inventoryRequestId ?? "").trim();
      if (reqId && !inventoryRequestId) inventoryRequestId = reqId;
      const g = Math.max(0, Number(log.goodQty) || 0);
      const d = Math.max(0, Number(log.damagedQty) || 0);
      goodQty += g;
      damagedQty += d;
      const logTs = toTimestamp(log.putawayAt);
      if (logTs > putawayAtMs) putawayAtMs = logTs;
      if (log.eventType === "restock") eventType = "restock";

      if (g > 0 && log.binPath?.trim() && !goodBinPath) {
        goodBinPath = log.binPath.trim();
      }
      if (log.goodQtyBefore != null && Number.isFinite(Number(log.goodQtyBefore)) && logTs <= beforeTs) {
        beforeTs = logTs || beforeTs;
        goodQtyBefore = Math.floor(Number(log.goodQtyBefore));
      }
      if (log.goodQtyAfter != null && Number.isFinite(Number(log.goodQtyAfter)) && logTs >= afterTs) {
        afterTs = logTs;
        goodQtyAfter = Math.floor(Number(log.goodQtyAfter));
      }
      if (d > 0 && !damagedLocation) {
        const loc = log.binPath?.trim() || log.stagingArea?.trim() || null;
        if (loc) damagedLocation = loc;
      }
      if (log.remarks?.trim()) remarks.push(log.remarks.trim());
      if (log.photoUrls?.length) photoUrls.push(...log.photoUrls);
    }

    merged.push({
      id: sourceLogIds.slice().sort().join("_") || `merged-${putawayAtMs}`,
      eventType,
      putawayAtMs,
      inventoryRequestId,
      totalReceived: goodQty + damagedQty,
      goodQty,
      damagedQty,
      goodBinPath,
      damagedLocation,
      goodQtyBefore,
      goodQtyAfter,
      remarks: remarks.length ? [...new Set(remarks)].join(" · ") : null,
      photoUrls: [...new Set(photoUrls)],
      sourceLogIds,
    });
  }

  return merged.sort((a, b) => b.putawayAtMs - a.putawayAtMs);
}

export function formatInboundLogDate(log: InboundReceiveLog | Pick<MergedInboundReceiveRow, "putawayAtMs">): string {
  const ts =
    "putawayAtMs" in log && typeof log.putawayAtMs === "number"
      ? log.putawayAtMs
      : toTimestamp((log as InboundReceiveLog).putawayAt);
  if (!ts) return "—";
  return format(new Date(ts), "MMM d, yyyy · h:mm a");
}

/** Most recent event that drove sellable quantity to zero. */
export function findLastStockOutCause(
  item: InventoryItem,
  sources: InventoryHistorySources
): StockOutSummary | null {
  const rows = buildInventoryHistory(item, sources, { includeInternalEvents: false });
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row.qtyAfter !== 0) continue;
    if (row.qtyChange != null && row.qtyChange >= 0) continue;
    return {
      timestamp: row.timestamp,
      event: row.event,
      qtyBefore: row.qtyBefore,
      qtyChange: row.qtyChange,
      qtyAfter: row.qtyAfter,
      details: row.details,
    };
  }

  const lastDecrease = [...rows]
    .reverse()
    .find((row) => row.qtyChange != null && row.qtyChange < 0);
  if (!lastDecrease) return null;

  return {
    timestamp: lastDecrease.timestamp,
    event: lastDecrease.event,
    qtyBefore: lastDecrease.qtyBefore,
    qtyChange: lastDecrease.qtyChange,
    qtyAfter: lastDecrease.qtyAfter,
    details: lastDecrease.details,
  };
}

export function formatStockOutSummary(summary: StockOutSummary): string {
  const dateLabel = summary.timestamp
    ? format(new Date(summary.timestamp), "MMM d, yyyy")
    : "Unknown date";
  const change =
    summary.qtyChange != null
      ? `${summary.qtyChange > 0 ? "+" : ""}${summary.qtyChange} units`
      : "quantity reduced";
  const parts = [summary.event, change, dateLabel];
  if (summary.details?.trim()) parts.push(summary.details.trim());
  return parts.filter(Boolean).join(" · ");
}
