import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  Timestamp,
  where,
  deleteField,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  consumeExpiryBatches,
  consumeExpiryBatchesFromAllocations,
  earliestExpiryFromBatches,
  normalizeExpiryLotAllocations,
  reconcileExpiryBatchesToOnHand,
  restoreExpiryBatches,
  sumExpiryLotAllocations,
  type ExpiryLotAllocation,
  type StockRotationPolicy,
} from "@/lib/inventory-expiry-batches";
import { formatOutboundPackLine } from "@/lib/warehouse-outbound-lines";
import type { InventoryItem } from "@/types";

export type { StockRotationPolicy, ExpiryLotAllocation };

/** Explicit fefo/fifo/manual — unused “auto” / empty falls through. */
function explicitStockRotationPolicy(value: unknown): StockRotationPolicy | null {
  const raw = String(value ?? "")
    .trim()
    .toLowerCase();
  if (raw === "fefo" || raw === "fifo" || raw === "manual") return raw;
  return null;
}

export function lotAllocationsFromShipment(
  shipment?: Record<string, unknown> | null
): ExpiryLotAllocation[] {
  return normalizeExpiryLotAllocations(shipment?.lotAllocations);
}

/**
 * Per-line override → request override → auto:
 * FEFO when the product has expiry lots, otherwise FIFO.
 * Manual wins when the line has lotAllocations (or policy === manual).
 */
export function resolveStockRotationPolicy(input: {
  shipment?: Record<string, unknown> | null;
  requestData?: Record<string, unknown> | null;
  expiryBatches?: Array<{ expiry?: string | null; quantity?: number | null }> | null;
}): StockRotationPolicy {
  const lineAllocs = lotAllocationsFromShipment(input.shipment);
  if (lineAllocs.length > 0) return "manual";
  const fromLine = explicitStockRotationPolicy(input.shipment?.stockRotationPolicy);
  if (fromLine) return fromLine;
  const fromRequest = explicitStockRotationPolicy(input.requestData?.stockRotationPolicy);
  if (fromRequest && fromRequest !== "manual") return fromRequest;
  const hasExpiryLot =
    Array.isArray(input.expiryBatches) &&
    input.expiryBatches.some(
      (b) =>
        String(b?.expiry ?? "").trim().length > 0 &&
        Math.max(0, Math.floor(Number(b?.quantity) || 0)) > 0
    );
  return hasExpiryLot ? "fefo" : "fifo";
}

/** @deprecated Prefer resolveStockRotationPolicy — request-level only, defaults FEFO. */
export function stockRotationPolicyFromRequest(
  data: Record<string, unknown> | null | undefined
): StockRotationPolicy {
  return resolveStockRotationPolicy({ requestData: data });
}

export type ClientInventoryDeductionTiming = "create" | "confirm" | "dispatch";

/** True when client sellable qty was already reserved (create-time or earlier deduct). */
export function hasClientInventoryDeducted(data: Record<string, unknown>): boolean {
  return Boolean(data.clientInventoryDeductedAt);
}

/** Stable id for per-line outbound inventory change logs (reserve → dispatch). */
export function outboundInventoryChangeLogId(
  shipmentRequestId: string,
  productId: string,
  lineIndex: number
): string {
  return `${shipmentRequestId}_${productId}_line${lineIndex}`;
}

function shipmentLineIsPrepOnly(shipment: Record<string, unknown>): boolean {
  const productId = String(shipment.productId ?? "").trim();
  const inboundId = String(shipment.sourceInventoryRequestId ?? "").trim();
  if (inboundId) return true;
  return productId.startsWith("prep:");
}

export type ShopifyInventorySyncHint = {
  productId: string;
  newQuantity: number;
  shop?: string;
  shopifyVariantId?: string;
  shopifyInventoryItemId?: string;
  source?: string;
  woocommerceConnectionId?: string;
  woocommerceProductId?: string;
  woocommerceVariationId?: string;
  tiktokConnectionId?: string;
  tiktokProductId?: string;
  tiktokSkuId?: string;
  tiktokShopId?: string;
  etsyConnectionId?: string;
  etsyListingId?: string;
  etsyShopId?: string;
  ebayConnectionId?: string;
  ebayOfferId?: string;
  ebayListingId?: string;
};

function removeUndefined(obj: unknown): unknown {
  if (obj === null || obj === undefined) return null;
  if (obj && typeof obj === "object" && ("seconds" in obj || "toDate" in obj)) return obj;
  if (obj instanceof Date) return obj;
  if (Array.isArray(obj)) {
    return obj.map(removeUndefined).filter((item) => item !== undefined);
  }
  if (typeof obj === "object") {
    const cleaned: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      if (value !== undefined) cleaned[key] = removeUndefined(value);
    }
    return cleaned;
  }
  return obj;
}

function timestampFromUnknown(value: unknown): Timestamp {
  if (value instanceof Timestamp) return value;
  if (value && typeof value === "object" && "seconds" in value) {
    return Timestamp.fromMillis(Number((value as { seconds: number }).seconds) * 1000);
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return Timestamp.fromDate(parsed);
  }
  return Timestamp.now();
}

/**
 * History / change-log time for outbound: use selected ship date (not click time).
 * Date-only values land at end of that local day so same-day inbound stays first.
 */
function outboundHistoryAt(
  data: Record<string, unknown>,
  shippingDate: Date | null | undefined,
  fallback: Timestamp
): Timestamp {
  let source: Timestamp | null = null;
  if (shippingDate && !Number.isNaN(shippingDate.getTime())) {
    source = Timestamp.fromDate(shippingDate);
  } else if (data.date != null) {
    source = timestampFromUnknown(data.date);
  }
  if (!source) return fallback;

  const d = source.toDate();
  const localMidnight =
    d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0;
  const utcMidnight =
    d.getUTCHours() === 0 &&
    d.getUTCMinutes() === 0 &&
    d.getUTCSeconds() === 0 &&
    d.getUTCMilliseconds() === 0;
  if (!localMidnight && !utcMidnight) return source;

  if (utcMidnight && !localMidnight) {
    return Timestamp.fromDate(
      new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999)
    );
  }
  return Timestamp.fromDate(
    new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999)
  );
}

function isCustomProductRequest(data: Record<string, unknown>): boolean {
  return (
    String(data.productType || "").toLowerCase() === "custom" &&
    String(data.shipmentType || "").toLowerCase() === "product"
  );
}

function effectivePackOfForShipment(
  data: Record<string, unknown>,
  shipment: Record<string, unknown>,
  index: number
): number {
  const isCustom = isCustomProductRequest(data);
  const customPricing = data.adminCustomProductPricing as
    | Record<number, { packOf?: number }>
    | undefined;
  if (isCustom && customPricing?.[index]?.packOf) {
    return Math.max(1, Math.floor(Number(customPricing[index].packOf) || 1));
  }
  return Math.max(1, Math.floor(Number(shipment.packOf) || 1));
}

export function shipmentUnits(
  data: Record<string, unknown>,
  shipment: Record<string, unknown>,
  index: number
): number {
  const qty = Math.max(0, Math.floor(Number(shipment.quantity) || 0));
  return qty * effectivePackOfForShipment(data, shipment, index);
}

function shipmentBoxes(
  shipment: Record<string, unknown>
): number {
  return Math.max(0, Math.floor(Number(shipment.quantity) || 0));
}

function outboundPackDetailsLine(boxes: number, packOf: number): string {
  return `qty ${boxes} pack of ${packOf}`;
}

function serviceLabelForRequest(data: Record<string, unknown>): string {
  if (data.shipmentType === "box") return "Box Forwarding";
  if (data.shipmentType === "pallet") {
    if (data.palletSubType === "forwarding") return "Pallet Forwarding";
    if (data.palletSubType === "existing_inventory") return "Pallet Existing Inventory";
    return "Pallet Forwarding";
  }
  return String(data.service || "FBA/WFS/TFS");
}

/** Units reserved by confirmed orders waiting for warehouse dispatch (not yet deducted from client inventory). */
export async function getCommittedOutboundUnits(
  clientUserId: string,
  productId: string,
  excludeRequestId?: string
): Promise<number> {
  const snap = await getDocs(
    query(
      collection(db, `users/${clientUserId}/shipmentRequests`),
      where("status", "==", "confirmed")
    )
  );

  let committed = 0;
  for (const reqDoc of snap.docs) {
    if (excludeRequestId && reqDoc.id === excludeRequestId) continue;
    const data = reqDoc.data() as Record<string, unknown>;
    // Create-time reservations already reduced inventory.quantity — do not double-count.
    if (hasClientInventoryDeducted(data)) continue;
    if (data.clientInventoryDeductionTiming !== "dispatch") continue;
    if (data.warehouseDispatchStatus === "dispatched") continue;

    const shipments = Array.isArray(data.shipments)
      ? (data.shipments as Array<Record<string, unknown>>)
      : [];
    shipments.forEach((shipment, index) => {
      if (String(shipment.productId ?? "") !== productId) return;
      committed += shipmentUnits(data, shipment, index);
    });
  }
  return committed;
}

export function defersClientInventoryDeduction(data: Record<string, unknown>): boolean {
  return data.clientInventoryDeductionTiming === "dispatch";
}

