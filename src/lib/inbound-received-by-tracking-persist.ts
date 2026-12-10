import { doc, getDoc, getDocs, limit, query, updateDoc, where, collection } from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  mergeReceivedByTracking,
  normalizeReceivedByTracking,
} from "@/lib/inbound-received-by-tracking";
import type { InboundReceivedByTrackingEntry } from "@/types";

/** Merge this receive's tracking qty onto the request (and linked inventory if found). */
export async function mergeReceivedByTrackingOntoRequest(input: {
  clientUserId: string;
  requestId: string;
  delta: InboundReceivedByTrackingEntry[];
  inventoryItemId?: string | null;
}): Promise<InboundReceivedByTrackingEntry[]> {
  const delta = normalizeReceivedByTracking(input.delta);
  if (delta.length === 0) return [];

  const requestRef = doc(
    db,
    "users",
    input.clientUserId,
    "inventoryRequests",
    input.requestId
  );
  const snap = await getDoc(requestRef);
  if (!snap.exists()) throw new Error("Inbound request not found.");

  const prev = normalizeReceivedByTracking(
    (snap.data() as { receivedByTracking?: InboundReceivedByTrackingEntry[] }).receivedByTracking
  );
  const next = mergeReceivedByTracking(prev, delta);
  await updateDoc(requestRef, { receivedByTracking: next });

  const itemId = String(input.inventoryItemId || "").trim();
  if (itemId) {
    await updateDoc(doc(db, "users", input.clientUserId, "inventory", itemId), {
      receivedByTracking: next,
    }).catch(() => undefined);
  } else {
    await mirrorReceivedByTrackingToInventory({
      clientUserId: input.clientUserId,
      requestId: input.requestId,
      receivedByTracking: next,
    });
  }

  return next;
}

/** Replace the full breakdown (evidence “add/edit later”). */
export async function replaceReceivedByTrackingOnRequest(input: {
  clientUserId: string;
  requestId: string;
  entries: InboundReceivedByTrackingEntry[];
  inventoryItemId?: string | null;
}): Promise<InboundReceivedByTrackingEntry[]> {
  const next = normalizeReceivedByTracking(input.entries);
  const requestRef = doc(
    db,
    "users",
    input.clientUserId,
    "inventoryRequests",
    input.requestId
  );
  const snap = await getDoc(requestRef);
  if (!snap.exists()) throw new Error("Inbound request not found.");

  await updateDoc(requestRef, { receivedByTracking: next });

  const itemId = String(input.inventoryItemId || "").trim();
  if (itemId) {
    await updateDoc(doc(db, "users", input.clientUserId, "inventory", itemId), {
      receivedByTracking: next,
    }).catch(() => undefined);
  } else {
    await mirrorReceivedByTrackingToInventory({
      clientUserId: input.clientUserId,
      requestId: input.requestId,
      receivedByTracking: next,
    });
  }

  return next;
}

export async function loadReceivedByTrackingForEvidence(input: {
  clientUserId: string;
  requestId?: string | null;
  inventoryItemId?: string | null;
}): Promise<{
  receivedByTracking: InboundReceivedByTrackingEntry[];
  knownTrackings: string[];
  requestId: string | null;
  warehouseGoodReceivedQty: number | null;
}> {
  const requestId = String(input.requestId || "").trim();
  const itemId = String(input.inventoryItemId || "").trim();

  if (requestId) {
    const snap = await getDoc(
      doc(db, "users", input.clientUserId, "inventoryRequests", requestId)
    );
    if (snap.exists()) {
      const data = snap.data() as Record<string, unknown>;
      const trackings = Array.isArray(data.inboundTrackings)
        ? (data.inboundTrackings as Array<{ trackingNumber?: string }>)
            .map((t) => String(t.trackingNumber || "").trim())
            .filter(Boolean)
        : [];
      const legacy = String(data.trackingNumber || "").trim();
      if (legacy) trackings.push(legacy);
      return {
        receivedByTracking: normalizeReceivedByTracking(
          data.receivedByTracking as InboundReceivedByTrackingEntry[] | undefined
        ),
        knownTrackings: [...new Set(trackings)],
        requestId,
        warehouseGoodReceivedQty:
          data.warehouseGoodReceivedQty != null
            ? Math.max(0, Number(data.warehouseGoodReceivedQty) || 0)
            : null,
      };
    }
  }

  if (itemId) {
    const snap = await getDoc(doc(db, "users", input.clientUserId, "inventory", itemId));
    if (snap.exists()) {
      const data = snap.data() as Record<string, unknown>;
      const sourceRequestId = String(data.sourceRequestId || "").trim() || null;
      if (sourceRequestId) {
        return loadReceivedByTrackingForEvidence({
          clientUserId: input.clientUserId,
          requestId: sourceRequestId,
          inventoryItemId: itemId,
        });
      }
      const trackings = Array.isArray(data.inboundTrackings)
        ? (data.inboundTrackings as Array<{ trackingNumber?: string }>)
            .map((t) => String(t.trackingNumber || "").trim())
            .filter(Boolean)
        : [];
      return {
        receivedByTracking: normalizeReceivedByTracking(
          data.receivedByTracking as InboundReceivedByTrackingEntry[] | undefined
        ),
        knownTrackings: trackings,
        requestId: null,
        warehouseGoodReceivedQty: null,
      };
    }
  }

  return {
    receivedByTracking: [],
    knownTrackings: [],
    requestId: requestId || null,
    warehouseGoodReceivedQty: null,
  };
}

async function mirrorReceivedByTrackingToInventory(input: {
  clientUserId: string;
  requestId: string;
  receivedByTracking: InboundReceivedByTrackingEntry[];
}): Promise<void> {
  const q = query(
    collection(db, "users", input.clientUserId, "inventory"),
    where("sourceRequestId", "==", input.requestId),
    limit(5)
  );
  const snap = await getDocs(q);
  await Promise.all(
    snap.docs.map((d) =>
      updateDoc(d.ref, { receivedByTracking: input.receivedByTracking }).catch(() => undefined)
    )
  );
}
