import { Timestamp } from "firebase-admin/firestore";
import { getAdminDb } from "@/lib/firebase-admin";
import { detectCarrier } from "@/lib/carrier-detect";
import {
  isOutboundShipmentTrackingDelivered,
  isOutboundShipmentTrackingStale,
  resolveOutboundShipmentTrackings,
} from "@/lib/outbound-shipment-tracking";
import { fetchCarrierTracking } from "@/lib/carrier-tracking-fetch";
import type { OutboundShipmentTrackingEntry, OutboundShipmentTrackingEvent } from "@/types";

/** Cap docs scanned + Shippo calls per page-load refresh (Firebase/Shippo cost). */
const MAX_DOCS_PER_REFRESH = 80;
const MAX_SHIPPO_CALLS_PER_REFRESH = 25;

function trackingNow(): Timestamp {
  return Timestamp.now();
}

function entryFromFirestore(raw: unknown): OutboundShipmentTrackingEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const id = typeof o.id === "string" ? o.id : "";
  const trackingNumber = typeof o.trackingNumber === "string" ? o.trackingNumber : "";
  if (!id || !trackingNumber) return null;
  const historyRaw = Array.isArray(o.trackingHistory) ? o.trackingHistory : [];
  const trackingHistory: OutboundShipmentTrackingEvent[] = historyRaw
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

  return {
    id,
    trackingNumber,
    carrier: o.carrier != null ? String(o.carrier) : null,
    addedAt: o.addedAt as OutboundShipmentTrackingEntry["addedAt"],
    addedBy: o.addedBy != null ? String(o.addedBy) : null,
    lastStatus: o.lastStatus != null ? String(o.lastStatus) : null,
    lastStatusLabel: o.lastStatusLabel != null ? String(o.lastStatusLabel) : null,
    lastStatusDetails: o.lastStatusDetails != null ? String(o.lastStatusDetails) : null,
    lastCheckedAt: o.lastCheckedAt as OutboundShipmentTrackingEntry["lastCheckedAt"],
    lastError: o.lastError != null ? String(o.lastError) : null,
    ...(trackingHistory.length > 0 ? { trackingHistory } : {}),
  };
}

function parseTrackingsField(raw: unknown): OutboundShipmentTrackingEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.map(entryFromFirestore).filter((e): e is OutboundShipmentTrackingEntry => !!e);
}

function serializeTrackings(
  trackings: OutboundShipmentTrackingEntry[]
): OutboundShipmentTrackingEntry[] {
  return trackings.map((entry) => ({
    ...entry,
    addedAt: entry.addedAt ?? trackingNow(),
    lastCheckedAt: entry.lastCheckedAt ?? undefined,
  }));
}