function applyLocationDeduction(
  currentInventory: Omit<InventoryItem, "id">,
  totalUnits: number,
  selectedSourceLocationId: string,
  stockRotationPolicy: StockRotationPolicy = "fefo",
  lotAllocations?: ExpiryLotAllocation[] | null
): {
  newQuantity: number;
  newStatus: string;
  locationQuantities: Record<string, number>;
  nextPrimaryLocationId: string;
  expiryBatches: InventoryItem["expiryBatches"];
  expiryDate: InventoryItem["expiryDate"] | null;
  consumedExpiryBatches: Array<{
    expiry: string;
    quantity: number;
    lot?: string | null;
    requestId?: string | null;
  }>;
} {
  const incoming = (currentInventory as InventoryItem & { locationQuantities?: Record<string, number> })
    .locationQuantities;
  const locationQuantities: Record<string, number> = {};
  if (incoming && typeof incoming === "object") {
    for (const [key, value] of Object.entries(incoming)) {
      const id = String(key || "").trim();
      const qtyValue = Number(value);
      if (!id || !Number.isFinite(qtyValue) || qtyValue <= 0) continue;
      locationQuantities[id] = qtyValue;
    }
  }
  const fallbackLocationId = String(currentInventory.locationId || "").trim();
  if (Object.keys(locationQuantities).length === 0 && fallbackLocationId) {
    locationQuantities[fallbackLocationId] = Number(currentInventory.quantity) || 0;
  }
  const hasTrackedLocations = Object.keys(locationQuantities).length > 0;

  const newQuantity = currentInventory.quantity - totalUnits;
  const newStatus = newQuantity > 0 ? "In Stock" : "Out of Stock";

  if (hasTrackedLocations && selectedSourceLocationId) {
    const currentSourceQty = Number(locationQuantities[selectedSourceLocationId] || 0);
    locationQuantities[selectedSourceLocationId] = Math.max(0, currentSourceQty - totalUnits);
    if (locationQuantities[selectedSourceLocationId] <= 0) {
      delete locationQuantities[selectedSourceLocationId];
    }
  }

  const nextPrimaryLocationId =
    (currentInventory.locationId && locationQuantities[currentInventory.locationId]
      ? String(currentInventory.locationId)
      : "") ||
    Object.keys(locationQuantities)[0] ||
    String(currentInventory.locationId || "").trim();

  const allocs = normalizeExpiryLotAllocations(lotAllocations);
  const consumeOpts = {
    onHandQuantity: currentInventory.quantity,
    legacyExpiryDate: currentInventory.expiryDate,
  };

  let batchResult: {
    batches: NonNullable<InventoryItem["expiryBatches"]>;
    consumed: Array<{
      expiry: string;
      quantity: number;
      lot?: string | null;
      requestId?: string | null;
    }>;
    expiryDate: string | null;
  };

  if (stockRotationPolicy === "manual" || allocs.length > 0) {
    if (allocs.length === 0) {
      throw new Error(
        `Choose lot quantities for ${currentInventory.productName || "this product"} (manual batch pick).`
      );
    }
    const allocSum = sumExpiryLotAllocations(allocs);
    if (allocSum !== totalUnits) {
      throw new Error(
        `Lot quantities for ${currentInventory.productName || "product"} must equal ${totalUnits} units (got ${allocSum}).`
      );
    }
    batchResult = consumeExpiryBatchesFromAllocations(
      currentInventory.expiryBatches,
      allocs,
      consumeOpts
    );
  } else {
    batchResult = consumeExpiryBatches(
      currentInventory.expiryBatches,
      totalUnits,
      stockRotationPolicy === "fifo" ? "fifo" : "fefo",
      consumeOpts
    );
  }

  // Heal lots left stale by older qty-only deducts (e.g. Shopify quick fulfill).
  const reconcilePolicy: StockRotationPolicy =
    stockRotationPolicy === "fifo" ? "fifo" : "fefo";
  const reconciled = reconcileExpiryBatchesToOnHand(
    batchResult.batches,
    newQuantity,
    batchResult.expiryDate ?? currentInventory.expiryDate,
    reconcilePolicy
  );

  return {
    newQuantity,
    newStatus,
    locationQuantities,
    nextPrimaryLocationId,
    expiryBatches: reconciled.batches,
    expiryDate: reconciled.expiryDate,
    consumedExpiryBatches: [...batchResult.consumed, ...reconciled.consumed],
  };
}

function applyLocationRestore(
  currentInventory: Omit<InventoryItem, "id">,
  totalUnits: number,
  selectedSourceLocationId: string,
  preferredBatches?: Array<{
    expiry?: string | null;
    quantity?: number;
    lot?: string | null;
    requestId?: string | null;
  }> | null
): {
  newQuantity: number;
  newStatus: string;
  locationQuantities: Record<string, number>;
  nextPrimaryLocationId: string;
  expiryBatches: InventoryItem["expiryBatches"];
  expiryDate: InventoryItem["expiryDate"] | null;
} {
  const incoming = (currentInventory as InventoryItem & { locationQuantities?: Record<string, number> })
    .locationQuantities;
  const locationQuantities: Record<string, number> = {};
  if (incoming && typeof incoming === "object") {
    for (const [key, value] of Object.entries(incoming)) {
      const id = String(key || "").trim();
      const qtyValue = Number(value);
      if (!id || !Number.isFinite(qtyValue) || qtyValue <= 0) continue;
      locationQuantities[id] = qtyValue;
    }
  }
  const fallbackLocationId = String(currentInventory.locationId || "").trim();
  if (Object.keys(locationQuantities).length === 0 && fallbackLocationId) {
    locationQuantities[fallbackLocationId] = Number(currentInventory.quantity) || 0;
  }

  const restoreLocationId =
    selectedSourceLocationId ||
    fallbackLocationId ||
    Object.keys(locationQuantities)[0] ||
    "";

  if (restoreLocationId) {
    locationQuantities[restoreLocationId] =
      Number(locationQuantities[restoreLocationId] || 0) + totalUnits;
  }

  const newQuantity = currentInventory.quantity + totalUnits;
  const newStatus = newQuantity > 0 ? "In Stock" : "Out of Stock";
  const restoredBatches = restoreExpiryBatches(
    currentInventory.expiryBatches,
    totalUnits,
    preferredBatches
  );
  const nextPrimaryLocationId =
    String(currentInventory.locationId || "").trim() ||
    restoreLocationId ||
    Object.keys(locationQuantities)[0] ||
    "";

  return {
    newQuantity,
    newStatus,
    locationQuantities,
    nextPrimaryLocationId,
    expiryBatches: restoredBatches,
    expiryDate: earliestExpiryFromBatches(restoredBatches),
  };
}

type DeductibleInventoryRow = {
  shipment: Record<string, unknown>;
  index: number;
  productId: string;
  inventoryRef: ReturnType<typeof doc>;
  inventorySnap: { data: () => Record<string, unknown> | undefined };
  totalUnits: number;
};

/**
 * Deduct sellable qty for outbound lines, aggregating multiple pack configs of the same product.
 * Writes one inventory update per productId and a per-line change log.
 */
function reserveDeductibleRowsGroupedByProduct(input: {
  transaction: {
    update: (ref: ReturnType<typeof doc>, data: Record<string, unknown>) => void;
    set: (ref: ReturnType<typeof doc>, data: Record<string, unknown>) => void;
  };
  clientUserId: string;
  requestId: string;
  requestData: Record<string, unknown>;
  rows: DeductibleInventoryRow[];
  reservedAt: Timestamp;
  awaitingShipDetail: string;
}): string[] {
  const reservedProductIds: string[] = [];
  const service = serviceLabelForRequest(input.requestData);
  const byProduct = new Map<string, DeductibleInventoryRow[]>();

  for (const row of input.rows) {
    const list = byProduct.get(row.productId) || [];
    list.push(row);
    byProduct.set(row.productId, list);
  }

  for (const productRows of byProduct.values()) {
    const first = productRows[0];
    const base = first.inventorySnap.data() as Omit<InventoryItem, "id">;
    const incomingLocations =
      (base as InventoryItem & { locationQuantities?: Record<string, number> }).locationQuantities ||
      {};
    let working: Omit<InventoryItem, "id"> = {
      ...base,
      locationQuantities: { ...incomingLocations },
      expiryBatches: Array.isArray(base.expiryBatches)
        ? base.expiryBatches.map((b) => ({ ...b }))
        : base.expiryBatches,
    };

    const totalNeeded = productRows.reduce((sum, row) => sum + row.totalUnits, 0);
    if (working.quantity < totalNeeded) {
      throw new Error(
        `Not enough stock for ${working.productName}. Available: ${working.quantity}, Requested: ${totalNeeded}.`
      );
    }

    for (const row of productRows) {
      const selectedSourceLocationId = String(
        (row.shipment as Record<string, unknown>).sourceLocationId || ""
      ).trim();
      const qtyBefore = working.quantity;
      const rotationPolicy = resolveStockRotationPolicy({
        shipment: row.shipment,
        requestData: input.requestData,
        expiryBatches: working.expiryBatches,
      });
      const applied = applyLocationDeduction(
        working,
        row.totalUnits,
        selectedSourceLocationId,
        rotationPolicy,
        lotAllocationsFromShipment(row.shipment)
      );
      const packOf = effectivePackOfForShipment(input.requestData, row.shipment, row.index);
      const boxesShipped = shipmentBoxes(row.shipment);
      const changeLogRef = doc(
        db,
        "users",
        input.clientUserId,
        "inventoryChangeLogs",
        outboundInventoryChangeLogId(input.requestId, row.productId, row.index)
      );
      const consumedDetail =
        applied.consumedExpiryBatches.length > 0
          ? `Batches: ${applied.consumedExpiryBatches
              .map((b) => `${b.quantity}× exp ${b.expiry}`)
              .join(", ")}`
          : "";
      input.transaction.set(changeLogRef, {
        inventoryId: row.productId,
        productName: working.productName,
        sku: working.sku ?? null,
        eventType: "outbound_awaiting_ship",
        qtyBefore,
        qtyAfter: applied.newQuantity,
        qtyChange: -row.totalUnits,
        shipmentRequestId: input.requestId,
        shippedId: null,
        service,
        shipTo: null,
        packOf,
        boxesShipped,
        stockRotationPolicy: rotationPolicy,
        lotAllocations:
          rotationPolicy === "manual" ? lotAllocationsFromShipment(row.shipment) : null,
        consumedExpiryBatches: applied.consumedExpiryBatches,
        details: [
          outboundPackDetailsLine(boxesShipped, packOf),
          input.awaitingShipDetail,
          rotationPolicy === "manual"
            ? "Rotation: MANUAL (chosen lots)"
            : `Rotation: ${rotationPolicy.toUpperCase()}`,
          consumedDetail,
          service ? `Service: ${service}` : "",
          applied.newStatus === "Out of Stock" ? "Now out of stock" : "",
        ]
          .filter(Boolean)
          .join(" · "),
        at: input.reservedAt,
      });

      row.shipment.consumedExpiryBatches = applied.consumedExpiryBatches;
      if (!explicitStockRotationPolicy(row.shipment.stockRotationPolicy)) {
        row.shipment.stockRotationPolicyApplied = rotationPolicy;
      }

      working = {
        ...working,
        quantity: applied.newQuantity,
        status: applied.newStatus as InventoryItem["status"],
        locationId: applied.nextPrimaryLocationId,
        locationQuantities: applied.locationQuantities,
        expiryBatches: applied.expiryBatches,
        expiryDate: applied.expiryDate ?? undefined,
      };
    }

    input.transaction.update(first.inventoryRef, {
      quantity: working.quantity,
      status: working.status,
      locationId: working.locationId,
      locationQuantities: (working as InventoryItem & { locationQuantities?: Record<string, number> })
        .locationQuantities,
      expiryBatches: working.expiryBatches ?? [],
      expiryDate: working.expiryDate ?? null,
    });
    reservedProductIds.push(first.productId);
  }

  return reservedProductIds;
}

