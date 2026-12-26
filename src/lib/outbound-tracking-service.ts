import { Timestamp } from "firebase-admin/firestore";
import { getAdminDb, getAdminFieldValue } from "@/lib/firebase-admin";
import { detectCarrier } from "@/lib/carrier-detect";
import {
  OUTBOUND_TRACKING_COLLECTION,
  OUTBOUND_TRACKING_STALE_MS,
  isOutboundTrackingStale,
  normalizeTrackingNumber,
  outboundTrackerDocId,
} from "@/lib/outbound-tracking";
import { fetchCarrierTracking } from "@/lib/carrier-tracking-fetch";
import {
  parseTrackerLabelPhotos,
  TRACKER_LABEL_PHOTOS_MAX,
} from "@/lib/tracker-label-photos";
import type { OutboundTrackerEntry, TrackerLabelPhoto } from "@/types";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";

function outboundTrackerCol(organizationId?: string | null) {
  const db = getAdminDb();
  if (organizationId && isWhiteLabelOrganizationId(organizationId)) {
    return db.collection("organizations").doc(organizationId).collection("outboundTracker");
  }
  return db.collection(OUTBOUND_TRACKING_COLLECTION);
}

function trackingNow(): Timestamp {
  return Timestamp.now();
}

function entryFromFirestore(id: string, raw: FirebaseFirestore.DocumentData): OutboundTrackerEntry {
  return {
    id,
    trackingNumber: String(raw.trackingNumber || ""),
    carrier: raw.carrier != null ? String(raw.carrier) : null,
    addedAt: raw.addedAt as OutboundTrackerEntry["addedAt"],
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
    lastCheckedAt: raw.lastCheckedAt as OutboundTrackerEntry["lastCheckedAt"],
    lastError: raw.lastError != null ? String(raw.lastError) : null,
    isDelivered: raw.isDelivered === true,
    isClosed: raw.isClosed === true,
    firstChangeNotifiedAt: raw.firstChangeNotifiedAt as OutboundTrackerEntry["firstChangeNotifiedAt"],
    staleNotifiedAt: raw.staleNotifiedAt as OutboundTrackerEntry["staleNotifiedAt"],
    pendingFirstChangeDigest: raw.pendingFirstChangeDigest === true,
    pendingFirstChangeFromLabel:
      raw.pendingFirstChangeFromLabel != null ? String(raw.pendingFirstChangeFromLabel) : null,
    pendingFirstChangeToLabel:
      raw.pendingFirstChangeToLabel != null ? String(raw.pendingFirstChangeToLabel) : null,
    labelPhotos: parseTrackerLabelPhotos(raw.labelPhotos),
  };
}