async function refreshOneEntry(
  entry: OutboundShipmentTrackingEntry,
  clientUserId?: string
): Promise<OutboundShipmentTrackingEntry> {
  const detected = detectCarrier(entry.trackingNumber);
  // Format wins over a wrong saved label (UPS 1Z… was sometimes stored as USPS).
  const carrier = detected || entry.carrier?.trim() || null;
  let result = await fetchCarrierTracking({
    trackingNumber: entry.trackingNumber,
    carrier,
    clientUserId,
  });

  // If still not found and we used a non-detected label, retry with detected carrier.
  if (
    detected &&
    entry.carrier?.trim() &&
    detected.toLowerCase() !== entry.carrier.trim().toLowerCase() &&
    (result.isUnknown || (!result.ok && !result.history?.length))
  ) {
    const retry = await fetchCarrierTracking({
      trackingNumber: entry.trackingNumber,
      carrier: detected,
      clientUserId,
    });
    if (retry.ok && !retry.isUnknown) result = retry;
  }

  const now = trackingNow();
  const resolvedCarrier =
    detected ||
    carrier ||
    (result.provider === "gofo"
      ? "GOFO"
      : result.provider === "amazon"
        ? "Amazon Logistics"
        : null);

  if (!result.ok) {
    return {
      ...entry,
      carrier: resolvedCarrier,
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
    carrier: resolvedCarrier,
    lastCheckedAt: now,
    lastStatus: result.status || null,
    lastStatusLabel: result.statusLabel || null,
    lastStatusDetails: result.statusDetails ?? null,
    lastError: result.isUnknown ? result.error || result.statusDetails || "Not found" : null,
    trackingHistory: (result.history || []) as OutboundShipmentTrackingEvent[],
  };
}

function ensureSeededTrackings(
  data: Record<string, unknown>
): OutboundShipmentTrackingEntry[] {
  // Always go through resolve so concatenated multi-label strings split into separate entries.
  return resolveOutboundShipmentTrackings({
    outboundTrackings: parseTrackingsField(data.outboundTrackings),
    warehouseCourierTracking:
      data.warehouseCourierTracking != null ? String(data.warehouseCourierTracking) : null,
    trackingNumber: data.trackingNumber != null ? String(data.trackingNumber) : null,
    trackingCompany: data.trackingCompany != null ? String(data.trackingCompany) : null,
  });
}

async function refreshTrackingsList(
  trackings: OutboundShipmentTrackingEntry[],
  options: {
    force?: boolean;
    shippoBudget: { remaining: number };
    clientUserId?: string;
  }
): Promise<{ updated: OutboundShipmentTrackingEntry[]; didRefresh: boolean }> {
  if (trackings.length === 0) return { updated: [], didRefresh: false };
  const updated: OutboundShipmentTrackingEntry[] = [];
  let didRefresh = false;
  for (const entry of trackings) {
    if (isOutboundShipmentTrackingDelivered(entry)) {
      updated.push(entry);
      continue;
    }
    if (!options.force && !isOutboundShipmentTrackingStale(entry)) {
      updated.push(entry);
      continue;
    }
    if (options.shippoBudget.remaining <= 0) {
      updated.push(entry);
      continue;
    }
    options.shippoBudget.remaining -= 1;
    updated.push(await refreshOneEntry(entry, options.clientUserId));
    didRefresh = true;
  }
  return { updated, didRefresh };
}

async function persistIfNeeded(
  ref: { set: (data: Record<string, unknown>, opts: { merge: boolean }) => Promise<unknown> },
  data: Record<string, unknown>,
  updated: OutboundShipmentTrackingEntry[],
  didRefresh: boolean
): Promise<boolean> {
  const hadArray =
    Array.isArray(data.outboundTrackings) && data.outboundTrackings.length > 0;
  if (!didRefresh && hadArray) return false;
  await ref.set({ outboundTrackings: serializeTrackings(updated) }, { merge: true });
  return didRefresh;
}

/**
 * Refresh stale outbound carrier statuses for one client (recent shipped + dispatched requests).
 * Called on Shipped Orders page load (throttled). Returns count of docs with Shippo refresh.
 */
export async function refreshStaleOutboundShipmentTrackingsForUser(
  userId: string
): Promise<number> {
  const db = getAdminDb();
  let refreshedDocs = 0;
  let docsScanned = 0;
  const shippoBudget = { remaining: MAX_SHIPPO_CALLS_PER_REFRESH };

  // Prefer recent shipped rows (what the client table shows).
  let shippedSnap;
  try {
    shippedSnap = await db
      .collection(`users/${userId}/shipped`)
      .orderBy("date", "desc")
      .limit(MAX_DOCS_PER_REFRESH)
      .get();
  } catch {
    shippedSnap = await db
      .collection(`users/${userId}/shipped`)
      .limit(MAX_DOCS_PER_REFRESH)
      .get();
  }

  for (const docSnap of shippedSnap.docs) {
    if (docsScanned >= MAX_DOCS_PER_REFRESH) break;
    docsScanned += 1;
    const data = docSnap.data() as Record<string, unknown>;
    const seeded = ensureSeededTrackings(data);
    if (seeded.length === 0) continue;
    const storedCount = parseTrackingsField(data.outboundTrackings).length;
    const needsSplitRewrite = seeded.length !== storedCount;
    const needs = seeded.some((e) => isOutboundShipmentTrackingStale(e));
    if (!needs) {
      if (
        needsSplitRewrite ||
        !Array.isArray(data.outboundTrackings) ||
        data.outboundTrackings.length === 0
      ) {
        await docSnap.ref.set(
          { outboundTrackings: serializeTrackings(seeded) },
          { merge: true }
        );
      }
      continue;
    }
    const { updated, didRefresh } = await refreshTrackingsList(seeded, {
      force: false,
      shippoBudget,
      clientUserId: userId,
    });
    const wroteRefresh = await persistIfNeeded(
      docSnap.ref,
      data,
      updated,
      didRefresh || needsSplitRewrite
    );
    if (wroteRefresh) refreshedDocs += 1;
  }

  // Dispatched requests may have warehouseCourierTracking before/without a shipped mirror.
  let requestsSnap;
  try {
    requestsSnap = await db
      .collection(`users/${userId}/shipmentRequests`)
      .where("warehouseDispatchStatus", "==", "dispatched")
      .limit(MAX_DOCS_PER_REFRESH)
      .get();
  } catch {
    requestsSnap = await db
      .collection(`users/${userId}/shipmentRequests`)
      .limit(40)
      .get();
  }

  for (const docSnap of requestsSnap.docs) {
    if (docsScanned >= MAX_DOCS_PER_REFRESH * 2) break;
    docsScanned += 1;
    const data = docSnap.data() as Record<string, unknown>;
    const seeded = ensureSeededTrackings(data);
    if (seeded.length === 0) continue;
    const storedCount = parseTrackingsField(data.outboundTrackings).length;
    const needsSplitRewrite = seeded.length !== storedCount;
    const needs = seeded.some((e) => isOutboundShipmentTrackingStale(e));
    if (!needs) {
      if (
        needsSplitRewrite ||
        !Array.isArray(data.outboundTrackings) ||
        data.outboundTrackings.length === 0
      ) {
        await docSnap.ref.set(
          { outboundTrackings: serializeTrackings(seeded) },
          { merge: true }
        );
      }
      continue;
    }
    const { updated, didRefresh } = await refreshTrackingsList(seeded, {
      force: false,
      shippoBudget,
      clientUserId: userId,
    });
    const wroteRefresh = await persistIfNeeded(
      docSnap.ref,
      data,
      updated,
      didRefresh || needsSplitRewrite
    );
    if (wroteRefresh) refreshedDocs += 1;
  }

  return refreshedDocs;
}

function timestampForClient(
  value: unknown
): { seconds: number; nanoseconds: number } | string | undefined {
  if (!value) return undefined;
  if (typeof value === "string") return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object" && value !== null) {
    const o = value as {
      seconds?: number;
      nanoseconds?: number;
      _seconds?: number;
      _nanoseconds?: number;
      toMillis?: () => number;
    };
    if (typeof o.toMillis === "function") {
      const ms = o.toMillis();
      return {
        seconds: Math.floor(ms / 1000),
        nanoseconds: (ms % 1000) * 1e6,
      };
    }
    const seconds = Number(o.seconds ?? o._seconds);
    if (Number.isFinite(seconds)) {
      return {
        seconds,
        nanoseconds: Number(o.nanoseconds ?? o._nanoseconds ?? 0) || 0,
      };
    }
  }
  return undefined;
}