/**
 * Create a pending outbound request and reserve client sellable inventory immediately.
 * Warehouse cartons/bins are untouched. Prep-only lines skip inventory deduction.
 */
export async function createOutboundRequestWithClientReserve(input: {
  clientUserId: string;
  requestData: Record<string, unknown>;
}): Promise<{ requestId: string; reservedProductIds: string[] }> {
  const requestRef = doc(collection(db, `users/${input.clientUserId}/shipmentRequests`));
  let reservedProductIds: string[] = [];
  const reservedAt = Timestamp.now();
  const { fetchOrganizationIdForUserClient } = await import("@/lib/organization-tenancy");
  const organizationId =
    String(input.requestData.organizationId || "").trim() ||
    (await fetchOrganizationIdForUserClient(input.clientUserId));

  const shipmentsForHydrate = Array.isArray(input.requestData.shipments)
    ? (input.requestData.shipments as Array<Record<string, unknown>>)
    : [];
  const hydrateIds = shipmentsForHydrate
    .filter((shipment) => !shipmentLineIsPrepOnly(shipment))
    .map((shipment) => String(shipment.productId ?? "").trim())
    .filter(Boolean);
  if (hydrateIds.length > 0) {
    try {
      const { hydrateMissingExpiryBatchesForProducts } = await import("@/lib/client-fefo-hydrate");
      await hydrateMissingExpiryBatchesForProducts(input.clientUserId, hydrateIds);
    } catch (err) {
      console.warn("[createOutboundRequestWithClientReserve] FEFO hydrate skipped", err);
    }
  }

  await runTransaction(db, async (transaction) => {
    const shipments = Array.isArray(input.requestData.shipments)
      ? (input.requestData.shipments as Array<Record<string, unknown>>)
      : [];

    const deductible = shipments
      .map((shipment, index) => ({ shipment, index }))
      .filter(({ shipment }) => !shipmentLineIsPrepOnly(shipment));

    const inventoryReads = await Promise.all(
      deductible.map(async ({ shipment, index }) => {
        const productId = String(shipment.productId ?? "").trim();
        if (!productId) throw new Error("Missing product on shipment line.");
        const inventoryRef = doc(db, `users/${input.clientUserId}/inventory`, productId);
        const inventorySnap = await transaction.get(inventoryRef);
        if (!inventorySnap.exists()) {
          throw new Error(`Product ${productId} not found in inventory.`);
        }
        return {
          shipment,
          index,
          productId,
          inventoryRef,
          inventorySnap,
          totalUnits: shipmentUnits(input.requestData, shipment, index),
        };
      })
    );

    reservedProductIds = reserveDeductibleRowsGroupedByProduct({
      transaction,
      clientUserId: input.clientUserId,
      requestId: requestRef.id,
      requestData: input.requestData,
      rows: inventoryReads,
      reservedAt,
      awaitingShipDetail: "Outbound Scheduled",
    });

    const requestPayload: Record<string, unknown> = {
      ...input.requestData,
      organizationId,
      status: input.requestData.status ?? "pending",
    };

    if (reservedProductIds.length > 0) {
      requestPayload.clientInventoryDeductionTiming = "create";
      requestPayload.clientInventoryDeductedAt = reservedAt;
    }

    transaction.set(requestRef, removeUndefined(requestPayload) as Record<string, unknown>);
  });

  return { requestId: requestRef.id, reservedProductIds };
}

/** Open outbound statuses eligible for reserve backfill (not finished). */
export const OPEN_OUTBOUND_STATUSES_FOR_RESERVE_BACKFILL = new Set([
  "pending",
  "awaiting_label_upload",
  "awaiting_label",
  "confirmed",
]);

export function isOpenOutboundEligibleForReserveBackfill(
  data: Record<string, unknown>
): boolean {
  const status = String(data.status || "").toLowerCase();
  if (!OPEN_OUTBOUND_STATUSES_FOR_RESERVE_BACKFILL.has(status)) return false;
  if (data.warehouseDispatchStatus === "dispatched") return false;
  return true;
}

export type ReserveBackfillItemResult = {
  requestId: string;
  outcome:
    | "reserved"
    | "skipped_already_reserved"
    | "skipped_not_open"
    | "skipped_no_deductible_lines"
    | "failed";
  error?: string;
  reservedProductIds?: string[];
};

/**
 * Reserve client sellable qty for one existing open outbound that predates create-time reserve.
 * Only pending / awaiting_label_upload / confirmed (and not dispatched). Idempotent.
 */
