/**
 * Parse natural-language outbound create requests so Lexi can prefill
 * known fields and only ask for what is still missing.
 *
 * Examples:
 * - "create outbound for product 1 unit 10 and product 2 unit 10"
 * - "ship SKU ABC qty 5 pack of 2 and XYZ 10 units"
 * - "outbound Sayana Press 10 boxes FBA SPD"
 */

export type ParsedOutboundLineIntent = {
  hint: string;
  quantity: number;
  packOf: number;
};

export type ParsedOutboundIntent = {
  lines: ParsedOutboundLineIntent[];
  service?: "FBA/WFS/TFS" | "DTC/FBM";
  shipmentPreference?: "box" | "pallet";
  productType?: "Standard" | "Custom";
  shippingDate?: string;
  shipTo?: string;
  remarks?: string;
};

const STOP_HINTS = new Set([
  "me",
  "my",
  "an",
  "a",
  "the",
  "outbound",
  "inbound",
  "form",
  "shipment",
  "create",
  "ship",
  "please",
  "help",
  "lexi",
  "with",
  "and",
  "for",
  "of",
  "to",
  "unit",
  "units",
  "qty",
  "quantity",
  "box",
  "boxes",
  "pack",
]);

function cleanHint(raw: string): string {
  return String(raw || "")
    .replace(/^(?:create|make|start|new|open|help\s+me|please)\s+/i, "")
    .replace(/^(?:outbound|shipment|ship)\s+(?:for|of)?\s*/i, "")
    .replace(/\b(?:fba|wfs|tfs|dtc|fbm|spd|ltl|standard|custom)\b/gi, "")
    .replace(/\b(?:pack\s*(?:of)?\s*\d+)\b/gi, "")
    .replace(/[,"']+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parsePackOf(segment: string): number {
  const m = segment.match(/\bpack\s*(?:of)?\s*[:=]?\s*(\d+)\b/i);
  const n = m ? Math.floor(Number(m[1])) : 1;
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function parseService(text: string): ParsedOutboundIntent["service"] | undefined {
  if (/\b(dtc|fbm|merchant)\b/i.test(text)) return "DTC/FBM";
  if (/\b(fba|wfs|tfs|marketplace)\b/i.test(text)) return "FBA/WFS/TFS";
  return undefined;
}

function parsePreference(text: string): ParsedOutboundIntent["shipmentPreference"] | undefined {
  if (/\b(pallet|ltl)\b/i.test(text)) return "pallet";
  if (/\b(box|spd|parcel)\b/i.test(text)) return "box";
  return undefined;
}

function parseProductType(text: string): ParsedOutboundIntent["productType"] | undefined {
  if (/\bcustom\b/i.test(text)) return "Custom";
  if (/\bstandard\b/i.test(text)) return "Standard";
  return undefined;
}

function parseShippingDate(text: string): string | undefined {
  const iso = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (iso) return iso[1];
  return undefined;
}

function pushLine(
  lines: ParsedOutboundLineIntent[],
  hintRaw: string,
  quantityRaw: string,
  packOf: number
) {
  const hint = cleanHint(hintRaw);
  const quantity = Math.floor(Number(quantityRaw));
  if (!hint || STOP_HINTS.has(hint.toLowerCase())) return;
  if (!Number.isFinite(quantity) || quantity <= 0) return;
  // Avoid duplicating the same hint+qty pair.
  if (
    lines.some(
      (line) =>
        line.hint.toLowerCase() === hint.toLowerCase() &&
        line.quantity === quantity &&
        line.packOf === packOf
    )
  ) {
    return;
  }
  lines.push({ hint, quantity, packOf });
}

/**
 * Extract product/qty lines and any already-stated outbound options.
 */
export function parseOutboundIntent(text: string): ParsedOutboundIntent | null {
  const raw = String(text || "").trim();
  if (!raw) return null;

  const lower = raw.toLowerCase();
  const looksOutbound =
    /\boutbound\b/.test(lower) ||
    /\bship\b/.test(lower) ||
    /\bcreate\b/.test(lower) ||
    /\bsend\b/.test(lower) ||
    /\bunit(?:s)?\b/.test(lower) ||
    /\bqty\b/.test(lower);
  if (!looksOutbound) return null;

  const lines: ParsedOutboundLineIntent[] = [];

  // Split likely product clauses on "and" / ";" / "," when they look like line items.
  const segments = raw
    .split(/\band\b|;/i)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const segment of segments) {
    const packOf = parsePackOf(segment);

    // "product 1 unit 10" / "Sayana Press units 10" / "SKU ABC qty 5"
    let m =
      segment.match(
        /(?:^|[\s,])(?:sku\s*[:=]?\s*)?(.+?)\s+(?:units?|qty|quantity|boxes?|pcs?|pieces?)\s*[:=]?\s*(\d+)\b/i
      ) ||
      // "XYZ 10 units" / "product 2 10 qty"
      segment.match(
        /(?:^|[\s,])(?:sku\s*[:=]?\s*)?(.+?)\s+(\d+)\s*(?:units?|qty|quantity|boxes?|pcs?|pieces?)\b/i
      ) ||
      segment.match(
        /(?:^|[\s,])(.+?)\s*[:=]\s*(\d+)\s*(?:units?|qty|quantity|boxes?)?\b/i
      );

    if (m) {
      pushLine(lines, m[1], m[2], packOf);
      continue;
    }

    // "10 units of product 1" / "10 x Sayana"
    m = segment.match(
      /\b(\d+)\s*(?:units?|qty|quantity|boxes?|pcs?|pieces?)?\s*(?:of|x|×)\s+(.+)$/i
    );
    if (m) {
      pushLine(lines, m[2], m[1], packOf);
      continue;
    }

    // "10 product 1" as last resort inside outbound sentence
    m = segment.match(/\b(\d+)\s+([A-Za-z0-9][\w ./-]{1,60})$/i);
    if (m && /\b(create|outbound|ship|for)\b/i.test(raw)) {
      const hint = cleanHint(m[2]);
      if (hint && !STOP_HINTS.has(hint.toLowerCase())) {
        pushLine(lines, hint, m[1], packOf);
      }
    }
  }

  // Single-SKU fallback: "create outbound for san234"
  if (lines.length === 0) {
    const single =
      raw.match(/\b(?:for|sku|product)\s*[:=]?\s*["']?([A-Za-z0-9][\w./-]{1,48})["']?/i) ||
      raw.match(/\bship\s+([A-Za-z0-9][\w./-]{1,48})\b/i) ||
      raw.match(/\boutbound\s+(?:for|of)\s+([A-Za-z0-9][\w./-]{1,48})\b/i);
    if (single?.[1] && !STOP_HINTS.has(single[1].toLowerCase())) {
      const qtyMatch = raw.match(/\b(?:units?|qty|quantity)\s*[:=]?\s*(\d+)\b/i);
      lines.push({
        hint: single[1],
        quantity: qtyMatch ? Math.max(1, Math.floor(Number(qtyMatch[1]) || 1)) : 1,
        packOf: parsePackOf(raw),
      });
    }
  }

  const service = parseService(raw);
  const shipmentPreference = parsePreference(raw);
  const productType = parseProductType(raw);
  const shippingDate = parseShippingDate(raw);

  if (lines.length === 0 && !service && !shipmentPreference && !productType && !shippingDate) {
    return null;
  }

  return {
    lines,
    ...(service ? { service } : {}),
    ...(shipmentPreference ? { shipmentPreference } : {}),
    ...(productType ? { productType } : {}),
    ...(shippingDate ? { shippingDate } : {}),
  };
}
