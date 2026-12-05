/**
 * Parse natural-language outbound create requests so Lexi can prefill
 * known fields and only ask for what is still missing.
 *
 * Examples:
 * - "create outbound for product 1 unit 10 and product 2 unit 10"
 * - "ship SKU ABC qty 5 pack of 2 and XYZ 10 units"
 * - "outbound Sayana Press 10 boxes FBA SPD"
 * - "oubound for sayana press" (typos + rough product name)
 * - "create outbound for this product 10 units fba spd"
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
  "oubound",
  "outbund",
  "outboud",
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
  "this",
  "that",
  "i",
  "want",
  "need",
  "would",
  "like",
  "can",
  "you",
  "something",
  "anything",
  "request",
  "product",
  "products",
  "unit",
  "units",
  "qty",
  "quantity",
  "box",
  "boxes",
  "pack",
  "fba",
  "wfs",
  "tfs",
  "dtc",
  "fbm",
  "spd",
  "ltl",
]);

/** Common misspellings of "outbound". */
const OUTBOUND_WORD =
  String.raw`(?:out[\s\-]?bound|oubound|outbund|outboud|outbond|outboumd|shipment)`;

function cleanHint(raw: string): string {
  return String(raw || "")
    .replace(
      /^(?:i\s+(?:want|need|would\s+like)\s+to\s+|help\s+me\s+(?:to\s+)?|please\s+)/i,
      ""
    )
    .replace(new RegExp(String.raw`^(?:create|make|start|new|open|help\s+me|please)\s+`, "i"), "")
    .replace(new RegExp(String.raw`^${OUTBOUND_WORD}\s+(?:for|of)?\s*`, "i"), "")
    .replace(/^(?:ship|send)\s+(?:for|of)?\s*/i, "")
    .replace(/\b(?:fba|wfs|tfs|dtc|fbm|spd|ltl|standard|custom)\b/gi, "")
    .replace(/\b(?:pack\s*(?:of)?\s*\d+)\b/gi, "")
    .replace(/\b(?:units?|qty|quantity|boxes?|pcs?|pieces?)\s*[:=]?\s*\d+\b/gi, "")
    .replace(/\b\d+\s*(?:units?|qty|quantity|boxes?|pcs?|pieces?)\b/gi, "")
    .replace(/\b(?:this|that)\s+product\b/gi, "")
    .replace(/[,"']+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isBoilerplateHint(hint: string): boolean {
  const tokens = String(hint || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  return tokens.every((t) => STOP_HINTS.has(t));
}

function looksLikeOutboundRequest(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    new RegExp(String.raw`\b${OUTBOUND_WORD}\b`, "i").test(lower) ||
    /\bship\b/.test(lower) ||
    /\bcreate\b/.test(lower) ||
    /\bsend\b/.test(lower) ||
    /\bunit(?:s)?\b/.test(lower) ||
    /\bqty\b/.test(lower) ||
    /\b(fba|wfs|tfs|spd|ltl)\b/.test(lower)
  );
}

function parsePackOf(segment: string): number {
  // Accept common typos: pakc / pac / packs
  const m = segment.match(/\b(?:pack|packs|pakc|pac)\s*(?:of)?\s*[:=]?\s*(\d+)\b/i);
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

function parseQuantityFromText(text: string): number | undefined {
  const m =
    text.match(/\b(?:units?|qty|quantity|boxes?|pcs?|pieces?)\s*[:=]?\s*(\d+)\b/i) ||
    text.match(/\b(\d+)\s*(?:units?|qty|quantity|boxes?|pcs?|pieces?)\b/i);
  if (!m) return undefined;
  const n = Math.floor(Number(m[1]));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function pushLine(
  lines: ParsedOutboundLineIntent[],
  hintRaw: string,
  quantityRaw: string | number,
  packOf: number
) {
  const hint = cleanHint(hintRaw);
  const quantity = Math.floor(Number(quantityRaw));
  if (!hint || STOP_HINTS.has(hint.toLowerCase()) || isBoilerplateHint(hint)) return;
  if (!Number.isFinite(quantity) || quantity <= 0) return;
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
  // Never treat inbound/receive/restock prompts as outbound.
  if (
    /\b(in[\s\-]?bound|inbund|inbond|restock|receive|receiving)\b/i.test(raw) ||
    (/\badd\b/i.test(raw) && /\b(inventory|stock)\b/i.test(raw))
  ) {
    return null;
  }
  if (!looksLikeOutboundRequest(raw)) return null;

  const lines: ParsedOutboundLineIntent[] = [];

  // Split on commas / "and" / ";" so multi-SKU prompts work:
  // "product 1 unit 10, product 2 unit 20 pack of 2, product 3 unit 3"
  const segments = raw
    .split(/\s*(?:,|;|\band\b)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const segment of segments) {
    const packOf = parsePackOf(segment);

    // "product 1 unit 10" / "Sayana Press units 10" / "SKU ABC qty 5"
    let m =
      segment.match(
        /(?:^)(?:sku\s*[:=]?\s*)?(.+?)\s+(?:units?|qty|quantity|boxes?|pcs?|pieces?)\s*[:=]?\s*(\d+)\b/i
      ) ||
      // "XYZ 10 units" / "product 2 10 qty"
      segment.match(
        /(?:^)(?:sku\s*[:=]?\s*)?(.+?)\s+(\d+)\s*(?:units?|qty|quantity|boxes?|pcs?|pieces?)\b/i
      ) ||
      segment.match(/(?:^)(.+?)\s*[:=]\s*(\d+)\s*(?:units?|qty|quantity|boxes?)?\b/i);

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
    m = segment.match(/\b(\d+)\s+([A-Za-z0-9][\w ./-]{1,80})$/i);
    if (m && new RegExp(String.raw`\b(?:create|${OUTBOUND_WORD}|ship|for)\b`, "i").test(raw)) {
      pushLine(lines, m[2], m[1], packOf);
    }
  }

  // Global fallback: find every "… unit(s) N [pack of N]" in the full sentence
  // when comma-splitting still missed multi lines (e.g. odd separators).
  if (lines.length <= 1) {
    const globalRe =
      /(?:^|[\s,;]|and\s+)(?:sku\s*[:=]?\s*)?([^,;]+?)\s+(?:units?|qty|quantity|boxes?|pcs?|pieces?)\s*[:=]?\s*(\d+)\b(?:\s*(?:pack|packs|pakc|pac)\s*(?:of)?\s*[:=]?\s*(\d+))?/gi;
    let gm: RegExpExecArray | null;
    const found: ParsedOutboundLineIntent[] = [];
    while ((gm = globalRe.exec(raw)) != null) {
      const packOf = gm[3] ? Math.max(1, Math.floor(Number(gm[3]) || 1)) : parsePackOf(gm[0]);
      pushLine(found, gm[1], gm[2], packOf);
    }
    if (found.length > lines.length) {
      lines.length = 0;
      lines.push(...found);
    }
  }

  // Rough single-SKU: "oubound for sayana press" / "outbound for Sayana Press 10 units FBA SPD"
  if (lines.length === 0) {
    const forProduct =
      raw.match(
        new RegExp(
          String.raw`\b(?:create|make|new)?\s*${OUTBOUND_WORD}\s+(?:for|of)\s+(.+)$`,
          "i"
        )
      ) ||
      raw.match(/\b(?:ship|send)\s+(?:for|of)?\s+(.+)$/i) ||
      raw.match(/\b(?:for|sku|product)\s*[:=]?\s*["']?(.+?)["']?\s*$/i);

    if (forProduct?.[1]) {
      const qty = parseQuantityFromText(raw) ?? parseQuantityFromText(forProduct[1]) ?? 1;
      pushLine(lines, forProduct[1], qty, parsePackOf(raw));
    }
  }

  // Still nothing — try leftover after stripping outbound verbs (e.g. "ship sayana press")
  if (lines.length === 0) {
    const leftover = cleanHint(raw);
    if (
      leftover &&
      leftover.length >= 2 &&
      !STOP_HINTS.has(leftover.toLowerCase()) &&
      !isBoilerplateHint(leftover)
    ) {
      const qty = parseQuantityFromText(raw) ?? 1;
      pushLine(lines, leftover, qty, parsePackOf(raw));
    }
  }

  const service = parseService(raw);
  const shipmentPreference = parsePreference(raw);
  const productType = parseProductType(raw);
  const shippingDate = parseShippingDate(raw);

  // "outbound for this product 10 units FBA SPD" — qty/service known, product picked in UI.
  if (lines.length === 0) {
    const qty = parseQuantityFromText(raw);
    if (qty && (service || shipmentPreference || new RegExp(OUTBOUND_WORD, "i").test(raw))) {
      lines.push({ hint: "", quantity: qty, packOf: parsePackOf(raw) });
    }
  }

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

/** Normalize text for inventory matching. */
export function normalizeInventoryMatchText(value: string): string {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Score how well an inventory row matches a rough product hint (0–100).
 * Used by Ship-with-Lexi auto-match.
 */
export function scoreInventoryHintMatch(
  item: { productName?: string | null; sku?: string | null },
  hint: string
): number {
  const q = normalizeInventoryMatchText(cleanHint(hint) || hint);
  if (!q) return 0;
  const name = normalizeInventoryMatchText(String(item.productName || ""));
  const sku = normalizeInventoryMatchText(String(item.sku || ""));
  if (!name && !sku) return 0;

  if (sku === q || name === q) return 100;
  if ((sku && sku.includes(q)) || (name && name.includes(q))) return 90;
  if (name && q.includes(name) && name.length >= 3) return 85;
  if (sku && q.includes(sku) && sku.length >= 3) return 85;

  const qTokens = q.split(" ").filter((t) => t.length > 1 && !STOP_HINTS.has(t));
  if (qTokens.length === 0) return 0;
  const hay = `${name} ${sku}`;
  let hits = 0;
  for (const token of qTokens) {
    if (hay.includes(token)) {
      hits += 1;
      continue;
    }
    // Prefix tolerance: "sayana" ↔ "sayana"
    if (
      token.length >= 4 &&
      hay.split(" ").some((part) => part.startsWith(token) || token.startsWith(part))
    ) {
      hits += 0.75;
    }
  }
  const ratio = hits / qTokens.length;
  if (ratio >= 1) return 80;
  if (ratio >= 0.6) return 60;
  if (ratio >= 0.34) return 40;
  return 0;
}