export async function reserveClientInventoryForExistingOpenOutbound(input: {
  clientUserId: string;
  shipmentRequestId: string;
}): Promise<ReserveBackfillItemResult & { shopifyHints: ShopifyInventorySyncHint[] }> {
  const requestRef = doc(
    db,
    `users/${input.clientUserId}/shipmentRequests`,
    input.shipmentRequestId
  );
  const shopifyHints: ShopifyInventorySyncHint[] = [];
  let outcome: ReserveBackfillItemResult["outcome"] = "failed";
  let reservedProductIds: string[] = [];
  let error: string | undefined;

  try {
    await runTransaction(db, async (transaction) => {
      const requestSnap = await transaction.get(requestRef);
      if (!requestSnap.exists()) throw new Error("Order not found.");

      const data = requestSnap.data() as Record<string, unknown>;
      if (hasClientInventoryDeducted(data)) {
        outcome = "skipped_already_reserved";
        return;
      }
      if (!isOpenOutboundEligibleForReserveBackfill(data)) {
        outcome = "skipped_not_open";
        return;
      }
      if (
        data.crossdockFulfillment === true ||
        String(data.crossdockLinkedUnitId ?? "").trim()
      ) {
        outcome = "skipped_no_deductible_lines";
        return;
      }

      const shipments = Array.isArray(data.shipments)
        ? (data.shipments as Array<Record<string, unknown>>)
        : [];
      const deductible = shipments
        .map((shipment, index) => ({ shipment, index }))
        .filter(({ shipment }) => !shipmentLineIsPrepOnly(shipment));

      if (deductible.length === 0) {
        outcome = "skipped_no_deductible_lines";
        return;
      }

      const inventoryReads = await Promise.all(
        deductible.map(async ({ shipment, index }) => {
          const productId = String(shipment.productId ?? "").trim();
          if (!productId) throw new Error("Missing product on shipment line.");
          const inventoryRef = doc(db, `users/${input.clientUserId}/inventory`, productId);
          const inventorySnap = await transaction.get(inventoryRef);
          if (!inventorySnap.exists()) {
            throw new Error(`Product ${productId} not found in inventory.`);
          }
          return {
            shipment,
            index,
            productId,
            inventoryRef,
            inventorySnap,
            totalUnits: shipmentUnits(data, shipment, index),
          };
        })
      );

      const reservedAt = Timestamp.now();

      reservedProductIds = reserveDeductibleRowsGroupedByProduct({
        transaction,
        clientUserId: input.clientUserId,
        requestId: input.shipmentRequestId,
        requestData: data,
        rows: inventoryReads,
        reservedAt,
        awaitingShipDetail: "Outbound Scheduled (legacy open-request reserve)",
      });

      const hintsByProduct = new Map<string, ShopifyInventorySyncHint>();
      for (const row of inventoryReads) {
        if (hintsByProduct.has(row.productId)) continue;
        const currentInventory = row.inventorySnap.data() as Omit<InventoryItem, "id"> & {
          shop?: string;
          shopifyVariantId?: string;
          shopifyInventoryItemId?: string;
          source?: string;
          woocommerceConnectionId?: string;
          woocommerceProductId?: string;
          woocommerceVariationId?: string;
          tiktokConnectionId?: string;
          tiktokProductId?: string;
          tiktokSkuId?: string;
          tiktokShopId?: string;
          etsyConnectionId?: string;
          etsyListingId?: string;
          etsyShopId?: string;
          ebayConnectionId?: string;
          ebayOfferId?: string;
          ebayListingId?: string;
        };
        const totalForProduct = inventoryReads
          .filter((r) => r.productId === row.productId)
          .reduce((sum, r) => sum + r.totalUnits, 0);
        const newQuantity = Math.max(0, Number(currentInventory.quantity) - totalForProduct);

        if (
          currentInventory.source === "shopify" &&
          currentInventory.shop &&
          currentInventory.shopifyVariantId
        ) {
          hintsByProduct.set(row.productId, {
            productId: row.productId,
            newQuantity,
            source: currentInventory.source,
            shop: currentInventory.shop,
            shopifyVariantId: currentInventory.shopifyVariantId,
            shopifyInventoryItemId: currentInventory.shopifyInventoryItemId,
          });
        } else if (
          currentInventory.source === "woocommerce" &&
          currentInventory.woocommerceConnectionId &&
          currentInventory.woocommerceProductId
        ) {
          hintsByProduct.set(row.productId, {
            productId: row.productId,
            newQuantity,
            source: currentInventory.source,
            woocommerceConnectionId: currentInventory.woocommerceConnectionId,
            woocommerceProductId: currentInventory.woocommerceProductId,
            woocommerceVariationId: currentInventory.woocommerceVariationId,
          });
        } else if (
          currentInventory.source === "tiktok" &&
          currentInventory.tiktokProductId &&
          currentInventory.tiktokSkuId &&
          (currentInventory.tiktokConnectionId || currentInventory.tiktokShopId)
        ) {
          hintsByProduct.set(row.productId, {
            productId: row.productId,
            newQuantity,
            source: currentInventory.source,
            tiktokConnectionId: currentInventory.tiktokConnectionId,
            tiktokProductId: currentInventory.tiktokProductId,
            tiktokSkuId: currentInventory.tiktokSkuId,
            tiktokShopId: currentInventory.tiktokShopId,
          });
        } else if (
          currentInventory.source === "etsy" &&
          currentInventory.etsyListingId &&
          (currentInventory.etsyConnectionId || currentInventory.etsyShopId)
        ) {
          hintsByProduct.set(row.productId, {
            productId: row.productId,
            newQuantity,
            source: currentInventory.source,
            etsyConnectionId: currentInventory.etsyConnectionId,
            etsyListingId: currentInventory.etsyListingId,
            etsyShopId: currentInventory.etsyShopId,
          });
        } else if (
          currentInventory.source === "ebay" &&
          currentInventory.ebayConnectionId &&
          (currentInventory.ebayOfferId || currentInventory.ebayListingId)
        ) {
          hintsByProduct.set(row.productId, {
            productId: row.productId,
            newQuantity,
            source: currentInventory.source,
            ebayConnectionId: currentInventory.ebayConnectionId,
            ebayOfferId: currentInventory.ebayOfferId,
            ebayListingId: currentInventory.ebayListingId,
          });
        }
      }
      shopifyHints.push(...hintsByProduct.values());

      transaction.update(requestRef, {
        clientInventoryDeductionTiming: "create",
        clientInventoryDeductedAt: reservedAt,
        clientInventoryReserveBackfilledAt: reservedAt,
      });
      outcome = "reserved";
    });
  } catch (e) {
    outcome = "failed";
    error = e instanceof Error ? e.message : "Reserve backfill failed.";
  }

  return {
    requestId: input.shipmentRequestId,
    outcome,
    error,
    reservedProductIds: reservedProductIds.length ? reservedProductIds : undefined,
    shopifyHints,
  };
}

/**
 * Backfill create-time reserve for all open outbounds for one client.
 * Only pending / awaiting_label_upload / confirmed and not yet dispatched.
 */
export async function backfillClientInventoryReserveForOpenOutbounds(input: {
  clientUserId: string;
}): Promise<{
  reserved: number;
  skipped: number;
  failed: number;
  results: ReserveBackfillItemResult[];
  shopifyHints: ShopifyInventorySyncHint[];
}> {
  const snap = await getDocs(collection(db, `users/${input.clientUserId}/shipmentRequests`));
  const results: ReserveBackfillItemResult[] = [];
  const shopifyHints: ShopifyInventorySyncHint[] = [];
  let reserved = 0;
  let skipped = 0;
  let failed = 0;

  for (const reqDoc of snap.docs) {
    const data = reqDoc.data() as Record<string, unknown>;
    if (hasClientInventoryDeducted(data)) {
      results.push({ requestId: reqDoc.id, outcome: "skipped_already_reserved" });
      skipped += 1;
      continue;
    }
    if (!isOpenOutboundEligibleForReserveBackfill(data)) {
      results.push({ requestId: reqDoc.id, outcome: "skipped_not_open" });
      skipped += 1;
      continue;
    }

    const item = await reserveClientInventoryForExistingOpenOutbound({
      clientUserId: input.clientUserId,
      shipmentRequestId: reqDoc.id,
    });
    results.push({
      requestId: item.requestId,
      outcome: item.outcome,
      error: item.error,
      reservedProductIds: item.reservedProductIds,
    });
    shopifyHints.push(...item.shopifyHints);
    if (item.outcome === "reserved") reserved += 1;
    else if (item.outcome === "failed") failed += 1;
    else skipped += 1;
  }

  return { reserved, skipped, failed, results, shopifyHints };
}

/**
 * Restore client sellable inventory when an outbound request is cancelled or rejected
 * before warehouse dispatch. Idempotent when inventory was never reserved.
 */
