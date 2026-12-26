import type { OrganizationUsageLimits, UsageLimitPeriod } from "@/types";

export const DEFAULT_PARTNER_USAGE_LIMITS: OrganizationUsageLimits = {
  maxClientUsers: 0,
  maxInboundsPerUser: 10,
  inboundLimitPeriod: "monthly",
  maxInboundsPerUserPerMonth: 10,
  maxOutboundsPerUser: 10,
  outboundLimitPeriod: "monthly",
  maxOutboundsPerUserPerMonth: 10,
  maxProductSkusPerUser: 5,
  maxDisposePerUser: 10,
  disposeLimitPeriod: "monthly",
  maxQuarantinePerUser: 10,
  quarantineLimitPeriod: "monthly",
  maxProductReturnsPerUser: 10,
  productReturnsLimitPeriod: "monthly",
  maxBuyLabelsSpendDollars: 100,
  buyLabelsMarkupDollars: null,
  maxBuyLabelsPerUserPerMonth: null,
  maxStoreConnectionsPerUser: 1,
  maxInboundTrackerEntries: 10,
  maxOutboundTrackerEntries: 10,
  maxAffiliates: 0,
};

export function defaultPartnerUsageLimits(): OrganizationUsageLimits {
  return { ...DEFAULT_PARTNER_USAGE_LIMITS };
}

export function normalizeUsageLimitPeriod(value: unknown): UsageLimitPeriod | null {
  if (value === "monthly" || value === "lifetime" || value === "unlimited") return value;
  return null;
}