function trackingsForClient(
  trackings: OutboundShipmentTrackingEntry[]
): OutboundShipmentTrackingEntry[] {
  return trackings.map((entry) => ({
    ...entry,
    addedAt: timestampForClient(entry.addedAt) as OutboundShipmentTrackingEntry["addedAt"],
    lastCheckedAt: timestampForClient(entry.lastCheckedAt) as OutboundShipmentTrackingEntry["lastCheckedAt"],
  }));
}

/**
 * Force-refresh Shippo status for one shipped doc and/or shipment request.
 * Used by the Outbound tracking dialog Refresh button (bypasses stale throttle).
 */
export async function refreshOutboundShipmentTrackingsForShipment(input: {
  userId: string;
  shippedId?: string | null;
  shipmentRequestId?: string | null;
}): Promise<OutboundShipmentTrackingEntry[]> {
  const userId = String(input.userId || "").trim();
  const shippedId = String(input.shippedId || "").trim();
  const shipmentRequestId = String(input.shipmentRequestId || "").trim();
  if (!userId || (!shippedId && !shipmentRequestId)) {
    throw new Error("userId and shippedId or shipmentRequestId are required");
  }

  const db = getAdminDb();
  const shippoBudget = { remaining: MAX_SHIPPO_CALLS_PER_REFRESH };
  let latest: OutboundShipmentTrackingEntry[] = [];

  const refreshRef = async (
    collection: "shipped" | "shipmentRequests",
    docId: string
  ) => {
    const ref = db.collection(`users/${userId}/${collection}`).doc(docId);
    const snap = await ref.get();
    if (!snap.exists) return;
    const data = (snap.data() || {}) as Record<string, unknown>;
    const seeded = ensureSeededTrackings(data);
    if (seeded.length === 0) {
      latest = [];
      return;
    }
    const { updated, didRefresh } = await refreshTrackingsList(seeded, {
      force: true,
      shippoBudget,
      clientUserId: userId,
    });
    await persistIfNeeded(ref, data, updated, didRefresh || true);
    latest = updated;
  };

  if (shippedId) {
    await refreshRef("shipped", shippedId);
  }
  if (shipmentRequestId) {
    await refreshRef("shipmentRequests", shipmentRequestId);
  }

  return trackingsForClient(latest);
}