export async function restoreClientInventoryForOutboundRequest(input: {
  clientUserId: string;
  shipmentRequestId: string;
  reason?: string;
}): Promise<ShopifyInventorySyncHint[]> {
  const requestRef = doc(db, `users/${input.clientUserId}/shipmentRequests`, input.shipmentRequestId);
  const shopifyHints: ShopifyInventorySyncHint[] = [];

  await runTransaction(db, async (transaction) => {
    const requestSnap = await transaction.get(requestRef);
    if (!requestSnap.exists()) throw new Error("Order not found.");

    const data = requestSnap.data() as Record<string, unknown>;
    if (!hasClientInventoryDeducted(data)) return;
    if (data.warehouseDispatchStatus === "dispatched") {
      throw new Error("Cannot restore inventory after dispatch.");
    }
    if (data.crossdockFulfillment === true || String(data.crossdockLinkedUnitId ?? "").trim()) {
      return;
    }

    const shipments = Array.isArray(data.shipments)
      ? (data.shipments as Array<Record<string, unknown>>)
      : [];
    const deductible = shipments
      .map((shipment, index) => ({ shipment, index }))
      .filter(({ shipment }) => !shipmentLineIsPrepOnly(shipment));

    const inventoryReads = await Promise.all(
      deductible.map(async ({ shipment, index }) => {
        const productId = String(shipment.productId ?? "").trim();
        if (!productId) return null;
        const inventoryRef = doc(db, `users/${input.clientUserId}/inventory`, productId);
        const inventorySnap = await transaction.get(inventoryRef);
        if (!inventorySnap.exists()) return null;
        return {
          shipment,
          index,
          productId,
          inventoryRef,
          inventorySnap,
          totalUnits: shipmentUnits(data, shipment, index),
        };
      })
    );

    const restoredAt = Timestamp.now();
    const service = serviceLabelForRequest(data);
    const validRows = inventoryReads.filter(
      (row): row is NonNullable<(typeof inventoryReads)[number]> => Boolean(row)
    );
    const byProduct = new Map<string, typeof validRows>();
    for (const row of validRows) {
      const list = byProduct.get(row.productId) || [];
      list.push(row);
      byProduct.set(row.productId, list);
    }

    for (const productRows of byProduct.values()) {
      const first = productRows[0];
      const base = first.inventorySnap.data() as Omit<InventoryItem, "id">;
      const incomingLocations =
        (base as InventoryItem & { locationQuantities?: Record<string, number> }).locationQuantities ||
        {};
      let working: Omit<InventoryItem, "id"> = {
        ...base,
        locationQuantities: { ...incomingLocations },
        expiryBatches: Array.isArray(base.expiryBatches)
          ? base.expiryBatches.map((b) => ({ ...b }))
          : base.expiryBatches,
      };

      for (const row of productRows) {
        const selectedSourceLocationId = String(
          (row.shipment as Record<string, unknown>).sourceLocationId || ""
        ).trim();
        const preferredBatches = Array.isArray(row.shipment.consumedExpiryBatches)
          ? (row.shipment.consumedExpiryBatches as Array<{
              expiry?: string | null;
              quantity?: number;
              lot?: string | null;
              requestId?: string | null;
            }>)
          : null;
        const qtyBefore = working.quantity;
        const applied = applyLocationRestore(
          working,
          row.totalUnits,
          selectedSourceLocationId,
          preferredBatches
        );
        const changeLogRef = doc(
          db,
          "users",
          input.clientUserId,
          "inventoryChangeLogs",
          `${input.shipmentRequestId}_${row.productId}_line${row.index}_restored`
        );
        transaction.set(changeLogRef, {
          inventoryId: row.productId,
          productName: working.productName,
          sku: working.sku ?? null,
          eventType: "outbound_restored",
          qtyBefore,
          qtyAfter: applied.newQuantity,
          qtyChange: row.totalUnits,
          shipmentRequestId: input.shipmentRequestId,
          shippedId: null,
          service,
          shipTo: null,
          details: [
            "Outbound cancelled — stock restored",
            input.reason ? `Reason: ${input.reason}` : "",
            service ? `Service: ${service}` : "",
          ]
            .filter(Boolean)
            .join(" · "),
          at: restoredAt,
        });
        working = {
          ...working,
          quantity: applied.newQuantity,
          status: applied.newStatus as InventoryItem["status"],
          locationId: applied.nextPrimaryLocationId,
          locationQuantities: applied.locationQuantities,
          expiryBatches: applied.expiryBatches,
          expiryDate: applied.expiryDate ?? undefined,
        };
      }

      transaction.update(first.inventoryRef, {
        quantity: working.quantity,
        status: working.status,
        locationId: working.locationId,
        locationQuantities: (working as InventoryItem & { locationQuantities?: Record<string, number> })
          .locationQuantities,
        expiryBatches: working.expiryBatches ?? [],
        expiryDate: working.expiryDate ?? null,
      });

      const currentInventory = base;
      if (currentInventory.source === "shopify" && currentInventory.shop && currentInventory.shopifyVariantId) {
        shopifyHints.push({
          productId: first.productId,
          newQuantity: working.quantity,
          source: currentInventory.source,
          shop: currentInventory.shop,
          shopifyVariantId: currentInventory.shopifyVariantId,
          shopifyInventoryItemId: currentInventory.shopifyInventoryItemId,
        });
      }
      if (
        currentInventory.source === "woocommerce" &&
        currentInventory.woocommerceConnectionId &&
        currentInventory.woocommerceProductId
      ) {
        shopifyHints.push({
          productId: first.productId,
          newQuantity: working.quantity,
          source: currentInventory.source,
          woocommerceConnectionId: currentInventory.woocommerceConnectionId,
          woocommerceProductId: currentInventory.woocommerceProductId,
          woocommerceVariationId: currentInventory.woocommerceVariationId,
        });
      }
      if (
        currentInventory.source === "tiktok" &&
        currentInventory.tiktokProductId &&
        currentInventory.tiktokSkuId &&
        (currentInventory.tiktokConnectionId || currentInventory.tiktokShopId)
      ) {
        shopifyHints.push({
          productId: first.productId,
          newQuantity: working.quantity,
          source: currentInventory.source,
          tiktokConnectionId: currentInventory.tiktokConnectionId,
          tiktokProductId: currentInventory.tiktokProductId,
          tiktokSkuId: currentInventory.tiktokSkuId,
          tiktokShopId: currentInventory.tiktokShopId,
        });
      }
      if (
        currentInventory.source === "etsy" &&
        currentInventory.etsyListingId &&
        (currentInventory.etsyConnectionId || currentInventory.etsyShopId)
      ) {
        shopifyHints.push({
          productId: first.productId,
          newQuantity: working.quantity,
          source: currentInventory.source,
          etsyConnectionId: currentInventory.etsyConnectionId,
          etsyListingId: currentInventory.etsyListingId,
          etsyShopId: currentInventory.etsyShopId,
        });
      }
      if (
        currentInventory.source === "ebay" &&
        currentInventory.ebayConnectionId &&
        (currentInventory.ebayOfferId || currentInventory.ebayListingId)
      ) {
        shopifyHints.push({
          productId: first.productId,
          newQuantity: working.quantity,
          source: currentInventory.source,
          ebayConnectionId: currentInventory.ebayConnectionId,
          ebayOfferId: currentInventory.ebayOfferId,
          ebayListingId: currentInventory.ebayListingId,
        });
      }
    }

    transaction.update(requestRef, {
      clientInventoryDeductedAt: deleteField(),
      clientInventoryRestoredAt: restoredAt,
    });
  });

  return shopifyHints;
}

function collectIntegrationSyncHints(
  productId: string,
  working: Omit<InventoryItem, "id">,
  shopifyHints: ShopifyInventorySyncHint[]
): void {
  const currentInventory = working;
  if (currentInventory.source === "shopify" && currentInventory.shop && currentInventory.shopifyVariantId) {
    shopifyHints.push({
      productId,
      newQuantity: working.quantity,
      source: currentInventory.source,
      shop: currentInventory.shop,
      shopifyVariantId: currentInventory.shopifyVariantId,
      shopifyInventoryItemId: currentInventory.shopifyInventoryItemId,
    });
  }
  if (
    currentInventory.source === "woocommerce" &&
    currentInventory.woocommerceConnectionId &&
    currentInventory.woocommerceProductId
  ) {
    shopifyHints.push({
      productId,
      newQuantity: working.quantity,
      source: currentInventory.source,
      woocommerceConnectionId: currentInventory.woocommerceConnectionId,
      woocommerceProductId: currentInventory.woocommerceProductId,
      woocommerceVariationId: currentInventory.woocommerceVariationId,
    });
  }
  if (
    currentInventory.source === "tiktok" &&
    currentInventory.tiktokProductId &&
    currentInventory.tiktokSkuId &&
    (currentInventory.tiktokConnectionId || currentInventory.tiktokShopId)
  ) {
    shopifyHints.push({
      productId,
      newQuantity: working.quantity,
      source: currentInventory.source,
      tiktokConnectionId: currentInventory.tiktokConnectionId,
      tiktokProductId: currentInventory.tiktokProductId,
      tiktokSkuId: currentInventory.tiktokSkuId,
      tiktokShopId: currentInventory.tiktokShopId,
    });
  }
  if (
    currentInventory.source === "etsy" &&
    currentInventory.etsyListingId &&
    (currentInventory.etsyConnectionId || currentInventory.etsyShopId)
  ) {
    shopifyHints.push({
      productId,
      newQuantity: working.quantity,
      source: currentInventory.source,
      etsyConnectionId: currentInventory.etsyConnectionId,
      etsyListingId: currentInventory.etsyListingId,
      etsyShopId: currentInventory.etsyShopId,
    });
  }
  if (
    currentInventory.source === "ebay" &&
    currentInventory.ebayConnectionId &&
    (currentInventory.ebayOfferId || currentInventory.ebayListingId)
  ) {
    shopifyHints.push({
      productId,
      newQuantity: working.quantity,
      source: currentInventory.source,
      ebayConnectionId: currentInventory.ebayConnectionId,
      ebayOfferId: currentInventory.ebayOfferId,
      ebayListingId: currentInventory.ebayListingId,
    });
  }
}

function outboundLayoutChangeDetail(input: {
  boxesBefore: number;
  packOfBefore: number;
  boxesAfter: number;
  packOfAfter: number;
}): string | null {
  const before = formatOutboundPackLine(input.boxesBefore, input.packOfBefore);
  const after = formatOutboundPackLine(input.boxesAfter, input.packOfAfter);
  if (before === after) return null;
  return `was ${before} · now ${after}`;
}

/**
 * Audit trail when warehouse repacks a line without changing total units (inventory qty unchanged).
 */
export async function recordOutboundLineLayoutEdit(input: {
  clientUserId: string;
  shipmentRequestId: string;
  lineIndex: number;
  productId: string;
  boxesBefore: number;
  packOfBefore: number;
  boxesAfter: number;
  packOfAfter: number;
  reason: string;
}): Promise<void> {
  const layoutDetail = outboundLayoutChangeDetail(input);
  if (!layoutDetail) return;

  const requestRef = doc(db, `users/${input.clientUserId}/shipmentRequests`, input.shipmentRequestId);
  const inventoryRef = doc(db, `users/${input.clientUserId}/inventory`, input.productId);
  const editAt = Timestamp.now();
  const editKey = editAt.toMillis();

  await runTransaction(db, async (transaction) => {
    const [requestSnap, inventorySnap] = await Promise.all([
      transaction.get(requestRef),
      transaction.get(inventoryRef),
    ]);
    if (!requestSnap.exists() || !inventorySnap.exists()) return;

    const data = requestSnap.data() as Record<string, unknown>;
    const base = inventorySnap.data() as Omit<InventoryItem, "id">;
    const service = serviceLabelForRequest(data);
    const qty = Math.max(0, Number(base.quantity) || 0);
    const unitsAfter = input.boxesAfter * Math.max(1, input.packOfAfter);

    const changeLogRef = doc(
      db,
      "users",
      input.clientUserId,
      "inventoryChangeLogs",
      `${input.shipmentRequestId}_${input.productId}_line${input.lineIndex}_layout_${editKey}`
    );

    transaction.set(changeLogRef, {
      inventoryId: input.productId,
      productName: base.productName,
      sku: base.sku ?? null,
      eventType: "outbound_line_pack_updated",
      qtyBefore: qty,
      qtyAfter: qty,
      qtyChange: 0,
      shipmentRequestId: input.shipmentRequestId,
      shippedId: null,
      service,
      shipTo: null,
      packOf: Math.max(1, input.packOfAfter),
      boxesShipped: input.boxesAfter > 0 ? input.boxesAfter : null,
      details: [
        "Pack details change — total units unchanged",
        layoutDetail,
        `${unitsAfter} units`,
        input.reason ? `Reason: ${input.reason}` : "",
        service ? `Service: ${service}` : "",
      ]
        .filter(Boolean)
        .join(" · "),
      at: editAt,
    });
  });
}

