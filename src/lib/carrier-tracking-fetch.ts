/**
 * Route live tracking by carrier:
 * - GOFO → public GOFO Express track API (fallback: merchant open API)
 * - UPS / USPS / FedEx / DHL → Shippo
 * - Amazon Logistics / TBA → Amazon SP-API Shipping tracking
 */

import { detectCarrier, type DetectedCarrier } from "@/lib/carrier-detect";
import { gofoPublicTrack, gofoPublicTrackUrl, gofoTrack } from "@/lib/gofo-api";
import { amazonSpApiGet, getValidAmazonToken } from "@/lib/amazon-sp-api";
import {
  fetchShippoTracking,
  formatTrackingStatusLabel,
  parseShippoTrackingHistory,
  parseShippoTrackingStatus,
  type ShippoTrackingHistoryEvent,
} from "@/lib/shippo-tracking-server";

export type CarrierTrackProvider = "shippo" | "gofo" | "amazon" | "none";

export type CarrierTrackFetchResult = {
  ok: boolean;
  provider: CarrierTrackProvider;
  error?: string;
  status?: string;
  statusLabel?: string;
  statusDetails?: string | null;
  isDelivered?: boolean;
  isUnknown?: boolean;
  history?: ShippoTrackingHistoryEvent[];
  /** Public track URL when API trail is thin (Amazon). */
  trackUrl?: string | null;
};

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function resolveCarrierFamily(
  trackingNumber: string,
  carrier?: string | null
): "gofo" | "amazon" | "shippo" | "unknown" {
  const detected = detectCarrier(trackingNumber);
  const label = String(carrier || detected || "").trim().toLowerCase();
  const tn = trackingNumber.trim().toUpperCase();

  if (
    detected === "GOFO" ||
    label.includes("gofo") ||
    /^GF[A-Z]{2}\d{10,}/.test(tn) ||
    /^YLGE\d{10,}/.test(tn) ||
    /^YT\d{12,}/.test(tn)
  ) {
    return "gofo";
  }

  if (
    detected === "Amazon Logistics" ||
    label.includes("amazon") ||
    /^TBA\d{10,}/.test(tn)
  ) {
    return "amazon";
  }

  if (
    detected === "UPS" ||
    detected === "USPS" ||
    detected === "FedEx" ||
    detected === "DHL" ||
    label.includes("ups") ||
    label.includes("usps") ||
    label.includes("fedex") ||
    label.includes("dhl")
  ) {
    return "shippo";
  }

  // Default: try Shippo only for known major carriers; otherwise unknown.
  if (detected) return "shippo";
  return "unknown";
}

function shippoCarrierHint(detected: DetectedCarrier, carrier?: string | null): string {
  // Prefer format-based detection over a stale stored label (e.g. 1Z… saved as USPS).
  if (detected) return detected;
  const raw = String(carrier || "").trim();
  return raw || "usps";
}

function normalizeStatusLabel(raw: string | undefined | null): string {
  return formatTrackingStatusLabel(String(raw || "").replace(/\s+/g, "_") || undefined);
}

