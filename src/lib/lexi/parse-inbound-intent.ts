/**
 * Parse natural-language inbound create requests so Lexi can prefill
 * the inbound form (single or multi-product) and only ask for what’s missing.
 *
 * Examples:
 * - "create inbound for Pure Petroleum Jelly 100 units"
 * - "inbound restock Sayana Press qty 50"
 * - "create inbound for product 1 qty 10, product 2 qty 20, product 3 qty 3"
 */

import { scoreInventoryHintMatch } from "@/lib/lexi/parse-outbound-intent";

export type ParsedInboundLineIntent = {
  productName: string;
  sku?: string;
  quantity: number;
  productSubType?: "new" | "restock";
  productId?: string;
};

export type ParsedInboundIntent = {
  /** Multi-product lines (preferred). */
  lines: ParsedInboundLineIntent[];
  /** Convenience mirrors of lines[0] for older single-product UI. */
  productName?: string;
  sku?: string;
  quantity?: number;
  productSubType?: "new" | "restock";
  productId?: string;
  retailIdentifier?: string;
  expiryDate?: string;
  trackingNumber?: string;
  carrier?: string;
  remarks?: string;
};

const STOP = new Set([
  "me",
  "my",
  "an",
  "a",
  "the",
  "inbound",
  "inbund",
  "inventory",
  "create",
  "add",
  "new",
  "make",
  "start",
  "open",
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
  "shipment",
  "form",
  "product",
  "products",
  "unit",
  "units",
  "qty",
  "quantity",
  "box",
  "boxes",
  "restock",
  "stock",
  "receive",
  "receiving",
]);

const INBOUND_WORD = String.raw`(?:in[\s\-]?bound|inbund|inbond|inventory|restock|receive|receiving)`;

export function isClearlyInboundRequest(text: string): boolean {
  const lower = String(text || "").toLowerCase();
  if (!lower.trim()) return false;
  if (new RegExp(String.raw`\b${INBOUND_WORD}\b`, "i").test(lower)) return true;
  if (/\badd\b/.test(lower) && /\b(inventory|stock|product)\b/.test(lower)) return true;
  return false;
}