/**
 * Replace a line’s reserved expiry lots (same or new total units).
 * Restores prior consumedExpiryBatches, then consumes the new lotAllocations.
 */
export async function reapplyOutboundLineLotAllocations(input: {
  clientUserId: string;
  shipmentRequestId: string;
  lineIndex: number;
  productId: string;
  lotAllocations: ExpiryLotAllocation[];
  boxesAfter: number;
  packOf: number;
  reason: string;
}): Promise<void> {
  const allocs = normalizeExpiryLotAllocations(input.lotAllocations);
  const newUnits = sumExpiryLotAllocations(allocs);
  if (allocs.length === 0 || newUnits <= 0) {
    throw new Error("Choose lot quantities that total the line units.");
  }

  const requestRef = doc(db, `users/${input.clientUserId}/shipmentRequests`, input.shipmentRequestId);
  const inventoryRef = doc(db, `users/${input.clientUserId}/inventory`, input.productId);
  const editAt = Timestamp.now();

  await runTransaction(db, async (transaction) => {
    const [requestSnap, inventorySnap] = await Promise.all([
      transaction.get(requestRef),
      transaction.get(inventoryRef),
    ]);
    if (!requestSnap.exists()) throw new Error("Order not found.");
    if (!inventorySnap.exists()) throw new Error("Product not found in inventory.");

    const data = requestSnap.data() as Record<string, unknown>;
    if (!hasClientInventoryDeducted(data)) {
      // Not reserved yet — just persist allocations on the line.
      const shipments = Array.isArray(data.shipments)
        ? ([...data.shipments] as Array<Record<string, unknown>>)
        : [];
      const shipment = shipments[input.lineIndex];
      if (!shipment) throw new Error("Shipment line not found.");
      shipments[input.lineIndex] = {
        ...shipment,
        stockRotationPolicy: "manual",
        lotAllocations: allocs,
        quantity: input.boxesAfter,
        packOf: input.packOf,
      };
      transaction.update(requestRef, { shipments, updatedAt: editAt });
      return;
    }
    if (data.warehouseDispatchStatus === "dispatched") {
      throw new Error("Cannot change lots after dispatch.");
    }

    const base = inventorySnap.data() as Omit<InventoryItem, "id">;
    const shipments = Array.isArray(data.shipments)
      ? ([...data.shipments] as Array<Record<string, unknown>>)
      : [];
    const shipment = shipments[input.lineIndex];
    if (!shipment) throw new Error("Shipment line not found.");

    const oldUnits = shipmentUnits(data, shipment, input.lineIndex);
    const preferredBatches = Array.isArray(shipment.consumedExpiryBatches)
      ? (shipment.consumedExpiryBatches as Array<{
          expiry?: string | null;
          quantity?: number;
          lot?: string | null;
          requestId?: string | null;
        }>)
      : null;
    const selectedSourceLocationId = String(shipment.sourceLocationId ?? "").trim();

    let working = base;
    if (oldUnits > 0) {
      const restored = applyLocationRestore(
        working,
        oldUnits,
        selectedSourceLocationId,
        preferredBatches
      );
      working = {
        ...working,
        quantity: restored.newQuantity,
        status: restored.newStatus as InventoryItem["status"],
        locationId: restored.nextPrimaryLocationId,
        locationQuantities: restored.locationQuantities,
        expiryBatches: restored.expiryBatches,
        expiryDate: restored.expiryDate ?? undefined,
      };
    }

    const deducted = applyLocationDeduction(
      working,
      newUnits,
      selectedSourceLocationId,
      "manual",
      allocs
    );

    shipments[input.lineIndex] = {
      ...shipment,
      quantity: input.boxesAfter,
      packOf: input.packOf,
      stockRotationPolicy: "manual",
      lotAllocations: allocs,
      consumedExpiryBatches: deducted.consumedExpiryBatches,
    };

    const changeLogRef = doc(
      db,
      "users",
      input.clientUserId,
      "inventoryChangeLogs",
      `${input.shipmentRequestId}_${input.productId}_line${input.lineIndex}_lots_${editAt.toMillis()}`
    );
    const lotDetail = deducted.consumedExpiryBatches
      .map((b) => `${b.quantity} from ${b.expiry}`)
      .join(", ");

    transaction.set(changeLogRef, {
      inventoryId: input.productId,
      productName: base.productName,
      sku: base.sku ?? null,
      eventType: "outbound_line_reserved",
      qtyBefore: base.quantity,
      qtyAfter: deducted.newQuantity,
      qtyChange: deducted.newQuantity - base.quantity,
      shipmentRequestId: input.shipmentRequestId,
      packOf: input.packOf,
      boxesShipped: input.boxesAfter,
      stockRotationPolicy: "manual",
      lotAllocations: allocs,
      consumedExpiryBatches: deducted.consumedExpiryBatches,
      details: [
        "Outbound line lots corrected",
        outboundPackDetailsLine(input.boxesAfter, input.packOf),
        lotDetail,
        input.reason ? `Reason: ${input.reason}` : "",
      ]
        .filter(Boolean)
        .join(" · "),
      at: editAt,
    });

    transaction.update(inventoryRef, {
      quantity: deducted.newQuantity,
      status: deducted.newStatus,
      locationId: deducted.nextPrimaryLocationId,
      locationQuantities: deducted.locationQuantities,
      expiryBatches: deducted.expiryBatches ?? [],
      expiryDate: deducted.expiryDate ?? null,
    });
    transaction.update(requestRef, {
      shipments,
      updatedAt: editAt,
    });
  });
}

/**
 * Partial client inventory reserve/restore when warehouse edits one outbound line before dispatch.
 * Positive unitDelta = reserve more; negative = restore to sellable.
 */