function parseGofoTrackPayload(
  raw: unknown,
  trackingNumber?: string
): CarrierTrackFetchResult {
  const trackUrl = trackingNumber ? gofoPublicTrackUrl(trackingNumber) : null;
  const root = asRecord(raw);
  const code = Number(root.code);
  if (Number.isFinite(code) && code !== 200) {
    return {
      ok: false,
      provider: "gofo",
      error: String(root.msgEn || root.msg || `GOFO track failed (${code})`),
      trackUrl,
    };
  }

  const data = root.data != null ? root.data : raw;
  const payload = Array.isArray(data) ? { list: data } : asRecord(data);

  // Public consignee API: data.success[0].trackEventList
  const successList = Array.isArray(payload.success) ? payload.success : [];
  const publicShipment = asRecord(successList[0]);

  const listCandidates = [
    publicShipment.trackEventList,
    payload.trackNodeList,
    payload.trackNodes,
    payload.trackList,
    payload.tracks,
    payload.trackingDetails,
    payload.details,
    payload.list,
    payload.data,
  ];
  let eventsRaw: unknown[] = [];
  for (const c of listCandidates) {
    if (Array.isArray(c) && c.length > 0) {
      eventsRaw = c;
      break;
    }
  }

  const history: ShippoTrackingHistoryEvent[] = [];
  for (const row of eventsRaw) {
    const r = asRecord(row);
    const status =
      String(
        r.status ||
          r.trackStatus ||
          r.nodeStatus ||
          r.processCode ||
          r.scanType ||
          r.scanCode ||
          r.eventCode ||
          ""
      ).trim() || null;
    const details =
      String(
        r.processContent ||
          r.description ||
          r.desc ||
          r.remark ||
          r.remarks ||
          r.trackDesc ||
          r.eventDescription ||
          r.content ||
          ""
      ).trim() || null;
    const statusDate =
      String(
        r.processDate ||
          r.time ||
          r.trackTime ||
          r.scanTime ||
          r.eventTime ||
          r.date ||
          r.createTime ||
          ""
      ).trim() || null;
    const location =
      String(
        r.processLocation ||
          r.location ||
          r.siteName ||
          r.trackLocation ||
          [r.processCity || r.city, r.processProvince || r.state, r.country]
            .filter(Boolean)
            .join(", ")
      ).trim() || null;
    if (!status && !details) continue;
    history.push({
      status,
      statusLabel: normalizeStatusLabel(status || details),
      statusDetails: details,
      statusDate,
      location,
    });
  }

  // Public API is newest-first; merchant track may be oldest-first.
  if (history.length >= 2) {
    const first = Date.parse(String(history[0].statusDate || ""));
    const last = Date.parse(String(history[history.length - 1].statusDate || ""));
    if (Number.isFinite(first) && Number.isFinite(last) && first < last) {
      history.reverse();
    }
  }

  const latest = history[0];
  const topStatus = String(
    publicShipment.status ||
      payload.status ||
      payload.trackStatus ||
      payload.orderStatus ||
      latest?.status ||
      latest?.statusLabel ||
      ""
  ).trim();
  const topDetails = String(
    asRecord(publicShipment.lastTrackEvent).processContent ||
      payload.statusDesc ||
      payload.message ||
      latest?.statusDetails ||
      ""
  ).trim();
  const label = normalizeStatusLabel(topStatus || topDetails || "In transit");
  const isDelivered = /deliver/i.test(label) || /deliver/i.test(topStatus);
  const isUnknown = history.length === 0 && !topStatus;

  if (isUnknown) {
    return {
      ok: false,
      provider: "gofo",
      error: "GOFO returned no tracking events yet",
      isUnknown: true,
      status: "UNKNOWN",
      statusLabel: "Not found",
      trackUrl,
    };
  }

  return {
    ok: true,
    provider: "gofo",
    status: topStatus || label,
    statusLabel: label,
    statusDetails: topDetails || latest?.statusDetails || null,
    isDelivered,
    isUnknown: false,
    history: history.length > 0 ? history.slice(0, 40) : undefined,
    trackUrl,
  };
}

async function fetchGofoTracking(trackingNumber: string): Promise<CarrierTrackFetchResult> {
  const tn = trackingNumber.trim();
  const trackUrl = gofoPublicTrackUrl(tn);

  // Prefer public track: covers production ShipBest/GOFO waybills. Merchant UAT track cannot.
  try {
    const publicRaw = await gofoPublicTrack(tn);
    const parsed = parseGofoTrackPayload(publicRaw, tn);
    if (parsed.ok) return parsed;
  } catch {
    // fall through to merchant API
  }

  try {
    const raw = await gofoTrack(tn);
    const parsed = parseGofoTrackPayload(raw, tn);
    if (parsed.ok) return parsed;
    return { ...parsed, trackUrl: parsed.trackUrl || trackUrl };
  } catch (e) {
    return {
      ok: false,
      provider: "gofo",
      error: e instanceof Error ? e.message : "GOFO track failed",
      trackUrl,
    };
  }
}

function parseAmazonShippingTrack(data: unknown, trackingNumber: string): CarrierTrackFetchResult {
  const root = asRecord(data);
  const payload = asRecord(root.payload ?? root);
  const summary = asRecord(payload.summary ?? payload.trackingSummary ?? {});
  const eventsRaw = Array.isArray(payload.eventHistory)
    ? payload.eventHistory
    : Array.isArray(payload.events)
      ? payload.events
      : [];

  const history: ShippoTrackingHistoryEvent[] = [];
  for (const row of eventsRaw) {
    const r = asRecord(row);
    const loc = asRecord(r.location);
    const status = String(r.eventCode || r.status || r.eventType || "").trim() || null;
    const details = String(
      r.eventDescription || r.description || r.message || ""
    ).trim() || null;
    const statusDate = String(r.eventTime || r.time || r.date || "").trim() || null;
    const location =
      String(
        r.locationName ||
          [loc.city, loc.stateOrRegion, loc.postalCode, loc.countryCode].filter(Boolean).join(", ")
      ).trim() || null;
    if (!status && !details) continue;
    history.push({
      status,
      statusLabel: normalizeStatusLabel(status || details),
      statusDetails: details,
      statusDate,
      location,
    });
  }

  const status = String(
    summary.status ||
      summary.trackingStatus ||
      payload.status ||
      history[0]?.status ||
      ""
  ).trim();
  const statusDetails = String(
    summary.statusDescription ||
      summary.description ||
      history[0]?.statusDetails ||
      ""
  ).trim();
  const label = normalizeStatusLabel(status || statusDetails || "In transit");
  const isDelivered = /deliver/i.test(label) || /deliver/i.test(status);
  const trackUrl = `https://www.amazon.com/progress-tracker/package/ref=ppx_yo_dt_b_track_package?_encoding=UTF8&trackingNumber=${encodeURIComponent(trackingNumber)}`;

  if (!status && history.length === 0) {
    return {
      ok: false,
      provider: "amazon",
      error: "Amazon returned no tracking events for this number",
      trackUrl,
      isUnknown: true,
      status: "UNKNOWN",
      statusLabel: "Not found",
    };
  }

  return {
    ok: true,
    provider: "amazon",
    status: status || label,
    statusLabel: label,
    statusDetails: statusDetails || null,
    isDelivered,
    isUnknown: false,
    history: history.length > 0 ? history.slice(0, 40) : undefined,
    trackUrl,
  };
}

