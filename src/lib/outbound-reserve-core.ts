/**
 * SDK-agnostic outbound reserve helpers (no firebase client / admin imports).
 * Shared by the browser path (client-inventory-outbound-sync) and the Admin SDK
 * route (/api/outbound/submit) so FEFO / FIFO / manual lot reserve stays identical.
 */
import {
  consumeExpiryBatches,
  consumeExpiryBatchesFromAllocations,
  normalizeExpiryLotAllocations,
  reconcileExpiryBatchesToOnHand,
  sumExpiryLotAllocations,
  type ExpiryLotAllocation,
  type StockRotationPolicy,
} from "@/lib/inventory-expiry-batches";
import type { InventoryItem } from "@/types";

export type { StockRotationPolicy, ExpiryLotAllocation };

/** Explicit fefo/fifo/manual — unused “auto” / empty falls through. */
export function explicitStockRotationPolicy(value: unknown): StockRotationPolicy | null {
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

/** Stable id for per-line outbound inventory change logs (reserve → dispatch). */
export function outboundInventoryChangeLogId(
  shipmentRequestId: string,
  productId: string,
  lineIndex: number
): string {
  return `${shipmentRequestId}_${productId}_line${lineIndex}`;
}

export function shipmentLineIsPrepOnly(shipment: Record<string, unknown>): boolean {
  const productId = String(shipment.productId ?? "").trim();
  const inboundId = String(shipment.sourceInventoryRequestId ?? "").trim();
  if (inboundId) return true;
  return productId.startsWith("prep:");
}

export function removeUndefined(obj: unknown): unknown {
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

export function isCustomProductRequest(data: Record<string, unknown>): boolean {
  return (
    String(data.productType || "").toLowerCase() === "custom" &&
    String(data.shipmentType || "").toLowerCase() === "product"
  );
}

export function effectivePackOfForShipment(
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

export function shipmentBoxes(
  shipment: Record<string, unknown>
): number {
  return Math.max(0, Math.floor(Number(shipment.quantity) || 0));
}

export function outboundPackDetailsLine(boxes: number, packOf: number): string {
  return `qty ${boxes} pack of ${packOf}`;
}

export function serviceLabelForRequest(data: Record<string, unknown>): string {
  if (data.shipmentType === "box") return "Box Forwarding";
  if (data.shipmentType === "pallet") {
    if (data.palletSubType === "forwarding") return "Pallet Forwarding";
    if (data.palletSubType === "existing_inventory") return "Pallet Existing Inventory";
    return "Pallet Forwarding";
  }
  return String(data.service || "FBA/WFS/TFS");
}

export function applyLocationDeduction(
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

export type DeductibleInventoryRow = {
  shipment: Record<string, unknown>;
  index: number;
  productId: string;
  /** Firestore DocumentReference (client or Admin SDK). */
  inventoryRef: unknown;
  inventorySnap: { data: () => Record<string, unknown> | undefined };
  totalUnits: number;
};

/**
 * Deduct sellable qty for outbound lines, aggregating multiple pack configs of the same product.
 * Writes one inventory update per productId and a per-line change log.
 */
export function reserveDeductibleRowsGroupedByProduct(input: {
  transaction: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    update: (ref: any, data: Record<string, unknown>) => unknown;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    set: (ref: any, data: Record<string, unknown>) => unknown;
  };
  /** Builds `users/{clientUserId}/inventoryChangeLogs/{logId}` for the active SDK. */
  changeLogRef: (logId: string) => unknown;
  clientUserId: string;
  requestId: string;
  requestData: Record<string, unknown>;
  rows: DeductibleInventoryRow[];
  /** Client or Admin SDK Timestamp. */
  reservedAt: unknown;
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
      const changeLogRef = input.changeLogRef(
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