export async function adjustClientInventoryForOutboundLineEdit(input: {
  clientUserId: string;
  shipmentRequestId: string;
  lineIndex: number;
  productId: string;
  unitDelta: number;
  packOf: number;
  boxesAfter: number;
  boxesBefore?: number;
  packOfBefore?: number;
  reason: string;
}): Promise<ShopifyInventorySyncHint[]> {
  const unitDelta = Math.floor(input.unitDelta);
  if (unitDelta === 0) return [];

  const requestRef = doc(db, `users/${input.clientUserId}/shipmentRequests`, input.shipmentRequestId);
  const shopifyHints: ShopifyInventorySyncHint[] = [];
  const editAt = Timestamp.now();
  const editKey = editAt.toMillis();

  if (unitDelta > 0) {
    const inventoryRef = doc(db, `users/${input.clientUserId}/inventory`, input.productId);
    const [inventorySnap, requestSnap] = await Promise.all([
      getDoc(inventoryRef),
      getDoc(requestRef),
    ]);
    if (!inventorySnap.exists()) throw new Error("Product not found in inventory.");
    const base = inventorySnap.data() as Omit<InventoryItem, "id">;
    const reqData = requestSnap.exists()
      ? (requestSnap.data() as Record<string, unknown>)
      : {};
    const committed = await getCommittedOutboundUnits(
      input.clientUserId,
      input.productId,
      input.shipmentRequestId
    );
    const sellable = hasClientInventoryDeducted(reqData)
      ? Math.max(0, Number(base.quantity))
      : Math.max(0, Number(base.quantity) - committed);
    if (sellable < unitDelta) {
      throw new Error(
        `Not enough sellable stock. Available: ${sellable}, needed: ${unitDelta}.`
      );
    }
  }

  await runTransaction(db, async (transaction) => {
    const requestSnap = await transaction.get(requestRef);
    if (!requestSnap.exists()) throw new Error("Order not found.");

    const data = requestSnap.data() as Record<string, unknown>;
    if (!hasClientInventoryDeducted(data)) return;
    if (data.warehouseDispatchStatus === "dispatched") {
      throw new Error("Cannot adjust inventory after dispatch.");
    }
    if (data.crossdockFulfillment === true || String(data.crossdockLinkedUnitId ?? "").trim()) {
      return;
    }

    const inventoryRef = doc(db, `users/${input.clientUserId}/inventory`, input.productId);
    const inventorySnap = await transaction.get(inventoryRef);
    if (!inventorySnap.exists()) throw new Error("Product not found in inventory.");

    const base = inventorySnap.data() as Omit<InventoryItem, "id">;
    const shipments = Array.isArray(data.shipments)
      ? (data.shipments as Array<Record<string, unknown>>)
      : [];
    const shipment = shipments[input.lineIndex];
    const selectedSourceLocationId = String(shipment?.sourceLocationId ?? "").trim();
    const service = serviceLabelForRequest(data);
    const packOf = Math.max(1, Math.floor(input.packOf) || 1);
    const boxesAfter = Math.max(0, Math.floor(input.boxesAfter) || 0);

    const qtyBefore = base.quantity;
    const rotationPolicy = resolveStockRotationPolicy({
      shipment,
      requestData: data,
      expiryBatches: base.expiryBatches,
    });
    const preferredBatches = Array.isArray(shipment?.consumedExpiryBatches)
      ? (shipment.consumedExpiryBatches as Array<{
          expiry?: string | null;
          quantity?: number;
          lot?: string | null;
          requestId?: string | null;
        }>)
      : null;
    const lineAllocs = lotAllocationsFromShipment(shipment);
    const allocsMatchDelta =
      unitDelta > 0 &&
      lineAllocs.length > 0 &&
      sumExpiryLotAllocations(lineAllocs) === unitDelta;
    const applied =
      unitDelta > 0
        ? applyLocationDeduction(
            base,
            unitDelta,
            selectedSourceLocationId,
            allocsMatchDelta
              ? "manual"
              : rotationPolicy === "manual"
                ? "fefo"
                : rotationPolicy,
            allocsMatchDelta ? lineAllocs : null
          )
        : applyLocationRestore(
            base,
            Math.abs(unitDelta),
            selectedSourceLocationId,
            preferredBatches
          );

    const eventType = unitDelta > 0 ? "outbound_line_reserved" : "outbound_line_restored";
    const boxesBefore = Math.max(0, Math.floor(input.boxesBefore ?? 0));
    const detailLead =
      unitDelta > 0
        ? boxesBefore === 0
          ? "Outbound line added — reserved"
          : "Outbound line edited — additional reserve"
        : boxesAfter === 0
          ? "Outbound line removed — restored"
          : "Outbound line edited — restored";

    const boxesDelta =
      packOf > 0 ? Math.max(1, Math.round(Math.abs(unitDelta) / packOf)) : Math.abs(unitDelta);
    const layoutDetail =
      input.boxesBefore != null && input.packOfBefore != null
        ? outboundLayoutChangeDetail({
            boxesBefore: input.boxesBefore,
            packOfBefore: input.packOfBefore,
            boxesAfter,
            packOfAfter: packOf,
          })
        : null;

    const changeLogRef = doc(
      db,
      "users",
      input.clientUserId,
      "inventoryChangeLogs",
      `${input.shipmentRequestId}_${input.productId}_line${input.lineIndex}_edit_${editKey}`
    );

    transaction.set(changeLogRef, {
      inventoryId: input.productId,
      productName: base.productName,
      sku: base.sku ?? null,
      eventType,
      qtyBefore,
      qtyAfter: applied.newQuantity,
      qtyChange: unitDelta > 0 ? -unitDelta : Math.abs(unitDelta),
      shipmentRequestId: input.shipmentRequestId,
      shippedId: null,
      service,
      shipTo: null,
      packOf,
      boxesShipped: boxesAfter > 0 ? boxesAfter : null,
      details: [
        detailLead,
        layoutDetail,
        outboundPackDetailsLine(boxesDelta, packOf),
        input.reason ? `Reason: ${input.reason}` : "",
        service ? `Service: ${service}` : "",
      ]
        .filter(Boolean)
        .join(" · "),
      at: editAt,
    });

    const nextShipments = [...shipments];
    if (shipment && unitDelta > 0 && "consumedExpiryBatches" in applied) {
      const prior = Array.isArray(shipment.consumedExpiryBatches)
        ? (shipment.consumedExpiryBatches as Array<Record<string, unknown>>)
        : [];
      const added =
        (applied as { consumedExpiryBatches?: Array<Record<string, unknown>> })
          .consumedExpiryBatches ?? [];
      nextShipments[input.lineIndex] = {
        ...shipment,
        consumedExpiryBatches: [...prior, ...added],
      };
      transaction.update(requestRef, { shipments: nextShipments });
    }

    transaction.update(inventoryRef, {
      quantity: applied.newQuantity,
      status: applied.newStatus as InventoryItem["status"],
      locationId: applied.nextPrimaryLocationId,
      locationQuantities: applied.locationQuantities,
      expiryBatches: applied.expiryBatches ?? [],
      expiryDate: applied.expiryDate ?? null,
    });

    collectIntegrationSyncHints(input.productId, { ...base, quantity: applied.newQuantity }, shopifyHints);
  });

  return shopifyHints;
}

