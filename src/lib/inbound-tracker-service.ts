import { Timestamp } from "firebase-admin/firestore";
import { getAdminDb, getAdminFieldValue } from "@/lib/firebase-admin";
import { detectCarrier } from "@/lib/carrier-detect";
import {
  INBOUND_TRACKER_COLLECTION,
  isInboundTrackerStale,
  normalizeTrackingNumber,
  inboundTrackerDocId,
} from "@/lib/inbound-tracker";
import { fetchCarrierTracking } from "@/lib/carrier-tracking-fetch";
import {
  parseTrackerLabelPhotos,
  TRACKER_LABEL_PHOTOS_MAX,
} from "@/lib/tracker-label-photos";
import type { InboundTrackerEntry, TrackerLabelPhoto } from "@/types";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";

function inboundTrackerCol(organizationId?: string | null) {
  const db = getAdminDb();
  if (organizationId && isWhiteLabelOrganizationId(organizationId)) {
    return db.collection("organizations").doc(organizationId).collection("inboundTracker");
  }
  return db.collection(INBOUND_TRACKER_COLLECTION);
}

function trackingNow(): Timestamp {
  return Timestamp.now();
}

function entryFromFirestore(id: string, raw: FirebaseFirestore.DocumentData): InboundTrackerEntry {
  return {
    id,
    trackingNumber: String(raw.trackingNumber || ""),
    carrier: raw.carrier != null ? String(raw.carrier) : null,
    addedAt: raw.addedAt as InboundTrackerEntry["addedAt"],
    addedVia:
      raw.addedVia === "scan" || raw.addedVia === "manual"
        ? raw.addedVia
        : "manual",
    addedBy: raw.addedBy != null ? String(raw.addedBy) : null,
    addedByName: raw.addedByName != null ? String(raw.addedByName) : null,
    baselineStatus: raw.baselineStatus != null ? String(raw.baselineStatus) : null,
    baselineStatusLabel: raw.baselineStatusLabel != null ? String(raw.baselineStatusLabel) : null,
    lastStatus: raw.lastStatus != null ? String(raw.lastStatus) : null,
    lastStatusLabel: raw.lastStatusLabel != null ? String(raw.lastStatusLabel) : null,
    lastStatusDetails: raw.lastStatusDetails != null ? String(raw.lastStatusDetails) : null,
    lastCheckedAt: raw.lastCheckedAt as InboundTrackerEntry["lastCheckedAt"],
    lastError: raw.lastError != null ? String(raw.lastError) : null,
    isDelivered: raw.isDelivered === true,
    isClosed: raw.isClosed === true,
    firstChangeNotifiedAt: raw.firstChangeNotifiedAt as InboundTrackerEntry["firstChangeNotifiedAt"],
    staleNotifiedAt: raw.staleNotifiedAt as InboundTrackerEntry["staleNotifiedAt"],
    pendingFirstChangeDigest: raw.pendingFirstChangeDigest === true,
    pendingFirstChangeFromLabel:
      raw.pendingFirstChangeFromLabel != null ? String(raw.pendingFirstChangeFromLabel) : null,
    pendingFirstChangeToLabel:
      raw.pendingFirstChangeToLabel != null ? String(raw.pendingFirstChangeToLabel) : null,
    labelPhotos: parseTrackerLabelPhotos(raw.labelPhotos),
  };
}

async function refreshOneEntry(entry: InboundTrackerEntry): Promise<InboundTrackerEntry> {
  if (entry.isClosed) return entry;

  const result = await fetchCarrierTracking({
    trackingNumber: entry.trackingNumber,
    carrier: entry.carrier || detectCarrier(entry.trackingNumber),
    // Admin inbound tracker is not client-scoped; Amazon TBA needs a client connection.
    clientUserId: null,
  });
  const now = trackingNow();

  if (!result.ok) {
    return {
      ...entry,
      lastCheckedAt: now,
      lastError: result.error || "Failed to refresh",
      lastStatusLabel: result.statusLabel || entry.lastStatusLabel || null,
      lastStatusDetails: result.statusDetails ?? entry.lastStatusDetails ?? null,
    };
  }

  const baselineStatus = entry.baselineStatus || result.status || "UNKNOWN";
  const baselineLabel = entry.baselineStatusLabel || result.statusLabel || "Unknown";

  return {
    ...entry,
    baselineStatus,
    baselineStatusLabel: baselineLabel,
    lastCheckedAt: now,
    lastStatus: result.status || null,
    lastStatusLabel: result.statusLabel || null,
    lastStatusDetails: result.statusDetails ?? null,
    lastError: result.isUnknown ? result.error || result.statusDetails || "Not found" : null,
    isDelivered: result.isDelivered === true,
    isClosed: result.isDelivered === true,
  };
}

