/**
 * Pull the printed tracking ID out of a raw camera / wedge scan.
 *
 * Labels carry several barcodes. Only one is the carrier tracking number:
 * - USPS: GS1-128 with AI 420 (ZIP) then AI 91–95 tracking (22/26/30/34 digits starting 9)
 * - UPS: 1Z + 16 alphanumeric
 * - FedEx Ground / Home Delivery: Code 128 “96…” barcode. Human-readable often looks like
 *   `9631 0913 5 (000 000 0000) 3 00 3828 5666 3633` — the printed Tracking ID is the
 *   last 12 digits (`382856663633`). Classic 22-digit 96 barcodes use the last 15 digits.
 * - FedEx Express: 12-digit tracking (also common at the end of longer 1D/PDF417 payloads)
 * - FedEx SmartPost: 20 digits starting 92
 * - GOFO: GFUS / GF + country + digits, or YLGE / YT partner numbers
 * Ignore ZIP-only 420 barcodes, UPC/EAN product codes, and address text.
 */

export type DetectedCarrier =
  | "UPS"
  | "FedEx"
  | "USPS"
  | "DHL"
  | "Amazon Logistics"
  | "GOFO"
  | null;

type TrackingCandidate = { tracking: string; carrier: Exclude<DetectedCarrier, null>; rank: number };

