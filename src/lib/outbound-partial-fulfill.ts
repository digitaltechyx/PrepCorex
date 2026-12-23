import { deleteField, doc, getDoc, serverTimestamp, updateDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";

export function outboundLineIsRemoved(shipment: Record<string, unknown>): boolean {
  return Boolean(shipment.warehouseLineRemoved) || Math.floor(Number(shipment.quantity) || 0) <= 0;
}

export function outboundLineIsHeld(shipment: Record<string, unknown>): boolean {
  return Boolean(shipment.warehouseLineHeld);
}

export function outboundLineIsShipped(shipment: Record<string, unknown>): boolean {
  return Boolean(shipment.warehouseLineShipped);
}

/** Lines that belong on the current pick / pack / dispatch wave. */
export function outboundLineIsActiveForFulfillment(shipment: Record<string, unknown>): boolean {
  return !outboundLineIsRemoved(shipment) && !outboundLineIsHeld(shipment) && !outboundLineIsShipped(shipment);
}

export function outboundShipmentsFromData(
  data: Record<string, unknown>
): Array<Record<string, unknown>> {
  return Array.isArray(data.shipments) ? (data.shipments as Array<Record<string, unknown>>) : [];
}

export function outboundActiveFulfillmentLines(
  data: Record<string, unknown>
): Array<{ shipment: Record<string, unknown>; index: number }> {
  return outboundShipmentsFromData(data)
    .map((shipment, index) => ({ shipment, index }))
    .filter(({ shipment }) => outboundLineIsActiveForFulfillment(shipment));
}

export function outboundHeldLines(
  data: Record<string, unknown>
): Array<{ shipment: Record<string, unknown>; index: number }> {
  return outboundShipmentsFromData(data)
    .map((shipment, index) => ({ shipment, index }))
    .filter(({ shipment }) => !outboundLineIsRemoved(shipment) && outboundLineIsHeld(shipment) && !outboundLineIsShipped(shipment));
}

export function outboundHasHeldLines(data: Record<string, unknown>): boolean {
  return outboundHeldLines(data).length > 0;
}

export function outboundHasOpenPartialFulfillment(data: Record<string, unknown>): boolean {
  if (String(data.status ?? "").trim().toLowerCase() !== "confirmed") return false;
  if (String(data.warehouseDispatchStatus ?? "").trim().toLowerCase() === "dispatched") return false;
  return outboundHasHeldLines(data) || Boolean(data.outboundPartialOpen);
}

export function outboundFulfillmentWave(data: Record<string, unknown>): number {
  return Math.max(1, Math.floor(Number(data.outboundFulfillmentWave) || 1));
}

export function outboundDispatchLogId(requestId: string, data: Record<string, unknown>): string {
  const wave = outboundFulfillmentWave(data);
  return wave <= 1 ? requestId : `${requestId}_w${wave}`;
}

export function markActiveOutboundLinesShipped(
  shipments: Array<Record<string, unknown>>
): Array<Record<string, unknown>> {
  return shipments.map((shipment) =>
    outboundLineIsActiveForFulfillment(shipment)
      ? { ...shipment, warehouseLineShipped: true, warehouseLineHeld: false }
      : shipment
  );
}

export function releaseHeldOutboundLines(
  shipments: Array<Record<string, unknown>>
): Array<Record<string, unknown>> {
  return shipments.map((shipment) =>
    outboundLineIsHeld(shipment) && !outboundLineIsShipped(shipment) && !outboundLineIsRemoved(shipment)
      ? { ...shipment, warehouseLineHeld: false }
      : shipment
  );
}

export function outboundLineIsOpenRemaining(shipment: Record<string, unknown>): boolean {
  return !outboundLineIsRemoved(shipment) && !outboundLineIsShipped(shipment);
}

/** Apply admin Ship now / Hold for later on lines that have not shipped yet. */
export function applyOutboundHoldSelection(
  shipments: Array<Record<string, unknown>>,
  heldIndexes: number[]
): Array<Record<string, unknown>> {
  const held = new Set(heldIndexes);
  return shipments.map((shipment, index) => {
    if (!outboundLineIsOpenRemaining(shipment)) return shipment;
    return { ...shipment, warehouseLineHeld: held.has(index) };
  });
}

/**
 * Hold indexes to save when pick / pack starts.
 * Leftover lines stay held after a partial dispatch. If every remaining line is still held,
 * starting fulfillment ships those held products.
 */
export function outboundHoldIndexesForFulfillmentStart(
  shipments: Array<Record<string, unknown>>,
  heldLineIndexes: number[]
): number[] {
  const openIndexes = shipments.flatMap((shipment, index) =>
    outboundLineIsOpenRemaining(shipment) ? [index] : []
  );
  const held = [...new Set(heldLineIndexes.filter((index) => openIndexes.includes(index)))];
  const shipNowCount = openIndexes.filter((index) => !held.includes(index)).length;
  if (openIndexes.length > 0 && shipNowCount === 0) return [];
  return held;
}

export function outboundHeldLineIndexes(shipments: Array<Record<string, unknown>>): number[] {
  return shipments.flatMap((shipment, index) =>
    outboundLineIsHeld(shipment) && outboundLineIsOpenRemaining(shipment) ? [index] : []
  );
}

export function outboundWaveIsIdle(data: Record<string, unknown>): boolean {
  const packStatus = String(data.warehousePackStatus ?? "").trim().toLowerCase();
  const pickStatus = String(data.warehousePickStatus ?? "").trim().toLowerCase();
  return (
    packStatus !== "ready_to_dispatch" &&
    packStatus !== "packing" &&
    pickStatus !== "picking" &&
    pickStatus !== "picked"
  );
}

/**
 * Admin: start the next wave from remaining lines.
 * heldLineIndexes are the leftover lines to keep waiting; every other open line ships now.
 */
export async function fulfillHeldOutboundLines(input: {
  clientUserId: string;
  shipmentRequestId: string;
  heldLineIndexes?: number[];
}): Promise<void> {
  const ref = doc(db, `users/${input.clientUserId}/shipmentRequests`, input.shipmentRequestId);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("Shipment request not found.");
  const data = snap.data() as Record<string, unknown>;
  if (String(data.status ?? "").trim().toLowerCase() !== "confirmed") {
    throw new Error("Confirm the request before fulfilling held products.");
  }
  if (String(data.warehouseDispatchStatus ?? "").trim().toLowerCase() === "dispatched") {
    throw new Error("This order is already fully dispatched.");
  }
  if (!outboundWaveIsIdle(data)) {
    throw new Error("Finish or dispatch the current wave before changing held products.");
  }

  const current = outboundShipmentsFromData(data);
  const nextShipments =
    input.heldLineIndexes != null
      ? applyOutboundHoldSelection(current, input.heldLineIndexes)
      : releaseHeldOutboundLines(current);
  const openRemaining = nextShipments.filter((shipment) => outboundLineIsOpenRemaining(shipment));
  if (openRemaining.length === 0) {
    throw new Error("No remaining products are waiting on this request.");
  }
  const shipNowCount = openRemaining.filter((shipment) => !outboundLineIsHeld(shipment)).length;
  if (shipNowCount < 1) {
    throw new Error("Mark at least one remaining product as Ship now.");
  }

  await updateDoc(ref, {
    shipments: nextShipments,
    outboundPartialOpen: openRemaining.some((shipment) => outboundLineIsHeld(shipment)),
    warehousePickStatus: "ready",
    warehousePackStatus: "pending",
    warehouseDispatchStatus: "ready",
    warehouseCourierTracking: deleteField(),
    warehousePackCourierVerifiedAt: deleteField(),
    warehouseReadyToDispatchAt: deleteField(),
    warehousePackVerifiedKeys: deleteField(),
    warehousePackStockSnapshot: deleteField(),
    warehouseAdminInventoryOnlyFulfillment: deleteField(),
    updatedAt: serverTimestamp(),
  });
}