async function fetchAmazonTracking(
  trackingNumber: string,
  clientUserId?: string | null
): Promise<CarrierTrackFetchResult> {
  const trackUrl = `https://www.amazon.com/progress-tracker/package/ref=ppx_yo_dt_b_track_package?_encoding=UTF8&trackingNumber=${encodeURIComponent(trackingNumber)}`;
  if (!clientUserId) {
    return {
      ok: false,
      provider: "amazon",
      error:
        "Amazon tracking needs the client’s Amazon connection (SP-API). Open tracking from that client’s Shipped Orders.",
      trackUrl,
    };
  }

  try {
    const tokens = await getValidAmazonToken(clientUserId);
    if (!tokens?.accessToken) {
      return {
        ok: false,
        provider: "amazon",
        error: "Amazon is not connected for this client. Reconnect under Integrations.",
        trackUrl,
      };
    }

    // Amazon Shipping API v2 — works for Amazon Logistics / Amazon Shipping IDs (TBA…).
    const res = await amazonSpApiGet({
      path: "/shipping/v2/tracking",
      accessToken: tokens.accessToken,
      query: {
        trackingId: trackingNumber.trim(),
        carrierId: "AMZN_US",
      },
    });

    if (res.ok) {
      return parseAmazonShippingTrack(res.data, trackingNumber);
    }

    const err = asRecord(res.data);
    const errors = Array.isArray(err.errors) ? err.errors : [];
    const first = asRecord(errors[0]);
    const message = String(
      first.message || first.Message || err.message || `Amazon tracking HTTP ${res.status}`
    );

    // Soft fallback: status unknown but still give the Amazon track link.
    return {
      ok: false,
      provider: "amazon",
      error: `${message} You can still open Amazon’s tracker.`,
      trackUrl,
      status: "UNKNOWN",
      statusLabel: "See Amazon tracker",
      isUnknown: true,
    };
  } catch (e) {
    return {
      ok: false,
      provider: "amazon",
      error: e instanceof Error ? e.message : "Amazon tracking failed",
      trackUrl,
    };
  }
}

async function fetchShippoMajorCarrier(
  trackingNumber: string,
  carrier?: string | null
): Promise<CarrierTrackFetchResult> {
  const detected = detectCarrier(trackingNumber);
  const result = await fetchShippoTracking(
    trackingNumber,
    shippoCarrierHint(detected, carrier)
  );
  if (!result.ok) {
    return {
      ok: false,
      provider: "shippo",
      error: result.error || "Shippo tracking failed",
    };
  }
  const parsed = parseShippoTrackingStatus(result.tracking);
  const history = parseShippoTrackingHistory(result.tracking);
  return {
    ok: true,
    provider: "shippo",
    status: parsed.status,
    statusLabel: parsed.statusLabel,
    statusDetails: parsed.statusDetails ?? null,
    isDelivered: parsed.isDelivered,
    isUnknown: parsed.isUnknown,
    history,
    error: parsed.isUnknown ? parsed.statusDetails || "Not found" : undefined,
  };
}

/**
 * Fetch live tracking for one number using the right provider for that carrier.
 */
export async function fetchCarrierTracking(input: {
  trackingNumber: string;
  carrier?: string | null;
  /** Required for Amazon SP-API (client who owns the Amazon connection). */
  clientUserId?: string | null;
}): Promise<CarrierTrackFetchResult> {
  const trackingNumber = String(input.trackingNumber || "").trim();
  if (!trackingNumber) {
    return { ok: false, provider: "none", error: "Tracking number is required" };
  }

  const family = resolveCarrierFamily(trackingNumber, input.carrier);
  if (family === "gofo") return fetchGofoTracking(trackingNumber);
  if (family === "amazon") return fetchAmazonTracking(trackingNumber, input.clientUserId);
  if (family === "shippo") {
    return fetchShippoMajorCarrier(trackingNumber, input.carrier);
  }

  // Unknown carrier: do not guess Amazon/GOFO; try Shippo only if it looks numeric/postal-like.
  return {
    ok: false,
    provider: "none",
    error:
      "Unsupported carrier for live tracking. Use UPS, USPS, FedEx, DHL (Shippo), GOFO, or Amazon (TBA).",
  };
}