/** Deduct client inventory (if not already reserved) and create shipped record when warehouse dispatch completes. Idempotent. */
export async function applyClientInventoryOnDispatch(input: {
  clientUserId: string;
  shipmentRequestId: string;
  shippingDate?: Date | null;
}): Promise<ShopifyInventorySyncHint[]> {
  const requestRef = doc(db, `users/${input.clientUserId}/shipmentRequests`, input.shipmentRequestId);
  const logRef = doc(db, `users/${input.clientUserId}/outboundDispatchLogs`, input.shipmentRequestId);
  const shopifyHints: ShopifyInventorySyncHint[] = [];
  const oosInventoryIds: string[] = [];

  await runTransaction(db, async (transaction) => {
    const requestSnap = await transaction.get(requestRef);
    if (!requestSnap.exists()) throw new Error("Order not found.");

    const data = requestSnap.data() as Record<string, unknown>;
    if (data.status !== "confirmed") throw new Error("Order is not confirmed.");

    const logSnap = await transaction.get(logRef);
    if (logSnap.exists()) return;

    if (data.crossdockFulfillment === true || String(data.crossdockLinkedUnitId ?? "").trim()) {
      return;
    }

    const alreadyReserved = hasClientInventoryDeducted(data);
    // Legacy dispatch-timing orders still deduct here. Create-time reservations skip qty change.
    const shouldDeductInventory =
      !alreadyReserved &&
      (defersClientInventoryDeduction(data) || data.clientInventoryDeductionTiming == null);

    const shipments = Array.isArray(data.shipments)
      ? (data.shipments as Array<Record<string, unknown>>)
      : [];
    if (shipments.length === 0) throw new Error("Order has no line items.");

    const inventoryReads = await Promise.all(
      shipments.map(async (shipment, index) => {
        const productId = String(shipment.productId ?? "").trim();
        if (!productId) throw new Error("Missing product on shipment line.");
        const inventoryRef = doc(db, `users/${input.clientUserId}/inventory`, productId);
        const inventorySnap = await transaction.get(inventoryRef);
        if (!inventorySnap.exists()) {
          throw new Error(`Product ${productId} not found in inventory.`);
        }
        return {
          shipment,
          index,
          inventoryRef,
          inventorySnap,
          totalUnits: shipmentUnits(data, shipment, index),
        };
      })
    );

    const isCustom = isCustomProductRequest(data);
    const customPricing = data.adminCustomProductPricing as
      | Record<number, { unitPrice?: number; packOf?: number; packOfPrice?: number }>
      | undefined;
    const adminAdditionalServices = (data.adminAdditionalServices as Record<string, unknown>) ?? {};
    const allItems: Array<Record<string, unknown>> = [];
    let totalBoxes = 0;
    let totalUnits = 0;
    const shippedRef = doc(collection(db, `users/${input.clientUserId}/shipped`));
    const service = serviceLabelForRequest(data);
    const shipTo = data.shipTo != null ? String(data.shipTo) : null;
    const dispatchedAt = Timestamp.now();
    const historyAt = outboundHistoryAt(data, input.shippingDate, dispatchedAt);

    for (const row of inventoryReads) {
      const currentInventory = row.inventorySnap.data() as Omit<InventoryItem, "id">;
      const totalUnitsShipped = row.totalUnits;
      const selectedSourceLocationId = String(
        (row.shipment as Record<string, unknown>).sourceLocationId || ""
      ).trim();
      const productId = String(row.shipment.productId ?? "").trim();

      let remainingQty = currentInventory.quantity;

      if (shouldDeductInventory) {
        if (currentInventory.quantity < totalUnitsShipped) {
          throw new Error(
            `Not enough stock for ${currentInventory.productName}. Available: ${currentInventory.quantity}, Requested: ${totalUnitsShipped}.`
          );
        }

        const applied = applyLocationDeduction(
          currentInventory,
          totalUnitsShipped,
          selectedSourceLocationId,
          resolveStockRotationPolicy({
            shipment: row.shipment as Record<string, unknown>,
            requestData: data,
            expiryBatches: currentInventory.expiryBatches,
          }),
          lotAllocationsFromShipment(row.shipment as Record<string, unknown>)
        );
        remainingQty = applied.newQuantity;

        if (applied.newStatus === "Out of Stock" && productId) {
          oosInventoryIds.push(productId);
        }

        transaction.update(row.inventoryRef, {
          quantity: applied.newQuantity,
          status: applied.newStatus,
          locationId: applied.nextPrimaryLocationId,
          locationQuantities: applied.locationQuantities,
          expiryBatches: applied.expiryBatches ?? [],
          expiryDate: applied.expiryDate ?? null,
        });
        row.shipment.consumedExpiryBatches = applied.consumedExpiryBatches;

        const packOf = effectivePackOfForShipment(data, row.shipment, row.index);
        const boxesShipped = shipmentBoxes(row.shipment);
        const changeLogRef = doc(
          db,
          "users",
          input.clientUserId,
          "inventoryChangeLogs",
          outboundInventoryChangeLogId(input.shipmentRequestId, productId, row.index)
        );
        transaction.set(changeLogRef, {
          inventoryId: productId,
          productName: currentInventory.productName,
          sku: currentInventory.sku ?? null,
          eventType: "outbound_dispatch",
          qtyBefore: currentInventory.quantity,
          qtyAfter: applied.newQuantity,
          qtyChange: -totalUnitsShipped,
          shipmentRequestId: input.shipmentRequestId,
          shippedId: shippedRef.id,
          service,
          shipTo,
          packOf,
          boxesShipped,
          details: [
            outboundPackDetailsLine(boxesShipped, packOf),
            "Shipped",
            service ? `Service: ${service}` : "",
            shipTo ? `Ship to: ${shipTo}` : "",
            applied.newStatus === "Out of Stock" ? "Now out of stock" : "",
          ]
            .filter(Boolean)
            .join(" · "),
          at: historyAt,
        });

        if (currentInventory.source === "shopify" && currentInventory.shop && currentInventory.shopifyVariantId) {
          shopifyHints.push({
            productId: String(row.shipment.productId),
            newQuantity: applied.newQuantity,
            source: currentInventory.source,
            shop: currentInventory.shop,
            shopifyVariantId: currentInventory.shopifyVariantId,
            shopifyInventoryItemId: currentInventory.shopifyInventoryItemId,
          });
        }

        if (
          currentInventory.source === "woocommerce" &&
          currentInventory.woocommerceConnectionId &&
          currentInventory.woocommerceProductId
        ) {
          shopifyHints.push({
            productId: String(row.shipment.productId),
            newQuantity: applied.newQuantity,
            source: currentInventory.source,
            woocommerceConnectionId: currentInventory.woocommerceConnectionId,
            woocommerceProductId: currentInventory.woocommerceProductId,
            woocommerceVariationId: currentInventory.woocommerceVariationId,
          });
        }

        if (
          currentInventory.source === "tiktok" &&
          currentInventory.tiktokProductId &&
          currentInventory.tiktokSkuId &&
          (currentInventory.tiktokConnectionId || currentInventory.tiktokShopId)
        ) {
          shopifyHints.push({
            productId: String(row.shipment.productId),
            newQuantity: applied.newQuantity,
            source: currentInventory.source,
            tiktokConnectionId: currentInventory.tiktokConnectionId,
            tiktokProductId: currentInventory.tiktokProductId,
            tiktokSkuId: currentInventory.tiktokSkuId,
            tiktokShopId: currentInventory.tiktokShopId,
          });
        }

        if (
          currentInventory.source === "etsy" &&
          currentInventory.etsyListingId &&
          (currentInventory.etsyConnectionId || currentInventory.etsyShopId)
        ) {
          shopifyHints.push({
            productId: String(row.shipment.productId),
            newQuantity: applied.newQuantity,
            source: currentInventory.source,
            etsyConnectionId: currentInventory.etsyConnectionId,
            etsyListingId: currentInventory.etsyListingId,
            etsyShopId: currentInventory.etsyShopId,
          });
        }

        if (
          currentInventory.source === "ebay" &&
          currentInventory.ebayConnectionId &&
          (currentInventory.ebayOfferId || currentInventory.ebayListingId)
        ) {
          shopifyHints.push({
            productId: String(row.shipment.productId),
            newQuantity: applied.newQuantity,
            source: currentInventory.source,
            ebayConnectionId: currentInventory.ebayConnectionId,
            ebayOfferId: currentInventory.ebayOfferId,
            ebayListingId: currentInventory.ebayListingId,
          });
        }
      } else {
        // Already reserved at create — upgrade the reserve log to dispatched (same doc id).
        const packOf = effectivePackOfForShipment(data, row.shipment, row.index);
        const boxesShipped = shipmentBoxes(row.shipment);
        const changeLogRef = doc(
          db,
          "users",
          input.clientUserId,
          "inventoryChangeLogs",
          outboundInventoryChangeLogId(input.shipmentRequestId, productId, row.index)
        );
        transaction.set(
          changeLogRef,
          {
            inventoryId: productId,
            productName: currentInventory.productName,
            sku: currentInventory.sku ?? null,
            eventType: "outbound_dispatch",
            shippedId: shippedRef.id,
            service,
            shipTo,
            packOf,
            boxesShipped,
            details: [
              outboundPackDetailsLine(boxesShipped, packOf),
              "Shipped",
              service ? `Service: ${service}` : "",
              shipTo ? `Ship to: ${shipTo}` : "",
            ]
              .filter(Boolean)
              .join(" · "),
            at: historyAt,
          },
          { merge: true }
        );

        if (currentInventory.quantity <= 0 && productId) {
          oosInventoryIds.push(productId);
        }
      }

      let finalUnitPrice = Number(row.shipment.unitPrice) || 0;
      if (isCustom && customPricing?.[row.index]?.unitPrice) {
        finalUnitPrice = Number(customPricing[row.index].unitPrice) || finalUnitPrice;
      }
      const finalPackOf = effectivePackOfForShipment(data, row.shipment, row.index);
      const finalPackOfPrice =
        isCustom && customPricing?.[row.index]?.packOfPrice
          ? Number(customPricing[row.index].packOfPrice) || 0
          : 0;

      allItems.push({
        productId: row.shipment.productId,
        productName: currentInventory.productName,
        boxesShipped: row.shipment.quantity,
        shippedQty: totalUnitsShipped,
        packOf: finalPackOf,
        unitPrice: finalUnitPrice,
        packOfPrice: finalPackOfPrice,
        remainingQty,
        shippedFromLocationId: selectedSourceLocationId || "",
        sku: currentInventory.sku ?? row.shipment.sku ?? null,
        retailIdentifier: currentInventory.retailIdentifier ?? null,
      });

      totalBoxes += Math.max(0, Number(row.shipment.quantity) || 0);
      totalUnits += totalUnitsShipped;
    }

    const confirmedAt = timestampFromUnknown(data.confirmedAt);
    const createdAt = dispatchedAt;
    const firstProduct = inventoryReads[0]?.inventorySnap.data() as Omit<InventoryItem, "id"> | undefined;
    const firstRow = inventoryReads[0];
    const additionalServicesTotal = Number(adminAdditionalServices.total) || 0;

    const unitPrice = (() => {
      if (isCustom && customPricing) {
        let totalPrice = 0;
        inventoryReads.forEach((d) => {
          const price =
            customPricing[d.index]?.unitPrice && Number(customPricing[d.index].unitPrice) > 0
              ? Number(customPricing[d.index].unitPrice)
              : Number(d.shipment.unitPrice) || 0;
          totalPrice += price * (Number(d.shipment.quantity) || 0);
        });
        return totalBoxes > 0 ? totalPrice / totalBoxes : 0;
      }
      const weighted = inventoryReads.reduce((sum, d) => {
        return sum + (Number(d.shipment.unitPrice) || 0) * d.totalUnits;
      }, 0);
      return totalUnits > 0 ? weighted / totalUnits : 0;
    })();

    const shipmentDoc: Record<string, unknown> = {
      productName: firstProduct?.productName || "Multiple Products",
      date: input.shippingDate ? Timestamp.fromDate(input.shippingDate) : timestampFromUnknown(data.date),
      createdAt,
      shippedQty: totalUnits,
      boxesShipped: totalBoxes,
      unitsForPricing: totalBoxes,
      remainingQty: firstRow
        ? shouldDeductInventory
          ? (firstProduct?.quantity ?? 0) - firstRow.totalUnits
          : (firstProduct?.quantity ?? 0)
        : 0,
      packOf: firstRow ? effectivePackOfForShipment(data, firstRow.shipment, 0) : 1,
      unitPrice,
      packOfPrice: isCustom && customPricing?.[0]?.packOfPrice ? Number(customPricing[0].packOfPrice) || 0 : 0,
      remarks: String(data.adminRemarks ?? data.remarks ?? ""),
      service,
      productType: data.productType ?? "Standard",
      shipmentType: data.shipmentType ?? "product",
      labelUrl: data.labelUrl ?? "",
      customDimensions: data.customDimensions,
      customProductPricing: isCustom && customPricing ? customPricing : undefined,
      additionalServices: adminAdditionalServices,
      additionalServicesTotal,
      items: allItems,
      totalBoxes,
      totalUnits,
      totalSkus: inventoryReads.length,
      requestedBy: data.requestedBy,
      confirmedBy: data.confirmedBy,
      confirmedAt,
      shipmentRequestId: input.shipmentRequestId,
      // Admin Create Invoice stays available until an invoice is generated.
      invoiceStatus: "pending",
      invoiceId: null,
      invoiceNumber: null,
    };

    if (data.palletSubType) {
      shipmentDoc.palletSubType = data.palletSubType;
    }

    transaction.set(shippedRef, removeUndefined(shipmentDoc) as Record<string, unknown>);

    transaction.update(requestRef, {
      ...(shouldDeductInventory
        ? {
            clientInventoryDeductedAt: dispatchedAt,
            shipments: inventoryReads.map((row) => row.shipment),
          }
        : {}),
      warehouseDispatchedClientSyncAt: dispatchedAt,
      invoiceStatus: "pending",
      invoiceId: null,
      invoiceNumber: null,
    });

    transaction.set(logRef, {
      shipmentRequestId: input.shipmentRequestId,
      shippedId: shippedRef.id,
      at: dispatchedAt,
      clientInventoryAlreadyReserved: alreadyReserved,
    });
  });

  for (const inventoryId of [...new Set(oosInventoryIds)]) {
    try {
      const { closeBillingPalletsForOutOfStockInventory } = await import(
        "@/lib/pallet-storage-receive-billing"
      );
      await closeBillingPalletsForOutOfStockInventory({
        userId: input.clientUserId,
        inventoryId,
      });
    } catch (err) {
      console.error("[applyClientInventoryOnDispatch] storage close failed", err);
    }
  }

  return shopifyHints;
}
