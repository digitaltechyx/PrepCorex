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
  const carrier =
    entry.carrier?.trim() || detectCarrier(entry.trackingNumber) || null;
  const result = await fetchCarrierTracking({
    trackingNumber: entry.trackingNumber,
    carrier,
    clientUserId,
  });
  const now = trackingNow();
  const resolvedCarrier =
    carrier ||
    (result.provider === "gofo"
      ? "GOFO"
      : result.provider === "amazon"
        ? "Amazon Logistics"
        : detectCarrier(entry.trackingNumber));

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
