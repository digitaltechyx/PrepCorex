/**
 * Server-side Shippo tracking fetch + status normalization.
 */

export type ShippoTrackResult = {
  ok: boolean;
  tracking?: Record<string, unknown>;
  error?: string;
};

/** Shippo polling carriers we rely on (not GOFO / Amazon — those use their own APIs). */
export function carrierToShippoCode(carrier?: string | null): string {
  if (!carrier) return "usps";
  const c = carrier.trim().toLowerCase();
  // Check USPS before UPS — names are different (u-s-p-s vs u-p-s) but keep order explicit.
  if (c === "usps" || c.includes("usps") || c.includes("postal")) return "usps";
  if (c === "ups" || c.includes("ups") || c.includes("united parcel")) return "ups";
  if (c.includes("fedex") || c.includes("fed ex")) return "fedex";
  if (c.includes("dhl")) return "dhl_express";
  // Do not map gofo/amazon to a fake Shippo token — callers should route those elsewhere.
  if (c.includes("gofo") || c.includes("amazon")) return "usps";
  switch (c) {
    case "usps":
      return "usps";
    case "ups":
      return "ups";
    case "fedex":
      return "fedex";
    case "dhl":
    case "dhl_express":
      return "dhl_express";
    default:
      return "usps";
  }
}

export async function fetchShippoTracking(
  trackingNumber: string,
  carrier?: string | null
): Promise<ShippoTrackResult> {
  const apiKey = process.env.SHIPPO_API_KEY;
  if (!apiKey) {
    return { ok: false, error: "Shippo API key not configured" };
  }

  const effectiveCarrier = carrierToShippoCode(carrier);
  const url = `https://api.goshippo.com/tracks/${encodeURIComponent(
    effectiveCarrier
  )}/${encodeURIComponent(trackingNumber.trim())}/`;

  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `ShippoToken ${apiKey}`,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({}));
      const details =
        (errorData as { detail?: string }).detail ||
        (errorData as { message?: string }).message ||
        `HTTP ${response.status}`;
      return { ok: false, error: details };
    }

    const tracking = (await response.json()) as Record<string, unknown>;
    return { ok: true, tracking };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Unknown error" };
  }
}

export function parseShippoTrackingStatus(tracking?: Record<string, unknown>): {
  status: string;
  statusLabel: string;
  statusDetails?: string;
  isDelivered: boolean;
  isUnknown: boolean;
} {
  const rawStatus = (tracking?.tracking_status as { status?: string } | undefined)?.status;
  const statusDetails = (tracking?.tracking_status as { status_details?: string } | undefined)
    ?.status_details;

  const statusUpper = (rawStatus || "UNKNOWN").toUpperCase();
  const looksUnknown =
    !tracking?.tracking_status ||
    statusUpper === "UNKNOWN" ||
    (statusDetails && statusDetails.toLowerCase().includes("not found"));

  const statusLabel = formatTrackingStatusLabel(rawStatus);
  const isDelivered = statusUpper.includes("DELIVERED");

  return {
    status: rawStatus || "UNKNOWN",
    statusLabel: looksUnknown ? "Not found" : statusLabel,
    statusDetails: statusDetails || undefined,
    isDelivered,
    isUnknown: looksUnknown,
  };
}

export function formatTrackingStatusLabel(status: string | undefined): string {
  if (!status) return "Unknown";
  const statusLower = status.toLowerCase();
  if (statusLower.includes("delivered")) return "Delivered";
  if (statusLower.includes("out_for_delivery") || statusLower.includes("out for delivery"))
    return "Out for delivery";
  if (statusLower.includes("in_transit") || statusLower.includes("in transit")) return "In transit";
  if (statusLower.includes("pre_transit") || statusLower.includes("pre transit")) return "Label created";
  if (statusLower.includes("transit")) return "In transit";
  return status
    .split(/[_\s]+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

export type ShippoTrackingHistoryEvent = {
  status?: string | null;
  statusLabel?: string | null;
  statusDetails?: string | null;
  statusDate?: string | null;
  location?: string | null;
};

/** Parse Shippo `tracking_history` (newest first), capped for Firestore size. */
export function parseShippoTrackingHistory(
  tracking?: Record<string, unknown>,
  maxEvents = 40
): ShippoTrackingHistoryEvent[] {
  const raw = tracking?.tracking_history;
  if (!Array.isArray(raw) || raw.length === 0) {
    const current = tracking?.tracking_status as
      | {
          status?: string;
          status_details?: string;
          status_date?: string;
          location?: { city?: string; state?: string; zip?: string; country?: string };
        }
      | undefined;
    if (!current) return [];
    const locParts = [
      current.location?.city,
      current.location?.state,
      current.location?.zip,
      current.location?.country,
    ].filter(Boolean);
    return [
      {
        status: current.status || null,
        statusLabel: formatTrackingStatusLabel(current.status),
        statusDetails: current.status_details || null,
        statusDate: current.status_date || null,
        location: locParts.length ? locParts.join(", ") : null,
      },
    ];
  }

  const events: ShippoTrackingHistoryEvent[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const r = row as {
      status?: string;
      status_details?: string;
      status_date?: string;
      location?: { city?: string; state?: string; zip?: string; country?: string };
    };
    const locParts = [
      r.location?.city,
      r.location?.state,
      r.location?.zip,
      r.location?.country,
    ].filter(Boolean);
    events.push({
      status: r.status || null,
      statusLabel: formatTrackingStatusLabel(r.status),
      statusDetails: r.status_details || null,
      statusDate: r.status_date || null,
      location: locParts.length ? locParts.join(", ") : null,
    });
  }
  // Shippo usually returns oldest→newest; show newest first.
  events.reverse();
  return events.slice(0, Math.max(1, maxEvents));
}
