import { Timestamp } from "firebase-admin/firestore";
import { getAdminDb, getAdminFieldValue } from "@/lib/firebase-admin";
import { detectCarrier, extractAllTrackingNumbers } from "@/lib/carrier-detect";
import { INBOUND_TRACKING_REFRESH_MS, isInboundTrackingDelivered, isInboundTrackingStale } from "@/lib/inbound-tracking";
import { fetchCarrierTracking } from "@/lib/carrier-tracking-fetch";
import type {
  InboundTrackingEntry,
  InventoryRequest,
  OutboundShipmentTrackingEvent,
} from "@/types";

const INDEX_COLLECTION = "inboundTrackingIndex";

/** Firestore rejects FieldValue.serverTimestamp() inside array elements. */
function trackingNow(): Timestamp {
  return Timestamp.now();
}

function serializeTrackingsForFirestore(
  trackings: InboundTrackingEntry[]
): InboundTrackingEntry[] {
  return trackings.map((entry) => ({
    ...entry,
    addedAt: entry.addedAt ?? trackingNow(),
    lastCheckedAt: entry.lastCheckedAt ?? undefined,
  }));
}

function indexDocId(userId: string, requestId: string, entryId: string) {
  return `${userId}__${requestId}__${entryId}`;
}

function parseTrackingHistory(raw: unknown): OutboundShipmentTrackingEvent[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((row) => {
      if (!row || typeof row !== "object") return null;
      const r = row as Record<string, unknown>;
      return {
        status: r.status != null ? String(r.status) : null,
        statusLabel: r.statusLabel != null ? String(r.statusLabel) : null,
        statusDetails: r.statusDetails != null ? String(r.statusDetails) : null,
        statusDate: r.statusDate != null ? String(r.statusDate) : null,
        location: r.location != null ? String(r.location) : null,
      } satisfies OutboundShipmentTrackingEvent;
    })
    .filter((e): e is OutboundShipmentTrackingEvent => !!e);
}

function entryFromFirestore(raw: unknown): InboundTrackingEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id : "";
  const trackingNumber = typeof o.trackingNumber === "string" ? o.trackingNumber : "";
  if (!id || !trackingNumber) return null;
  const trackingHistory = parseTrackingHistory(o.trackingHistory);
  return {
    id,
    trackingNumber,
    carrier: o.carrier != null ? String(o.carrier) : null,
    addedAt: o.addedAt as InboundTrackingEntry["addedAt"],
    addedBy: o.addedBy != null ? String(o.addedBy) : null,
    lastStatus: o.lastStatus != null ? String(o.lastStatus) : null,
    lastStatusLabel: o.lastStatusLabel != null ? String(o.lastStatusLabel) : null,
    lastStatusDetails: o.lastStatusDetails != null ? String(o.lastStatusDetails) : null,
    lastCheckedAt: o.lastCheckedAt as InboundTrackingEntry["lastCheckedAt"],
    lastError: o.lastError != null ? String(o.lastError) : null,
    ...(trackingHistory.length > 0 ? { trackingHistory } : {}),
  };
}

function parseTrackingsField(raw: unknown): InboundTrackingEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(entryFromFirestore).filter((e): e is InboundTrackingEntry => !!e);
}

async function findInventoryBySourceRequestId(userId: string, requestId: string) {
  const db = getAdminDb();
  const snap = await db
    .collection(`users/${userId}/inventory`)
    .where("sourceRequestId", "==", requestId)
    .limit(1)
    .get();
  if (snap.empty) return null;
  return { id: snap.docs[0].id, ref: snap.docs[0].ref };
}

