import { detectCarrier, extractAllTrackingNumbers } from "@/lib/carrier-detect";
import type { OutboundShipmentTrackingEntry } from "@/types";

/** Re-fetch carrier status when older than this (match inbound testing interval). */
export const OUTBOUND_SHIPMENT_TRACKING_REFRESH_MS = 1 * 60 * 1000;

type TrackingSource = {
  outboundTrackings?: OutboundShipmentTrackingEntry[] | null;
  trackingNumber?: string | null;
  trackingCompany?: string | null;
  warehouseCourierTracking?: string | null;
  carrier?: string | null;
};

function entryIdForTracking(trackingNumber: string, prefix = "trk"): string {
  const safe = trackingNumber.replace(/\W+/g, "").slice(0, 24) || "trk";
  return `${prefix}_${safe}`;
}

/** Expand one entry whose trackingNumber is actually multiple labels stuck together. */
export function expandOutboundShipmentTrackingEntry(
  entry: OutboundShipmentTrackingEntry
): OutboundShipmentTrackingEntry[] {
  const parts = extractAllTrackingNumbers(entry.trackingNumber);
  if (parts.length <= 1) {
    const only = parts[0] || String(entry.trackingNumber || "").trim();
    if (!only) return [];
    return [
      {
        ...entry,
        trackingNumber: only,
        carrier: entry.carrier || detectCarrier(only) || null,
      },
    ];
  }

  // Split → each number needs its own Shippo check (clear stale combined status).
  return parts.map((tn) => ({
    id: entryIdForTracking(tn, entry.id || "trk"),
    trackingNumber: tn,
    carrier: detectCarrier(tn) || entry.carrier || null,
    addedAt: entry.addedAt,
    addedBy: entry.addedBy,
  }));
}

/**
 * Prefer outboundTrackings[]; fall back to warehouse / marketplace flat tracking fields.
 * Always expands concatenated multi-label strings into separate entries.
 */
export function resolveOutboundShipmentTrackings(
  data: TrackingSource | null | undefined
): OutboundShipmentTrackingEntry[] {
  if (!data) return [];

  const byTn = new Map<string, OutboundShipmentTrackingEntry>();
  const absorb = (entry: OutboundShipmentTrackingEntry) => {
    for (const row of expandOutboundShipmentTrackingEntry(entry)) {
      const key = String(row.trackingNumber || "").trim().toUpperCase();
      if (!key) continue;
      const detected = detectCarrier(row.trackingNumber);
      const normalized: OutboundShipmentTrackingEntry = detected
        ? { ...row, carrier: detected }
        : row;
      const prev = byTn.get(key);
      if (!prev) {
        byTn.set(key, normalized);
        continue;
      }
      const prevScore =
        (prev.trackingHistory?.length ? 2 : 0) +
        (prev.lastStatusLabel || prev.lastStatus ? 1 : 0);
      const nextScore =
        (normalized.trackingHistory?.length ? 2 : 0) +
        (normalized.lastStatusLabel || normalized.lastStatus ? 1 : 0);
      // Keep richer status/history, but always correct carrier from number format.
      const winner = nextScore >= prevScore ? normalized : prev;
      byTn.set(
        key,
        detected ? { ...winner, carrier: detected } : winner
      );
    }
  };

  if (Array.isArray(data.outboundTrackings) && data.outboundTrackings.length > 0) {
    for (const entry of data.outboundTrackings) absorb(entry);
  }

  const flatRaw = String(
    data.warehouseCourierTracking || data.trackingNumber || ""
  ).trim();
  if (flatRaw) {
    const carrier =
      String(data.trackingCompany || data.carrier || "").trim() || null;
    const parts = extractAllTrackingNumbers(flatRaw);
    if (parts.length === 0) {
      absorb({
        id: entryIdForTracking(flatRaw, "legacy"),
        trackingNumber: flatRaw,
        carrier,
      });
    } else {
      for (const tn of parts) {
        absorb({
          id: entryIdForTracking(tn, "legacy"),
          trackingNumber: tn,
          carrier: detectCarrier(tn) || carrier,
        });
      }
    }
  }

  return Array.from(byTn.values());
}

