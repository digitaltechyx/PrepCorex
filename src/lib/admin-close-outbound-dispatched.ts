/**
 * Close a confirmed outbound that already left the warehouse.
 * Marks the request dispatched and writes or links the shipped record.
 * Does not deduct client inventory again.
 */
import {
  collection,
  doc,
  getDoc,
  getDocs,
  Timestamp,
  writeBatch,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  effectivePackOfForShipment,
  removeUndefined,
  serviceLabelForRequest,
  shipmentBoxes,
  shipmentUnits,
} from "@/lib/outbound-reserve-core";
import {
  markActiveOutboundLinesShipped,
  outboundDispatchLogId,
  outboundHasHeldLines,
  outboundLineIsRemoved,
  outboundShipmentsFromData,
} from "@/lib/outbound-partial-fulfill";
import { isWarehouseDispatchedRequest } from "@/lib/warehouse-outbound-request-status";

function normName(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function timeMs(value: unknown): number | null {
  if (!value) return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.getTime();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (
    typeof value === "object" &&
    value &&
    "toDate" in value &&
    typeof (value as { toDate?: unknown }).toDate === "function"
  ) {
    const date = (value as { toDate: () => Date }).toDate();
    return date instanceof Date && !Number.isNaN(date.getTime()) ? date.getTime() : null;
  }
  if (typeof value === "object" && value && "seconds" in value) {
    return Number((value as { seconds: number }).seconds) * 1000;
  }
  return null;
}

function shippedLineNames(data: Record<string, unknown>): string[] {
  const items = Array.isArray(data.items) ? (data.items as Array<Record<string, unknown>>) : [];
  if (items.length > 0) {
    return items.map((item) => normName(item.productName)).filter(Boolean);
  }
  const name = normName(data.productName);
  return name ? [name] : [];
}

function sameProductNames(left: string[], right: string[]): boolean {
  const a = new Set(left.filter(Boolean));
  const b = new Set(right.filter(Boolean));
  if (a.size === 0 || a.size !== b.size) return false;
  for (const name of a) {
    if (!b.has(name)) return false;
  }
  return true;
}

export async function adminCloseOutboundAsAlreadyShipped(input: {
  clientUserId: string;
  shipmentRequestId: string;
  operatorId?: string | null;
}): Promise<{ shippedId: string | null; linkedExisting: boolean }> {
  const clientUserId = input.clientUserId.trim();
  const shipmentRequestId = input.shipmentRequestId.trim();
  if (!clientUserId || !shipmentRequestId) throw new Error("Missing client or order.");

  const requestRef = doc(db, `users/${clientUserId}/shipmentRequests`, shipmentRequestId);
  const requestSnap = await getDoc(requestRef);
  if (!requestSnap.exists()) throw new Error("Shipment request not found.");
  const data = requestSnap.data() as Record<string, unknown>;
  const status = String(data.status ?? "").trim().toLowerCase();
  if (status !== "confirmed") throw new Error("Only confirmed orders can be closed as dispatched.");
  if (isWarehouseDispatchedRequest(data)) throw new Error("Order was already dispatched.");
  if (data.crossdockFulfillment === true || String(data.crossdockLinkedUnitId ?? "").trim()) {
    throw new Error("Cross-dock orders must be fulfilled in Warehouse Ops.");
  }
  if (outboundHasHeldLines(data)) {
    throw new Error("This order still has held lines. Finish or release those lines before closing it.");
  }

  const shipments = outboundShipmentsFromData(data);
  if (shipments.length === 0) throw new Error("Order has no line items.");

  const requestLines: Array<{
    productId: string;
    name: string;
    qty: number;
    boxes: number;
    packOf: number;
    unitPrice: number;
    sku: string | null;
  }> = [];

  for (let index = 0; index < shipments.length; index += 1) {
    const shipment = shipments[index]!;
    if (outboundLineIsRemoved(shipment)) continue;
    const productId = String(shipment.productId ?? "").trim();
    let name = String(shipment.productName ?? "").trim();
    let sku = shipment.sku != null ? String(shipment.sku) : null;
    if (productId && !productId.startsWith("prep:")) {
      const inventorySnap = await getDoc(doc(db, `users/${clientUserId}/inventory`, productId));
      if (inventorySnap.exists()) {
        const inventory = inventorySnap.data() as Record<string, unknown>;
        if (!name) name = String(inventory.productName ?? "").trim();
        if (!sku && inventory.sku != null) sku = String(inventory.sku);
      }
    }
    requestLines.push({
      productId,
      name: name || productId || "Product",
      qty: shipmentUnits(data, shipment, index),
      boxes: shipmentBoxes(shipment),
      packOf: effectivePackOfForShipment(data, shipment, index),
      unitPrice: Number(shipment.unitPrice) || 0,
      sku,
    });
  }
  if (requestLines.length === 0) throw new Error("Order has no line items.");

  const shippedSnap = await getDocs(collection(db, `users/${clientUserId}/shipped`));
  const alreadyLinked = shippedSnap.docs.filter(
    (shippedDoc) => String(shippedDoc.data()?.shipmentRequestId ?? "").trim() === shipmentRequestId
  );

  const requestMs = timeMs(data.date) ?? timeMs(data.confirmedAt) ?? timeMs(data.requestedAt);
  const requestNames = requestLines.map((line) => normName(line.name));
  const orphanMatches = shippedSnap.docs
    .filter((shippedDoc) => !String(shippedDoc.data()?.shipmentRequestId ?? "").trim())
    .map((shippedDoc) => {
      const shippedData = shippedDoc.data() as Record<string, unknown>;
      const shippedMs = timeMs(shippedData.date) ?? timeMs(shippedData.createdAt);
      const dayGap =
        requestMs != null && shippedMs != null
          ? Math.abs(shippedMs - requestMs) / (24 * 60 * 60 * 1000)
          : 999;
      return {
        id: shippedDoc.id,
        dayGap,
        matches: sameProductNames(shippedLineNames(shippedData), requestNames),
      };
    })
    .filter((row) => row.matches && row.dayGap <= 7)
    .sort((a, b) => a.dayGap - b.dayGap);

  const linkedIds =
    alreadyLinked.length > 0
      ? alreadyLinked.map((shippedDoc) => shippedDoc.id)
      : orphanMatches[0]
        ? [orphanMatches[0].id]
        : [];

  const now = Timestamp.now();
  const batch = writeBatch(db);
  let shippedId = linkedIds[0] ?? null;
  const linkedExisting = linkedIds.length > 0;

  if (!linkedExisting) {
    const shippedRef = doc(collection(db, `users/${clientUserId}/shipped`));
    shippedId = shippedRef.id;
    const totalBoxes = requestLines.reduce((sum, line) => sum + line.boxes, 0);
    const totalUnits = requestLines.reduce((sum, line) => sum + line.qty, 0);
    const first = requestLines[0]!;
    batch.set(
      shippedRef,
      removeUndefined({
        productName:
          requestLines.length === 1 ? first.name : `${first.name} +${requestLines.length - 1} more`,
        date: data.date ?? now,
        createdAt: now,
        shippedQty: totalUnits,
        boxesShipped: totalBoxes,
        unitsForPricing: totalBoxes,
        remainingQty: 0,
        packOf: first.packOf,
        unitPrice: first.unitPrice,
        remarks: String(data.adminRemarks ?? data.remarks ?? ""),
        service: serviceLabelForRequest(data),
        productType: data.productType ?? "Standard",
        shipmentType: data.shipmentType ?? "product",
        labelUrl: data.labelUrl ?? "",
        items: requestLines.map((line) => ({
          productId: line.productId,
          productName: line.name,
          boxesShipped: line.boxes,
          shippedQty: line.qty,
          packOf: line.packOf,
          unitPrice: line.unitPrice,
          remainingQty: 0,
          sku: line.sku,
        })),
        totalBoxes,
        totalUnits,
        totalSkus: requestLines.length,
        requestedBy: data.requestedBy ?? null,
        confirmedBy: data.confirmedBy ?? null,
        confirmedAt: data.confirmedAt ?? null,
        shipmentRequestId,
        invoiceStatus: data.invoiceStatus ?? "pending",
        invoiceId: data.invoiceId ?? null,
        invoiceNumber: data.invoiceNumber ?? null,
        closedAsAlreadyShipped: true,
      }) as Record<string, unknown>
    );
  } else {
    for (const id of linkedIds) {
      batch.update(doc(db, `users/${clientUserId}/shipped`, id), {
        shipmentRequestId,
        closedAsAlreadyShipped: true,
        updatedAt: now,
      });
    }
  }

  const nextShipments = markActiveOutboundLinesShipped(shipments).map((shipment) =>
    outboundLineIsRemoved(shipment) ? shipment : { ...shipment, warehouseLineShipped: true, warehouseLineHeld: false }
  );
  batch.update(requestRef, {
    shipments: nextShipments,
    warehousePickStatus: "picked",
    warehousePackStatus: "ready_to_dispatch",
    warehouseDispatchStatus: "dispatched",
    warehouseDispatchedAt: now,
    warehouseDispatchedBy: input.operatorId ?? null,
    warehouseDispatchedClientSyncAt: now,
    outboundPartialOpen: false,
    invoiceStatus: data.invoiceStatus ?? "pending",
    closedAsAlreadyShipped: true,
    closedAsAlreadyShippedAt: now,
    closedAsAlreadyShippedBy: input.operatorId ?? null,
    updatedAt: now,
  });

  batch.set(
    doc(db, `users/${clientUserId}/outboundDispatchLogs`, outboundDispatchLogId(shipmentRequestId, data)),
    {
      shipmentRequestId,
      shippedId,
      at: now,
      clientInventoryAlreadyReserved: true,
      closedAsAlreadyShipped: true,
      stockDeducted: false,
    }
  );

  await batch.commit();
  return { shippedId, linkedExisting };
}