async function upsertIndexDoc(
  userId: string,
  requestId: string,
  entry: InboundTrackingEntry
) {
  const db = getAdminDb();
  const FieldValue = getAdminFieldValue();
  await db.collection(INDEX_COLLECTION).doc(indexDocId(userId, requestId, entry.id)).set(
    {
      userId,
      requestId,
      entryId: entry.id,
      trackingNumber: entry.trackingNumber,
      carrier: entry.carrier ?? null,
      lastCheckedAt: entry.lastCheckedAt ?? trackingNow(),
      lastStatus: entry.lastStatus ?? null,
      lastStatusLabel: entry.lastStatusLabel ?? null,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
}

async function persistTrackings(
  userId: string,
  requestId: string,
  trackings: InboundTrackingEntry[]
) {
  const db = getAdminDb();
  const FieldValue = getAdminFieldValue();
  const serialized = serializeTrackingsForFirestore(trackings);
  const requestRef = db.doc(`users/${userId}/inventoryRequests/${requestId}`);
  await requestRef.set({ inboundTrackings: serialized }, { merge: true });

  const inv = await findInventoryBySourceRequestId(userId, requestId);
  if (inv) {
    await inv.ref.set({ inboundTrackings: serialized }, { merge: true });
  }

  for (const entry of serialized) {
    await upsertIndexDoc(userId, requestId, entry);
  }
}

export async function refreshOneInboundTrackingEntry(
  entry: InboundTrackingEntry,
  clientUserId?: string
): Promise<InboundTrackingEntry> {
  const detected = detectCarrier(entry.trackingNumber);
  const carrier = detected || entry.carrier?.trim() || null;
  const result = await fetchCarrierTracking({
    trackingNumber: entry.trackingNumber,
    carrier,
    clientUserId,
  });
  const now = trackingNow();

  if (!result.ok) {
    return {
      ...entry,
      carrier: carrier || entry.carrier,
      lastCheckedAt: now,
      lastError: result.error || "Failed to refresh",
      lastStatusLabel: result.statusLabel || entry.lastStatusLabel || null,
      lastStatusDetails: result.statusDetails ?? entry.lastStatusDetails ?? null,
      ...(result.history?.length
        ? { trackingHistory: result.history as OutboundShipmentTrackingEvent[] }
        : {}),
    };
  }

  return {
    ...entry,
    carrier: carrier || entry.carrier,
    lastCheckedAt: now,
    lastStatus: result.status || null,
    lastStatusLabel: result.statusLabel || null,
    lastStatusDetails: result.statusDetails ?? null,
    lastError: result.isUnknown ? result.error || result.statusDetails || "Not found" : null,
    trackingHistory: (result.history || []) as OutboundShipmentTrackingEvent[],
  };
}

async function deleteIndexDocsForEntries(
  userId: string,
  requestId: string,
  entries: InboundTrackingEntry[]
) {
  const db = getAdminDb();
  await Promise.all(
    entries.map((entry) =>
      db.collection(INDEX_COLLECTION).doc(indexDocId(userId, requestId, entry.id)).delete()
    )
  );
}

async function buildFreshEntries(input: {
  numbers: string[];
  carrier?: string | null;
  addedBy: string;
  userId: string;
}): Promise<InboundTrackingEntry[]> {
  const out: InboundTrackingEntry[] = [];
  for (const tn of input.numbers) {
    const detected = detectCarrier(tn);
    const carrier = input.carrier?.trim() || detected || "USPS";
    const entryId = `trk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    let entry: InboundTrackingEntry = {
      id: entryId,
      trackingNumber: tn,
      carrier,
      addedAt: trackingNow(),
      addedBy: input.addedBy,
    };
    entry = await refreshOneInboundTrackingEntry(entry, input.userId);
    out.push(entry);
  }
  return out;
}

export async function addInboundTracking(input: {
  userId: string;
  requestId: string;
  trackingNumber: string;
  carrier?: string | null;
  addedBy: string;
  /** `merge` keeps existing numbers; `replace` overwrites the list. */
  mode?: "merge" | "replace";
}): Promise<InboundTrackingEntry[]> {
  const db = getAdminDb();
  const requestRef = db.doc(`users/${input.userId}/inventoryRequests/${input.requestId}`);
  const snap = await requestRef.get();
  if (!snap.exists) throw new Error("Inventory request not found.");

  const data = snap.data() as InventoryRequest;
  const status = data.status;
  if (status !== "pending" && status !== "approved") {
    throw new Error("Tracking can only be added for pending or approved requests.");
  }

  const numbers = extractAllTrackingNumbers(input.trackingNumber);
  if (numbers.length === 0) throw new Error("Tracking number is required.");

  const mode = input.mode === "replace" ? "replace" : "merge";
  const existing = parseTrackingsField((data as { inboundTrackings?: unknown }).inboundTrackings);

  if (mode === "replace") {
    const next = await buildFreshEntries({
      numbers,
      carrier: input.carrier,
      addedBy: input.addedBy,
      userId: input.userId,
    });
    const removed = existing.filter(
      (e) => !next.some((n) => n.trackingNumber.toLowerCase() === e.trackingNumber.toLowerCase())
    );
    if (removed.length > 0) {
      await deleteIndexDocsForEntries(input.userId, input.requestId, removed);
    }
    await persistTrackings(input.userId, input.requestId, next);
    return next;
  }

  const existingLower = new Set(
    existing.map((e) => e.trackingNumber.toLowerCase())
  );
  const toAdd = numbers.filter((tn) => !existingLower.has(tn.toLowerCase()));
  if (toAdd.length === 0) {
    throw new Error(
      numbers.length === 1
        ? "This tracking number is already on the request."
        : "All of these tracking numbers are already on the request."
    );
  }

  const fresh = await buildFreshEntries({
    numbers: toAdd,
    carrier: input.carrier,
    addedBy: input.addedBy,
    userId: input.userId,
  });
  const trackings = [...existing, ...fresh];
  await persistTrackings(input.userId, input.requestId, trackings);
  return trackings;
}

export async function refreshInboundTrackingsForRequest(
  userId: string,
  requestId: string,
  options?: { force?: boolean }
): Promise<InboundTrackingEntry[]> {
  const db = getAdminDb();
  const requestRef = db.doc(`users/${userId}/inventoryRequests/${requestId}`);
  const snap = await requestRef.get();
  if (!snap.exists) return [];

  const trackings = parseTrackingsField(snap.data()?.inboundTrackings);
  if (trackings.length === 0) return [];

  const updated: InboundTrackingEntry[] = [];
  for (const entry of trackings) {
    // Skip delivered on scheduled refresh (cost); force still refreshes so full trail can load.
    if (!options?.force && isInboundTrackingDelivered(entry)) {
      updated.push(entry);
      continue;
    }
    if (!options?.force && !isInboundTrackingStale(entry)) {
      updated.push(entry);
      continue;
    }
    updated.push(await refreshOneInboundTrackingEntry(entry, userId));
  }

  await persistTrackings(userId, requestId, updated);
  return updated;
}

export async function refreshStaleInboundTrackingsForUser(userId: string): Promise<number> {
  const db = getAdminDb();
  const requestsSnap = await db
    .collection(`users/${userId}/inventoryRequests`)
    .where("status", "in", ["pending", "approved"])
    .get();
  let refreshed = 0;

  for (const doc of requestsSnap.docs) {
    const trackings = parseTrackingsField(doc.data().inboundTrackings);
    if (trackings.length === 0) continue;
    const needs = trackings.some((e) => isInboundTrackingStale(e));
    if (!needs) continue;
    await refreshInboundTrackingsForRequest(userId, doc.id, { force: false });
    refreshed += 1;
  }

  return refreshed;
}

/** Cron: refresh open (not delivered) index entries older than the refresh interval. */
export async function refreshStaleInboundTrackingIndex(limit = 1000): Promise<number> {
  const db = getAdminDb();
  const cutoff = Date.now() - INBOUND_TRACKING_REFRESH_MS;
  const cutoffDate = new Date(cutoff);

  const snap = await db
    .collection(INDEX_COLLECTION)
    .where("lastCheckedAt", "<", cutoffDate)
    .limit(limit)
    .get();

  let count = 0;
  const seenRequests = new Set<string>();

  for (const doc of snap.docs) {
    const data = doc.data();
    const statusLabel = String(data.lastStatusLabel || "").toLowerCase();
    const status = String(data.lastStatus || "").toLowerCase();
    if (statusLabel === "delivered" || status.includes("delivered")) continue;

    const userId = String(data.userId || "");
    const requestId = String(data.requestId || "");
    if (!userId || !requestId) continue;
    const key = `${userId}__${requestId}`;
    if (seenRequests.has(key)) continue;
    seenRequests.add(key);
    await refreshInboundTrackingsForRequest(userId, requestId, { force: false });
    count += 1;
  }

  // Also pick up entries never checked (missing lastCheckedAt) — full scan capped
  if (count < limit) {
    const allSnap = await db.collection(INDEX_COLLECTION).limit(1000).get();
    for (const doc of allSnap.docs) {
      if (count >= limit) break;
      const data = doc.data();
      if (data.lastCheckedAt) continue;
      const statusLabel = String(data.lastStatusLabel || "").toLowerCase();
      const status = String(data.lastStatus || "").toLowerCase();
      if (statusLabel === "delivered" || status.includes("delivered")) continue;
      const userId = String(data.userId || "");
      const requestId = String(data.requestId || "");
      if (!userId || !requestId) continue;
      const key = `${userId}__${requestId}`;
      if (seenRequests.has(key)) continue;
      seenRequests.add(key);
      await refreshInboundTrackingsForRequest(userId, requestId, { force: true });
      count += 1;
    }
  }

  return count;
}
