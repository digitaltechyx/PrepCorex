import { detectCarrier } from "@/lib/carrier-detect";
import { gofoPublicTrackUrl } from "@/lib/gofo-api";

/**
 * Public carrier tracking page URL (same pattern as Buy Labels → Track).
 */
export function getCarrierTrackingUrl(
  trackingNumber: string,
  carrier?: string | null
): string {
  const tn = String(trackingNumber || "").trim();
  if (!tn) return "";

  const detected = detectCarrier(tn);
  const label = String(carrier || detected || "")
    .trim()
    .toLowerCase();
  const upper = tn.toUpperCase();

  if (
    label.includes("amazon") ||
    detected === "Amazon Logistics" ||
    /^TBA\d{10,}/i.test(upper)
  ) {
    return `https://www.amazon.com/progress-tracker/package/ref=ppx_yo_dt_b_track_package?_encoding=UTF8&trackingNumber=${encodeURIComponent(tn)}`;
  }

  if (
    label.includes("gofo") ||
    detected === "GOFO" ||
    /^GF[A-Z]{2}\d{10,}/i.test(upper) ||
    /^YLGE\d{10,}/i.test(upper) ||
    /^YT\d{12,}/i.test(upper)
  ) {
    return gofoPublicTrackUrl(tn);
  }

  if (label.includes("usps") || detected === "USPS") {
    return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(tn)}`;
  }
  if (label.includes("ups") || detected === "UPS") {
    return `https://www.ups.com/track?tracknum=${encodeURIComponent(tn)}`;
  }
  if (label.includes("fedex") || detected === "FedEx") {
    return `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(tn)}`;
  }
  if (label.includes("dhl") || detected === "DHL") {
    return `https://www.dhl.com/en/express/tracking.html?AWB=${encodeURIComponent(tn)}`;
  }

  return `https://www.google.com/search?q=${encodeURIComponent(`track ${tn}`)}`;
}