function cleanProductHint(raw: string): string {
  return String(raw || "")
    .replace(
      /^(?:i\s+(?:want|need|would\s+like)\s+to\s+|help\s+me\s+(?:to\s+)?|please\s+)/i,
      ""
    )
    .replace(new RegExp(String.raw`^(?:create|make|start|new|open|help\s+me|please|add)\s+`, "i"), "")
    .replace(new RegExp(String.raw`^${INBOUND_WORD}\s+(?:for|of)?\s*`, "i"), "")
    .replace(/^(?:and|plus|also|then|for|of)\s+/i, "")
    .replace(/^(?:and|plus|also|then|for|of)\s+/i, "")
    .replace(/\b(?:restock|new\s+product|existing)\b/gi, "")
    .replace(/\b(?:units?|qty|quantity|boxes?|pcs?|pieces?)\s*[:=]?\s*\d+\b/gi, "")
    .replace(/\b\d+\s*(?:units?|qty|quantity|boxes?|pcs?|pieces?)\b/gi, "")
    .replace(/\s*[x×]\s*\d+\b/gi, "")
    .replace(/\b\d+\s*[x×]\b/gi, "")
    .replace(/\b(?:tracking|track|tn|carrier)\s*[:=]?\s*\S+/gi, "")
    .replace(/\b(?:sku|upc|ean|fnsku|asin)\s*[:=]?\s*\S+/gi, "")
    .replace(/\b(?:expiry|expires?|exp)\s*[:=]?\s*\S+/gi, "")
    .replace(/\s+\b(?:and|plus|also|then|for|of)\b\s*$/i, "")
    .replace(/[,"']+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Pull every product+qty pair from the full sentence (multi-inbound). */
function extractAllInboundLines(
  raw: string,
  productSubType?: "new" | "restock",
  sharedSku?: string
): ParsedInboundLineIntent[] {
  const found: ParsedInboundLineIntent[] = [];

  // Normalize separators so each product clause is easy to match.
  const normalized = String(raw || "")
    .replace(/\s+&\s+/g, " and ")
    .replace(/\s+\+\s+/g, " and ")
    .replace(/\s+plus\s+/gi, " and ")
    .replace(/\s+also\s+/gi, " and ")
    .replace(/\s+then\s+/gi, " and ");

  // Split into clauses first — most reliable for multi-product inbound.
  const segments = normalized
    .split(/\s*(?:,|;|\band\b|\/)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const segment of segments) {
    const sku = parseSku(segment) || sharedSku;
    const sub = parseSubType(segment) || productSubType;
    // Drop leading create/inbound boilerplate so "inbound 100 Vitamin C" works.
    const clause = segment
      .replace(
        /^(?:i\s+(?:want|need|would\s+like)\s+to\s+|help\s+me\s+(?:to\s+)?|please\s+)/i,
        ""
      )
      .replace(/^(?:create|make|start|new|open|add)\s+/i, "")
      .replace(new RegExp(String.raw`^${INBOUND_WORD}\s+(?:for|of)?\s*`, "i"), "")
      .replace(/^(?:for|of)\s+/i, "")
      .trim();

    let m =
      clause.match(
        /(?:^)(?:sku\s*[:=]?\s*)?(.+?)\s+(?:units?|qty|quantity|boxes?|pcs?|pieces?)\s*[:=]?\s*(\d+)\b/i
      ) ||
      clause.match(
        /(?:^)(?:sku\s*[:=]?\s*)?(.+?)\s+(\d+)\s*(?:units?|qty|quantity|boxes?|pcs?|pieces?)\b/i
      ) ||
      clause.match(/(?:^)(?:sku\s*[:=]?\s*)?(.+?)\s*[x×]\s*(\d+)\b/i);

    if (m) {
      pushLine(found, m[1], m[2], sub, sku);
      continue;
    }

    // "100 units of Vitamin C" / "50 x Zinc"
    m = clause.match(
      /\b(\d+)\s*(?:units?|qty|quantity|boxes?|pcs?|pieces?)?\s*(?:of|x|×)\s+(.+)$/i
    );
    if (m) {
      pushLine(found, m[2], m[1], sub, sku);
      continue;
    }

    // "100 Vitamin C tables" (qty first, no keyword)
    m = clause.match(/^(?:sku\s*[:=]?\s*)?(\d{1,7})\s+(.+)$/i);
    if (m && /[A-Za-z]/.test(m[2])) {
      pushLine(found, m[2], m[1], sub, sku);
      continue;
    }

    // "Vitamin C 100" / "Magnesium 50" (bare trailing qty)
    m = clause.match(/^(?:sku\s*[:=]?\s*)?(.+?)\s+(\d{1,7})\s*$/i);
    if (m && /[A-Za-z]/.test(m[1])) {
      pushLine(found, m[1], m[2], sub, sku);
      continue;
    }

    const qty = parseQuantity(clause);
    if (qty != null) {
      const nameOnly = cleanProductHint(clause);
      if (nameOnly) pushLine(found, nameOnly, qty, sub, sku);
    }
  }

  return found;
}

/** True when leftover text is only boilerplate (no real product name). */
function isBoilerplateProductName(name: string): boolean {
  const tokens = String(name || "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  return tokens.every((t) => STOP.has(t));
}

function parseQuantity(text: string): number | undefined {
  const m =
    text.match(/\b(?:units?|qty|quantity|boxes?|pcs?|pieces?)\s*[:=]?\s*(\d+)\b/i) ||
    text.match(/\b(\d+)\s*(?:units?|qty|quantity|boxes?|pcs?|pieces?)\b/i) ||
    text.match(/\bx\s*(\d+)\b/i);
  if (!m) return undefined;
  const n = Math.floor(Number(m[1]));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function parseSku(text: string): string | undefined {
  const m = text.match(/\bsku\s*[:=]?\s*["']?([A-Za-z0-9][\w./-]{1,48})["']?/i);
  return m?.[1]?.trim() || undefined;
}

function parseRetailId(text: string): string | undefined {
  const m = text.match(
    /\b(?:upc|ean|fnsku|asin|retail)\s*[:=]?\s*["']?([A-Za-z0-9][\w./-]{1,48})["']?/i
  );
  return m?.[1]?.trim() || undefined;
}

function parseExpiry(text: string): string | undefined {
  const iso = text.match(/\b(?:expiry|expires?|exp)\s*[:=]?\s*(20\d{2}-\d{2}-\d{2})\b/i);
  if (iso) return iso[1];
  const bare = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  return bare?.[1];
}

function parseTracking(text: string): { trackingNumber?: string; carrier?: string } {
  const tn =
    text.match(
      /\b(?:tracking|track|tn)\s*(?:number|#)?\s*[:=]?\s*["']?([A-Za-z0-9][A-Za-z0-9-]{5,48})["']?/i
    ) ||
    text.match(/\b(1Z[0-9A-Z]{16})\b/i) ||
    text.match(/\b(9[1-5]\d{18,32})\b/);
  const carrier = text.match(/\bcarrier\s*[:=]?\s*["']?(ups|usps|fedex|dhl|gofo|amazon)["']?/i);
  return {
    ...(tn?.[1] ? { trackingNumber: tn[1].trim() } : {}),
    ...(carrier?.[1] ? { carrier: carrier[1].trim().toUpperCase() } : {}),
  };
}

function parseSubType(text: string): "new" | "restock" | undefined {
  if (/\brestock\b/i.test(text) || /\bexisting\b/i.test(text)) return "restock";
  if (/\bnew\s+product\b/i.test(text)) return "new";
  return undefined;
}

function pushLine(
  lines: ParsedInboundLineIntent[],
  hintRaw: string,
  quantityRaw: string | number,
  productSubType?: "new" | "restock",
  sku?: string
) {
  const productName = cleanProductHint(hintRaw);
  const quantity = Math.floor(Number(quantityRaw));
  if (!productName || STOP.has(productName.toLowerCase()) || isBoilerplateProductName(productName)) {
    return;
  }
  if (!Number.isFinite(quantity) || quantity <= 0) return;
  if (
    lines.some(
      (line) =>
        line.productName.toLowerCase() === productName.toLowerCase() &&
        line.quantity === quantity
    )
  ) {
    return;
  }
  lines.push({
    productName,
    quantity,
    ...(sku ? { sku } : {}),
    ...(productSubType ? { productSubType } : {}),
  });
}

/**
 * Extract inbound create fields from rough chat text (supports multi-product).
 */
export function parseInboundIntent(text: string): ParsedInboundIntent | null {
  const raw = String(text || "").trim();
  if (!raw) return null;
  if (!isClearlyInboundRequest(raw)) return null;

  const sharedSku = parseSku(raw);
  const retailIdentifier = parseRetailId(raw);
  const expiryDate = parseExpiry(raw);
  const tracking = parseTracking(raw);
  const productSubType = parseSubType(raw);
  const lines: ParsedInboundLineIntent[] = extractAllInboundLines(
    raw,
    productSubType,
    sharedSku
  );

  // Single-product fallback without qty in every clause
  if (lines.length === 0) {
    const qty = parseQuantity(raw) ?? 1;
    const forProduct = raw.match(
      new RegExp(String.raw`\b(?:create|make|add|new)?\s*${INBOUND_WORD}\s+(?:for|of)\s+(.+)$`, "i")
    );
    // Only use "for X" / named product — never treat bare "create inbound" as a product name.
    const name = forProduct?.[1] ? cleanProductHint(forProduct[1]) : "";
    if (name && !isBoilerplateProductName(name)) {
      pushLine(lines, name, qty, productSubType, sharedSku);
    } else if (parseQuantity(raw) != null && (tracking.trackingNumber || productSubType)) {
      // qty-only — UI will ask for product name
      lines.push({
        productName: "",
        quantity: qty,
        ...(productSubType ? { productSubType } : {}),
      });
    }
  }

  // Drop empty-name lines unless that's the only placeholder
  const cleaned = lines.filter((line) => line.productName || lines.length === 1);
  if (
    cleaned.length === 0 &&
    !retailIdentifier &&
    !expiryDate &&
    !tracking.trackingNumber &&
    !productSubType
  ) {
    return null;
  }

  const first = cleaned[0];
  return {
    lines: cleaned,
    ...(first?.productName ? { productName: first.productName } : {}),
    ...(first?.sku || sharedSku ? { sku: first?.sku || sharedSku } : {}),
    ...(first?.quantity != null ? { quantity: first.quantity } : {}),
    ...(first?.productSubType || productSubType
      ? { productSubType: first?.productSubType || productSubType }
      : {}),
    ...(retailIdentifier ? { retailIdentifier } : {}),
    ...(expiryDate ? { expiryDate } : {}),
    ...tracking,
  };
}

/** Match a product hint against warehouse inventory for restock. */
export function matchInboundInventoryProduct<
  T extends { id: string; productName?: string | null; sku?: string | null },
>(items: T[], intent: Pick<ParsedInboundLineIntent, "productName" | "sku"> | ParsedInboundIntent): T | null {
  const hint = String(
    ("sku" in intent && intent.sku) ||
      ("productName" in intent && intent.productName) ||
      ""
  ).trim();
  if (!hint || items.length === 0) return null;
  let best: T | null = null;
  let bestScore = 0;
  for (const item of items) {
    const score = scoreInventoryHintMatch(item, hint);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return bestScore >= 40 ? best : null;
}