/** Empty / NaN / negative → unlimited (null). Zero is kept. */
export function normalizeOptionalLimit(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

export function normalizeOptionalDollars(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

function firstLimit(...values: unknown[]): number | null {
  for (const value of values) {
    const n = normalizeOptionalLimit(value);
    if (n != null) return n;
  }
  return null;
}

/** Parse raw Firestore / form values into a clean usageLimits object (or null). */
export function normalizeUsageLimits(
  raw: Partial<OrganizationUsageLimits> | null | undefined
): OrganizationUsageLimits | null {
  if (!raw || typeof raw !== "object") return null;

  const inboundPeriod =
    normalizeUsageLimitPeriod(raw.inboundLimitPeriod) ||
    (raw.maxInboundsPerUserPerMonth != null ? "monthly" : null);
  const outboundPeriod =
    normalizeUsageLimitPeriod(raw.outboundLimitPeriod) ||
    (raw.maxOutboundsPerUserPerMonth != null ? "monthly" : null);

  const next: OrganizationUsageLimits = {
    maxClientUsers: normalizeOptionalLimit(raw.maxClientUsers),
    maxInboundsPerUser: firstLimit(raw.maxInboundsPerUser, raw.maxInboundsPerUserPerMonth),
    inboundLimitPeriod: inboundPeriod,
    maxInboundsPerUserPerMonth: firstLimit(raw.maxInboundsPerUserPerMonth, raw.maxInboundsPerUser),
    maxOutboundsPerUser: firstLimit(raw.maxOutboundsPerUser, raw.maxOutboundsPerUserPerMonth),
    outboundLimitPeriod: outboundPeriod,
    maxOutboundsPerUserPerMonth: firstLimit(raw.maxOutboundsPerUserPerMonth, raw.maxOutboundsPerUser),
    maxProductSkusPerUser: normalizeOptionalLimit(raw.maxProductSkusPerUser),
    maxDisposePerUser: normalizeOptionalLimit(raw.maxDisposePerUser),
    disposeLimitPeriod: normalizeUsageLimitPeriod(raw.disposeLimitPeriod),
    maxQuarantinePerUser: normalizeOptionalLimit(raw.maxQuarantinePerUser),
    quarantineLimitPeriod: normalizeUsageLimitPeriod(raw.quarantineLimitPeriod),
    maxProductReturnsPerUser: normalizeOptionalLimit(raw.maxProductReturnsPerUser),
    productReturnsLimitPeriod: normalizeUsageLimitPeriod(raw.productReturnsLimitPeriod),
    maxBuyLabelsSpendDollars: normalizeOptionalDollars(raw.maxBuyLabelsSpendDollars),
    buyLabelsMarkupDollars: normalizeOptionalDollars(raw.buyLabelsMarkupDollars),
    maxBuyLabelsPerUserPerMonth: normalizeOptionalLimit(raw.maxBuyLabelsPerUserPerMonth),
    maxStoreConnectionsPerUser: normalizeOptionalLimit(raw.maxStoreConnectionsPerUser),
    maxInboundTrackerEntries: normalizeOptionalLimit(raw.maxInboundTrackerEntries),
    maxOutboundTrackerEntries: normalizeOptionalLimit(raw.maxOutboundTrackerEntries),
    maxAffiliates: normalizeOptionalLimit(raw.maxAffiliates),
  };

  const hasAny = Object.values(next).some((v) => v != null);
  return hasAny ? next : null;
}

function pickLimit(saved: number | null | undefined, fallback: number | null | undefined): number | null {
  return saved != null ? saved : fallback ?? null;
}

function pickPeriod(
  saved: UsageLimitPeriod | null | undefined,
  fallback: UsageLimitPeriod
): UsageLimitPeriod {
  return saved || fallback;
}

/** Missing field uses the $100 default. Explicit null stays unlimited. */
function resolveBuyLabelsSpendDollars(
  raw: Partial<OrganizationUsageLimits> | null | undefined,
  fallback: number | null | undefined
): number | null {
  if (raw && Object.prototype.hasOwnProperty.call(raw, "maxBuyLabelsSpendDollars")) {
    return normalizeOptionalDollars(raw.maxBuyLabelsSpendDollars);
  }
  return fallback ?? 100;
}

/** White-label enforcement values: saved fields win, otherwise partner defaults. */
export function resolvePartnerUsageLimits(
  raw: Partial<OrganizationUsageLimits> | null | undefined
): OrganizationUsageLimits {
  const saved = normalizeUsageLimits(raw) || {};
  const defaults = defaultPartnerUsageLimits();
  const inboundPeriod = pickPeriod(saved.inboundLimitPeriod, defaults.inboundLimitPeriod || "monthly");
  const outboundPeriod = pickPeriod(saved.outboundLimitPeriod, defaults.outboundLimitPeriod || "monthly");
  const inboundMax = pickLimit(saved.maxInboundsPerUser, defaults.maxInboundsPerUser);
  const outboundMax = pickLimit(saved.maxOutboundsPerUser, defaults.maxOutboundsPerUser);

  return {
    maxClientUsers: pickLimit(saved.maxClientUsers, defaults.maxClientUsers),
    maxInboundsPerUser: inboundMax,
    inboundLimitPeriod: inboundPeriod,
    maxInboundsPerUserPerMonth: inboundPeriod === "monthly" ? inboundMax : null,
    maxOutboundsPerUser: outboundMax,
    outboundLimitPeriod: outboundPeriod,
    maxOutboundsPerUserPerMonth: outboundPeriod === "monthly" ? outboundMax : null,
    maxProductSkusPerUser: pickLimit(saved.maxProductSkusPerUser, defaults.maxProductSkusPerUser),
    maxDisposePerUser: pickLimit(saved.maxDisposePerUser, defaults.maxDisposePerUser),
    disposeLimitPeriod: pickPeriod(saved.disposeLimitPeriod, defaults.disposeLimitPeriod || "monthly"),
    maxQuarantinePerUser: pickLimit(saved.maxQuarantinePerUser, defaults.maxQuarantinePerUser),
    quarantineLimitPeriod: pickPeriod(
      saved.quarantineLimitPeriod,
      defaults.quarantineLimitPeriod || "monthly"
    ),
    maxProductReturnsPerUser: pickLimit(
      saved.maxProductReturnsPerUser,
      defaults.maxProductReturnsPerUser
    ),
    productReturnsLimitPeriod: pickPeriod(
      saved.productReturnsLimitPeriod,
      defaults.productReturnsLimitPeriod || "monthly"
    ),
    maxBuyLabelsSpendDollars: resolveBuyLabelsSpendDollars(raw, defaults.maxBuyLabelsSpendDollars),
    buyLabelsMarkupDollars:
      saved.buyLabelsMarkupDollars != null
        ? saved.buyLabelsMarkupDollars
        : defaults.buyLabelsMarkupDollars ?? null,
    maxBuyLabelsPerUserPerMonth: saved.maxBuyLabelsPerUserPerMonth ?? null,
    maxStoreConnectionsPerUser: pickLimit(
      saved.maxStoreConnectionsPerUser,
      defaults.maxStoreConnectionsPerUser
    ),
    maxInboundTrackerEntries: pickLimit(
      saved.maxInboundTrackerEntries,
      defaults.maxInboundTrackerEntries
    ),
    maxOutboundTrackerEntries: pickLimit(
      saved.maxOutboundTrackerEntries,
      defaults.maxOutboundTrackerEntries
    ),
    maxAffiliates: pickLimit(saved.maxAffiliates, defaults.maxAffiliates),
  };
}

export function effectivePeriodLimit(
  max: number | null | undefined,
  period: UsageLimitPeriod | null | undefined
): number | null {
  if (period === "unlimited") return null;
  if (max == null) return null;
  return max;
}

export function calendarMonthBounds(now = new Date()): { start: Date; end: Date } {
  const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  return { start, end };
}

function periodSuffix(period: UsageLimitPeriod | null | undefined): string {
  if (period === "lifetime") return " lifetime";
  if (period === "monthly") return " per month";
  return "";
}

export function usageLimitReachedMessage(
  kind:
    | "inbound"
    | "outbound"
    | "seats"
    | "products"
    | "buy_labels"
    | "stores"
    | "dispose"
    | "quarantine"
    | "returns"
    | "inbound_tracker"
    | "outbound_tracker"
    | "affiliates",
  limit: number,
  period?: UsageLimitPeriod | null
): string {
  if (kind === "seats") {
    return `Client user limit reached (${limit}). Contact the sales team.`;
  }
  if (kind === "inbound") {
    return `Inbound limit reached (${limit}${periodSuffix(period)}). Contact the sales team.`;
  }
  if (kind === "outbound") {
    return `Outbound limit reached (${limit}${periodSuffix(period)}). Contact the sales team.`;
  }
  if (kind === "products") {
    return `Product limit reached (${limit} SKUs in stock). Delete a product to add a new SKU. Contact the sales team.`;
  }
  if (kind === "buy_labels") {
    return `Buy Labels limit reached ($${limit.toFixed(2)}). Contact the sales team.`;
  }
  if (kind === "dispose") {
    return `Dispose limit reached (${limit}${periodSuffix(period)}). Contact the sales team.`;
  }
  if (kind === "quarantine") {
    return `Quarantine limit reached (${limit}${periodSuffix(period)}). Contact the sales team.`;
  }
  if (kind === "returns") {
    return `Product return limit reached (${limit}${periodSuffix(period)}). Contact the sales team.`;
  }
  if (kind === "inbound_tracker") {
    return `Inbound tracker limit reached (${limit}). Contact the sales team.`;
  }
  if (kind === "outbound_tracker") {
    return `Outbound tracker limit reached (${limit}). Contact the sales team.`;
  }
  if (kind === "affiliates") {
    return `Affiliate limit reached (${limit}). Contact the sales team.`;
  }
  return `Store connection limit reached (${limit}). Contact the sales team.`;
}

export type ProductSkuLine = {
  inventoryType?: string | null;
  productSubType?: string | null;
  productId?: string | null;
  sku?: string | null;
  productName?: string | null;
};

/** True when this inbound line would add a new inventory SKU rather than restock. */
export function isNewProductSkuLine(line: ProductSkuLine): boolean {
  const inventoryType = String(line.inventoryType || "product").trim().toLowerCase();
  if (inventoryType && inventoryType !== "product") return false;
  return String(line.productSubType || "new").trim().toLowerCase() !== "restock";
}

export function productSkuKey(line: ProductSkuLine): string {
  const sku = String(line.sku || "").trim().toLowerCase();
  if (sku) return `sku:${sku}`;
  const productId = String(line.productId || "").trim();
  if (productId) return `id:${productId}`;
  const name = String(line.productName || "").trim().toLowerCase();
  return name ? `name:${name}` : "";
}