export function toOutboundTrackingMillis(value: unknown): number | null {
  if (!value) return null;
  if (typeof value === "string") {
    const t = new Date(value).getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value === "object" && value !== null) {
    const o = value as { seconds?: number; _seconds?: number };
    if ("seconds" in o || "_seconds" in o) {
      const sec = Number(o.seconds ?? o._seconds);
      return Number.isFinite(sec) ? sec * 1000 : null;
    }
  }
  if (value instanceof Date) return value.getTime();
  return null;
}

export function isOutboundShipmentTrackingDelivered(
  entry: Pick<OutboundShipmentTrackingEntry, "lastStatus" | "lastStatusLabel">
): boolean {
  const status = String(entry.lastStatus || "").toLowerCase();
  const label = String(entry.lastStatusLabel || "").toLowerCase();
  return status.includes("delivered") || label === "delivered";
}

export function isOutboundShipmentTrackingStale(
  entry: Pick<
    OutboundShipmentTrackingEntry,
    "lastCheckedAt" | "lastStatus" | "lastStatusLabel"
  >,
  now = Date.now()
): boolean {
  if (isOutboundShipmentTrackingDelivered(entry)) return false;
  const checked = toOutboundTrackingMillis(entry.lastCheckedAt);
  if (!checked) return true;
  return now - checked >= OUTBOUND_SHIPMENT_TRACKING_REFRESH_MS;
}

export function summarizeOutboundShipmentTrackings(
  entries: OutboundShipmentTrackingEntry[] | undefined | null
): {
  label: string;
  variant: "none" | "pending" | "transit" | "delivered" | "error" | "unknown";
  entry?: OutboundShipmentTrackingEntry;
} {
  if (!entries || entries.length === 0) {
    return { label: "No tracking", variant: "none" };
  }

  const list = entries;
  if (list.length > 1) {
    const anyError = list.some((e) => Boolean(e.lastError));
    const allDelivered = list.every((e) => isOutboundShipmentTrackingDelivered(e));
    const anyTransit = list.some(
      (e) =>
        e.lastStatus?.toLowerCase().includes("transit") ||
        e.lastStatusLabel?.toLowerCase().includes("transit") ||
        e.lastStatusLabel?.toLowerCase().includes("out for delivery")
    );
    const anyChecked = list.some((e) => e.lastStatus || e.lastStatusLabel || e.lastError);
    if (allDelivered) {
      return { label: `${list.length} delivered`, variant: "delivered", entry: list[0] };
    }
    if (anyError) {
      return {
        label: `${list.length} trackings · issue`,
        variant: "error",
        entry: list.find((e) => e.lastError) || list[0],
      };
    }
    if (anyTransit) {
      return { label: `${list.length} in transit`, variant: "transit", entry: list[0] };
    }
    if (!anyChecked) {
      return { label: `${list.length} trackings`, variant: "pending", entry: list[0] };
    }
    return { label: `${list.length} trackings`, variant: "transit", entry: list[0] };
  }

  const primary = list[0];
  const label = primary.lastStatusLabel || primary.lastStatus || "Tracking on file";

  if (primary.lastError) return { label: "Check failed", variant: "error", entry: primary };
  if (isOutboundShipmentTrackingDelivered(primary)) {
    return { label: "Delivered", variant: "delivered", entry: primary };
  }
  if (primary.lastStatusLabel === "Not found") {
    return { label: "Not found", variant: "unknown", entry: primary };
  }
  if (
    primary.lastStatus?.toLowerCase().includes("transit") ||
    primary.lastStatusLabel?.toLowerCase().includes("transit") ||
    primary.lastStatusLabel?.toLowerCase().includes("out for delivery")
  ) {
    return { label, variant: "transit", entry: primary };
  }
  if (
    primary.lastStatus?.toLowerCase().includes("pre_transit") ||
    primary.lastStatusLabel === "Label created"
  ) {
    return { label: "Label created", variant: "pending", entry: primary };
  }

  return { label, variant: "transit", entry: primary };
}