function withoutUndefined<T extends Record<string, unknown>>(data: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

async function persistEntry(
  entry: InboundTrackerEntry,
  organizationId?: string | null
): Promise<void> {
  const FieldValue = getAdminFieldValue();
  const { id, ...rest } = entry;
  await inboundTrackerCol(organizationId)
    .doc(id)
    .set(
      withoutUndefined({ ...rest, updatedAt: FieldValue.serverTimestamp() }),
      { merge: true }
    );
}

export async function listInboundTrackerEntries(
  limit = 500,
  organizationId?: string | null
): Promise<InboundTrackerEntry[]> {
  const snap = await inboundTrackerCol(organizationId)
    .orderBy("addedAt", "desc")
    .limit(limit)
    .get();
  return snap.docs.map((doc: { id: string; data: () => FirebaseFirestore.DocumentData }) =>
    entryFromFirestore(doc.id, doc.data())
  );
}

export async function addInboundTrackerEntry(input: {
  trackingNumber: string;
  carrier?: string | null;
  addedBy: string;
  addedByName?: string | null;
  addedVia?: "scan" | "manual";
  organizationId?: string | null;
}): Promise<InboundTrackerEntry> {
  const tn = normalizeTrackingNumber(input.trackingNumber);
  if (!tn) throw new Error("Tracking number is required.");

  const id = inboundTrackerDocId(tn);
  const ref = inboundTrackerCol(input.organizationId).doc(id);
  const existing = await ref.get();
  if (existing.exists) {
    throw new Error("This tracking number is already on Inbound Tracker.");
  }

  const detected = detectCarrier(tn);
  const carrier = detected || input.carrier?.trim() || "Unknown";
  const now = trackingNow();

  let entry: InboundTrackerEntry = {
    id,
    trackingNumber: tn,
    carrier,
    addedAt: now,
    addedVia: input.addedVia === "scan" ? "scan" : "manual",
    addedBy: input.addedBy,
    addedByName: input.addedByName ?? null,
    isDelivered: false,
    isClosed: false,
  };

  entry = await refreshOneEntry(entry);
  entry = {
    ...entry,
    baselineStatus: entry.lastStatus ?? "UNKNOWN",
    baselineStatusLabel: entry.lastStatusLabel ?? "Unknown",
  };

  await persistEntry(entry, input.organizationId);
  return entry;
}

export async function refreshInboundTrackerEntry(
  id: string,
  organizationId?: string | null
): Promise<InboundTrackerEntry | null> {
  const snap = await inboundTrackerCol(organizationId).doc(id).get();
  if (!snap.exists) return null;
  const entry = entryFromFirestore(snap.id, snap.data()!);
  if (entry.isClosed) return entry;
  const updated = await refreshOneEntry(entry);
  await persistEntry(updated, organizationId);
  return updated;
}

export async function appendInboundTrackerLabelPhoto(input: {
  id: string;
  photo: TrackerLabelPhoto;
  organizationId?: string | null;
}): Promise<InboundTrackerEntry | null> {
  const FieldValue = getAdminFieldValue();
  const ref = inboundTrackerCol(input.organizationId).doc(input.id);
  const snap = await ref.get();
  if (!snap.exists) return null;

  const entry = entryFromFirestore(snap.id, snap.data()!);
  const existing = entry.labelPhotos || [];
  if (existing.length >= TRACKER_LABEL_PHOTOS_MAX) {
    throw new Error(`Maximum ${TRACKER_LABEL_PHOTOS_MAX} photos per tracking.`);
  }

  const url = String(input.photo.url || "").trim();
  if (!url.startsWith("https://")) {
    throw new Error("Invalid photo URL.");
  }

  const photo: TrackerLabelPhoto = {
    url,
    uploadedAt: input.photo.uploadedAt ?? trackingNow(),
    uploadedBy: input.photo.uploadedBy ?? null,
    uploadedByName: input.photo.uploadedByName ?? null,
  };

  const labelPhotos = [...existing, photo];
  await ref.set(
    { labelPhotos, updatedAt: FieldValue.serverTimestamp() },
    { merge: true }
  );
  return { ...entry, labelPhotos };
}

export async function deleteInboundTrackerEntry(
  id: string,
  organizationId?: string | null
): Promise<boolean> {
  const ref = inboundTrackerCol(organizationId).doc(id);
  const snap = await ref.get();
  if (!snap.exists) return false;
  await ref.delete();
  return true;
}

export async function refreshOpenInboundTrackerEntries(
  limit = 1000,
  organizationId?: string | null
): Promise<number> {
  const snap = await inboundTrackerCol(organizationId)
    .where("isClosed", "==", false)
    .limit(limit)
    .get();

  let count = 0;
  for (const doc of snap.docs) {
    const entry = entryFromFirestore(doc.id, doc.data());
    if (!isInboundTrackerStale(entry) && entry.lastCheckedAt) continue;
    const updated = await refreshOneEntry(entry);
    await persistEntry(updated, organizationId);
    count += 1;
  }
  return count;
}