async function refreshOneEntry(entry: OutboundTrackerEntry): Promise<OutboundTrackerEntry> {
  if (entry.isClosed) return entry;

  const result = await fetchCarrierTracking({
    trackingNumber: entry.trackingNumber,
    carrier: entry.carrier || detectCarrier(entry.trackingNumber),
    // Admin outbound tracker is not client-scoped; Amazon TBA needs a client connection.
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

  let updated: OutboundTrackerEntry = {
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

  const statusChanged =
    !result.isUnknown &&
    baselineStatus !== (result.status || baselineStatus) &&
    baselineLabel !== (result.statusLabel || baselineLabel);

  if (statusChanged && !entry.firstChangeNotifiedAt && !entry.pendingFirstChangeDigest) {
    updated = {
      ...updated,
      pendingFirstChangeDigest: true,
      pendingFirstChangeFromLabel: baselineLabel,
      pendingFirstChangeToLabel: result.statusLabel || baselineLabel,
    };
  }

  return updated;
}

function withoutUndefined<T extends Record<string, unknown>>(data: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

async function persistEntry(
  entry: OutboundTrackerEntry,
  organizationId?: string | null
): Promise<void> {
  const FieldValue = getAdminFieldValue();
  const { id, ...rest } = entry;
  await outboundTrackerCol(organizationId)
    .doc(id)
    .set(
      withoutUndefined({ ...rest, updatedAt: FieldValue.serverTimestamp() }),
      { merge: true }
    );
}

export async function listOutboundTrackerEntries(
  limit = 500,
  organizationId?: string | null
): Promise<OutboundTrackerEntry[]> {
  const snap = await outboundTrackerCol(organizationId)
    .orderBy("addedAt", "desc")
    .limit(limit)
    .get();
  return snap.docs.map((doc: { id: string; data: () => FirebaseFirestore.DocumentData }) =>
    entryFromFirestore(doc.id, doc.data())
  );
}

export async function addOutboundTrackerEntry(input: {
  trackingNumber: string;
  carrier?: string | null;
  addedBy: string;
  addedByName?: string | null;
  addedVia?: "scan" | "manual";
  organizationId?: string | null;
}): Promise<OutboundTrackerEntry> {
  const tn = normalizeTrackingNumber(input.trackingNumber);
  if (!tn) throw new Error("Tracking number is required.");

  const id = outboundTrackerDocId(tn);
  const ref = outboundTrackerCol(input.organizationId).doc(id);
  const existing = await ref.get();
  if (existing.exists) {
    throw new Error("This tracking number is already on Outbound Tracker.");
  }

  const detected = detectCarrier(tn);
  const carrier = detected || input.carrier?.trim() || "Unknown";
  const now = trackingNow();

  let entry: OutboundTrackerEntry = {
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
    pendingFirstChangeDigest: false,
  };

  await persistEntry(entry, input.organizationId);
  return entry;
}

export async function refreshOutboundTrackerEntry(
  id: string,
  organizationId?: string | null
): Promise<OutboundTrackerEntry | null> {
  const snap = await outboundTrackerCol(organizationId).doc(id).get();
  if (!snap.exists) return null;
  const entry = entryFromFirestore(snap.id, snap.data()!);
  if (entry.isClosed) return entry;
  const updated = await refreshOneEntry(entry);
  await persistEntry(updated, organizationId);
  return updated;
}

export async function appendOutboundTrackerLabelPhoto(input: {
  id: string;
  photo: TrackerLabelPhoto;
  organizationId?: string | null;
}): Promise<OutboundTrackerEntry | null> {
  const FieldValue = getAdminFieldValue();
  const ref = outboundTrackerCol(input.organizationId).doc(input.id);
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

export async function deleteOutboundTrackerEntry(
  id: string,
  organizationId?: string | null
): Promise<boolean> {
  const ref = outboundTrackerCol(organizationId).doc(id);
  const snap = await ref.get();
  if (!snap.exists) return false;
  await ref.delete();
  return true;
}

export async function refreshOpenOutboundTrackerEntries(
  limit = 1000,
  organizationId?: string | null
): Promise<number> {
  const snap = await outboundTrackerCol(organizationId)
    .where("isClosed", "==", false)
    .limit(limit)
    .get();

  let count = 0;
  for (const doc of snap.docs) {
    const entry = entryFromFirestore(doc.id, doc.data());
    if (!isOutboundTrackingStale(entry) && entry.lastCheckedAt) continue;
    const updated = await refreshOneEntry(entry);
    await persistEntry(updated, organizationId);
    count += 1;
  }
  return count;
}

export type OutboundDigestFirstChange = {
  id: string;
  trackingNumber: string;
  fromLabel: string;
  toLabel: string;
  addedAt: OutboundTrackerEntry["addedAt"];
};

export type OutboundDigestStale = {
  id: string;
  trackingNumber: string;
  statusLabel: string;
  addedAt: OutboundTrackerEntry["addedAt"];
};

export async function collectAndMarkOutboundDigestItems(): Promise<{
  firstChanges: OutboundDigestFirstChange[];
  stale: OutboundDigestStale[];
}> {
  const db = getAdminDb();
  const now = Date.now();
  const snap = await db.collection(OUTBOUND_TRACKING_COLLECTION).get();

  const firstChanges: OutboundDigestFirstChange[] = [];
  const stale: OutboundDigestStale[] = [];

  for (const doc of snap.docs) {
    const entry = entryFromFirestore(doc.id, doc.data());
    let patch: Partial<OutboundTrackerEntry> | null = null;

    if (entry.pendingFirstChangeDigest && !entry.firstChangeNotifiedAt) {
      firstChanges.push({
        id: entry.id,
        trackingNumber: entry.trackingNumber,
        fromLabel: entry.pendingFirstChangeFromLabel || entry.baselineStatusLabel || "Unknown",
        toLabel: entry.pendingFirstChangeToLabel || entry.lastStatusLabel || "Unknown",
        addedAt: entry.addedAt,
      });
      patch = {
        ...(patch || {}),
        firstChangeNotifiedAt: trackingNow(),
        pendingFirstChangeDigest: false,
        pendingFirstChangeFromLabel: null,
        pendingFirstChangeToLabel: null,
      };
    }

    const addedMs = entry.addedAt
      ? typeof entry.addedAt === "object" && "seconds" in entry.addedAt
        ? entry.addedAt.seconds * 1000
        : new Date(entry.addedAt as string).getTime()
      : null;

    const unchanged =
      (entry.baselineStatus || "") === (entry.lastStatus || "") &&
      (entry.baselineStatusLabel || "") === (entry.lastStatusLabel || "");

    if (
      addedMs &&
      now - addedMs >= OUTBOUND_TRACKING_STALE_MS &&
      unchanged &&
      !entry.staleNotifiedAt &&
      !entry.isClosed
    ) {
      stale.push({
        id: entry.id,
        trackingNumber: entry.trackingNumber,
        statusLabel: entry.lastStatusLabel || entry.baselineStatusLabel || "Unknown",
        addedAt: entry.addedAt,
      });
      patch = { ...(patch || {}), staleNotifiedAt: trackingNow() };
    }

    if (patch) {
      await persistEntry({ ...entry, ...patch });
    }
  }

  return { firstChanges, stale };
}

export async function runOutboundTrackerDailyDigest(): Promise<{
  refreshed: number;
  firstChanges: number;
  stale: number;
  emailSent: boolean;
}> {
  const refreshed = await refreshOpenOutboundTrackerEntries(500);
  const { firstChanges, stale } = await collectAndMarkOutboundDigestItems();

  let emailSent = false;
  if (firstChanges.length > 0 || stale.length > 0) {
    const { sendOutboundTrackerDigestEmail } = await import("@/lib/outbound-tracking-digest-email");
    await sendOutboundTrackerDigestEmail({ firstChanges, stale });
    emailSent = true;
  }

  return {
    refreshed,
    firstChanges: firstChanges.length,
    stale: stale.length,
    emailSent,
  };
}