function compactTrackingPayload(raw: string): string {
  let v = String(raw ?? "").trim().toUpperCase();
  v = v.replace(/[\u0000-\u001F\u007F]/g, "");
  // GS1 / AIM prefixes from Code 128 (]C1, ]e0, etc.) and FNC1 leftovers.
  v = v.replace(/\][A-Z0-9]{2}/g, "");
  v = v.replace(/\u001D/g, "");
  // Drop FedEx form/meter groups like (000 000 0000) and short AIM ids like (01).
  v = v.replace(/\([^)]*\)/g, "");
  v = v.replace(/[()]/g, "");
  v = v.replace(/^(TRK|TN|TRACK(ING)?)[:#\s]*/i, "");
  return v.replace(/[\s\-_.]/g, "");
}

function preferUspsLookupNumber(digits: string): string {
  if (/^(20|22|26|30|34)$/.test(String(digits.length)) && /^9[1-5]/.test(digits)) {
    return digits;
  }
  if (digits.length > 22) {
    const last22 = digits.slice(-22);
    if (/^9[1-5]\d{20}$/.test(last22)) return last22;
    const embedded = digits.match(/9[1-5]\d{20}/);
    if (embedded) return embedded[0];
  }
  return digits;
}

/** Printed FedEx Tracking ID from a 96… Ground / Home Delivery barcode payload. */
function extractFedExFrom96Payload(digits: string): string | null {
  if (!/^96\d+$/.test(digits) || digits.length < 12) return null;

  // Longer than the classic 22-digit 96 barcode (e.g. form zeros + tracking):
  // printed "FedEx Tracking ID#" is the last 12 digits.
  // Example: 963109135(0000000000)300382856663633 → 382856663633
  if (digits.length > 22) {
    const last12 = digits.slice(-12);
    if (/^[1-8]\d{11}$/.test(last12)) return last12;
  }

  // Classic 22-digit FedEx Ground 96 barcode → 15-digit Ground tracking.
  if (digits.length === 22) {
    return digits.slice(-15);
  }

  if (digits.length === 15 && digits.startsWith("96")) return digits;

  const last12 = digits.slice(-12);
  if (/^[1-8]\d{11}$/.test(last12)) return last12;
  return null;
}

function collectCandidates(compact: string): TrackingCandidate[] {
  const found: TrackingCandidate[] = [];
  const push = (tracking: string, carrier: TrackingCandidate["carrier"], rank: number) => {
    if (!tracking) return;
    found.push({ tracking, carrier, rank });
  };

  const digits = compact.replace(/[^0-9]/g, "");

  // matchAll so concatenated labels (1Z…1Z…) each become their own tracking.
  const upsAll = [...compact.matchAll(/1Z[0-9A-Z]{16}/g)].map((m) => m[0]);
  for (const ups of upsAll) push(ups, "UPS", 100);

  const gofoUs = compact.match(/GF[A-Z]{2}\d{13,16}/);
  if (gofoUs) push(gofoUs[0], "GOFO", 95);

  const gofoYlge = compact.match(/YLGE\d{10,16}/);
  if (gofoYlge) push(gofoYlge[0], "GOFO", 94);

  const gofoYt = compact.match(/YT\d{12,16}/);
  if (gofoYt) push(gofoYt[0], "GOFO", 93);

  const amazon = compact.match(/TBA\d{12}/);
  if (amazon) push(amazon[0], "Amazon Logistics", 90);

  const dhlAlpha = compact.match(/J[JVD][A-Z0-9]{14,22}/);
  if (dhlAlpha) push(dhlAlpha[0], "DHL", 88);

  const routed = compact.match(/420(?:\d{9}|\d{5})[^0-9]?(\d{20,34})/);
  if (routed) push(preferUspsLookupNumber(routed[1]), "USPS", 85);

  const fedexFrom96 = extractFedExFrom96Payload(digits);
  if (fedexFrom96) push(fedexFrom96, "FedEx", 90);

  // Bare 12-digit FedEx Express / Ground printed ID (no 96 wrapper).
  if (/^\d{12}$/.test(digits) && /^[1-8]/.test(digits)) {
    push(digits, "FedEx", 82);
  }

  const smartPost = digits.match(/^92\d{18}$/);
  if (smartPost) push(smartPost[0], "FedEx", 80);

  // USPS eVS / retail ground: printed 22-digit tracking starting 92 (also appears inside GS1-128).
  const uspsEvs22 = digits.match(/92\d{20}/);
  if (uspsEvs22) push(uspsEvs22[0], "USPS", 86);

  // USPS only when not a FedEx 96… payload.
  if (!digits.startsWith("96")) {
    const usps26 = digits.match(/9[1-5]\d{24}/);
    if (usps26) push(preferUspsLookupNumber(usps26[0].slice(0, 26)), "USPS", 72);

    const usps22 = digits.match(/9[1-5]\d{20}/);
    if (usps22 && digits.length >= 22) {
      push(preferUspsLookupNumber(usps22[0]), "USPS", 70);
    }
  }

  if (/^\d{34}$/.test(digits) || /^\d{32}$/.test(digits)) {
    const last12 = digits.slice(-12);
    if (/^[1-8]\d{11}$/.test(last12)) push(last12, "FedEx", 75);
  }

  return found;
}

/**
 * Split one pasted/scanned blob into every distinct carrier tracking number.
 * Handles comma / semicolon / newline lists, space-separated complete numbers,
 * and concatenated UPS labels (1Z…1Z…).
 */
export function extractAllTrackingNumbers(raw: string): string[] {
  const text = String(raw ?? "").trim();
  if (!text) return [];

  const seen = new Set<string>();
  const out: string[] = [];
  const add = (value: string) => {
    const tn = String(value || "").trim().toUpperCase();
    if (!tn || seen.has(tn)) return;
    seen.add(tn);
    out.push(tn);
  };

  const absorbSource = (source: string) => {
    const compact = compactTrackingPayload(source);
    if (!compact) return;
    const candidates = collectCandidates(compact);
    if (candidates.length > 0) {
      // Prefer unique trackings from this chunk (not only the top-ranked one).
      const uniqueInChunk = new Map<string, TrackingCandidate>();
      for (const c of candidates) {
        const key = c.tracking.toUpperCase();
        const prev = uniqueInChunk.get(key);
        if (!prev || c.rank > prev.rank) uniqueInChunk.set(key, c);
      }
      for (const c of uniqueInChunk.values()) add(c.tracking);
      return;
    }
    const single = normalizeTrackingScan(source);
    if (single) add(single);
  };

  const delimChunks = text
    .split(/[\n\r,;|]+/)
    .map((c) => c.trim())
    .filter(Boolean);
  const sources = delimChunks.length > 1 ? delimChunks : [text];

  for (const source of sources) absorbSource(source);

  // Space-separated complete numbers (e.g. "1Z… 1Z…") when comma split found little.
  // Do not break a single FedEx human-readable ID that contains spaces.
  const spaceParts = text.split(/\s+/).map((p) => p.trim()).filter(Boolean);
  if (spaceParts.length > 1) {
    const spaceFound: string[] = [];
    let allPartsLookComplete = true;
    for (const part of spaceParts) {
      const found = extractAllTrackingNumbersStrictChunk(part);
      if (found.length === 0) {
        allPartsLookComplete = false;
        break;
      }
      spaceFound.push(...found);
    }
    if (allPartsLookComplete && spaceFound.length > out.length) {
      out.length = 0;
      seen.clear();
      for (const tn of spaceFound) add(tn);
    }
  }

  if (out.length === 0) {
    const single = normalizeTrackingScan(text);
    if (single) add(single);
  }
  return out;
}

/** Parse one whitespace-free (or single-token) chunk without recursing into space-split. */
function extractAllTrackingNumbersStrictChunk(source: string): string[] {
  const text = String(source ?? "").trim();
  if (!text) return [];
  const compact = compactTrackingPayload(text);
  if (!compact) return [];
  const candidates = collectCandidates(compact);
  if (candidates.length > 0) {
    const uniqueInChunk = new Map<string, TrackingCandidate>();
    for (const c of candidates) {
      const key = c.tracking.toUpperCase();
      const prev = uniqueInChunk.get(key);
      if (!prev || c.rank > prev.rank) uniqueInChunk.set(key, c);
    }
    return [...uniqueInChunk.values()].map((c) => c.tracking.toUpperCase());
  }
  const single = normalizeTrackingScan(text);
  return single ? [single.toUpperCase()] : [];
}

export function normalizeTrackingScan(raw: string): string {
  const compact = compactTrackingPayload(raw);
  if (!compact) return "";

  if (/^420\d{5}$/.test(compact) || /^420\d{9}$/.test(compact)) return "";

  const candidates = collectCandidates(compact);
  if (candidates.length > 0) {
    candidates.sort((a, b) => b.rank - a.rank);
    return candidates[0].tracking;
  }

  if (/^1Z[0-9A-Z]{16}$/.test(compact)) return compact;
  if (/^GF[A-Z]{2}\d{13,16}$/.test(compact)) return compact;

  const digits = compact.replace(/[^0-9]/g, "");
  const fedexFrom96 = extractFedExFrom96Payload(digits);
  if (fedexFrom96) return fedexFrom96;
  if (/^\d{15}$/.test(digits) && digits.startsWith("96")) return digits;
  if (/^\d{12}$/.test(digits) && !digits.startsWith("0") && !digits.startsWith("420")) return digits;
  if (/^\d{22,34}$/.test(digits) && /^9[1-5]/.test(digits) && !digits.startsWith("96")) {
    return preferUspsLookupNumber(digits);
  }
  // Many docks scan bare 18–34 digit 1D labels (not always USPS 91–95 / FedEx 96).
  if (/^\d{18,34}$/.test(digits) && !digits.startsWith("420") && !digits.startsWith("0")) {
    return digits;
  }

  return "";
}

/**
 * Camera / Bluetooth shipping-label resolve (Trackers + product returns).
 * Prefer carrier extraction; if the 1D payload is still a plausible tracking string, keep it
 * instead of rejecting (native phone scanners often succeed on the same label).
 */
export function resolveShippingBarcodeScan(raw: string): string {
  const normalized = normalizeTrackingScan(raw);
  if (normalized) return normalized;

  const compact = compactTrackingPayload(raw);
  if (!compact) return "";
  if (/^420\d{5}$/.test(compact) || /^420\d{9}$/.test(compact)) return "";
  // Ignore short product UPC/EAN-ish hits from the same label.
  if (/^\d{8}$/.test(compact) || /^\d{13}$/.test(compact) || /^\d{14}$/.test(compact)) return "";
  if (/^[0-9A-Z]{10,48}$/.test(compact)) return compact;
  return "";
}

export function detectCarrier(raw: string): DetectedCarrier {
  const compact = compactTrackingPayload(raw);
  const tracking = normalizeTrackingScan(raw);
  const digits = compact.replace(/[^0-9]/g, "");
  const haystack = `${compact} ${tracking}`;

  if (/1Z[0-9A-Z]{16}/.test(haystack) || /^1Z[0-9A-Z]{16}$/.test(tracking)) return "UPS";
  if (/GF[A-Z]{2}\d{13,16}|YLGE\d{10,}|YT\d{12,}/.test(haystack) || /^GF[A-Z]{2}\d{13,16}$/.test(tracking)) {
    return "GOFO";
  }
  if (/^TBA\d{12}$/.test(tracking)) return "Amazon Logistics";
  if (/^J[JVD][A-Z0-9]{14,}$/.test(tracking)) return "DHL";

  if (digits.startsWith("96") && digits.length >= 22) return "FedEx";
  if (/^92\d{18}$/.test(tracking)) return "FedEx";
  if (/^\d{12}$/.test(tracking) && !tracking.startsWith("9") && !tracking.startsWith("0")) return "FedEx";
  if (/^\d{15}$/.test(tracking) && tracking.startsWith("96")) return "FedEx";

  if (/^9[1-5]\d{20,32}$/.test(tracking)) return "USPS";
  if (/^\d{22,34}$/.test(tracking) && tracking.startsWith("9") && !tracking.startsWith("96")) return "USPS";

  return null;
}

export function resolveTrackerCarrier(raw: string, provided?: string | null): string {
  const detected = detectCarrier(raw);
  const given = String(provided ?? "").trim();
  if (detected) return detected;
  if (given && given.toLowerCase() !== "usps") return given;
  return detected || "Unknown";
}
