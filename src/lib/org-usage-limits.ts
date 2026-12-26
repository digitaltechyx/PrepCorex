import type { OrganizationUsageLimits } from "@/types";

/** Parse raw Firestore / form values into a clean usageLimits object (or null). */
export function normalizeUsageLimits(
  raw: Partial<OrganizationUsageLimits> | null | undefined
): OrganizationUsageLimits | null {
  if (!raw || typeof raw !== "object") return null;
  const maxClientUsers = normalizeOptionalLimit(raw.maxClientUsers);
  const maxInboundsPerUserPerMonth = normalizeOptionalLimit(raw.maxInboundsPerUserPerMonth);
  const maxOutboundsPerUserPerMonth = normalizeOptionalLimit(raw.maxOutboundsPerUserPerMonth);
  const maxProductSkusPerUser = normalizeOptionalLimit(raw.maxProductSkusPerUser);
  const maxBuyLabelsPerUserPerMonth = normalizeOptionalLimit(raw.maxBuyLabelsPerUserPerMonth);
  const maxStoreConnectionsPerUser = normalizeOptionalLimit(raw.maxStoreConnectionsPerUser);
  if (
    maxClientUsers == null &&
    maxInboundsPerUserPerMonth == null &&
    maxOutboundsPerUserPerMonth == null &&
    maxProductSkusPerUser == null &&
    maxBuyLabelsPerUserPerMonth == null &&
    maxStoreConnectionsPerUser == null
  ) {
    return null;
  }
  return {
    maxClientUsers,
    maxInboundsPerUserPerMonth,
    maxOutboundsPerUserPerMonth,
    maxProductSkusPerUser,
    maxBuyLabelsPerUserPerMonth,
    maxStoreConnectionsPerUser,
  };
}

/** Empty / NaN / negative → unlimited (null). */
export function normalizeOptionalLimit(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

export function calendarMonthBounds(now = new Date()): { start: Date; end: Date } {
  const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  return { start, end };
}

export function usageLimitReachedMessage(
  kind: "inbound" | "outbound" | "seats" | "products" | "buy_labels" | "stores",
  limit: number
): string {
  if (kind === "seats") {
    return `Client user limit reached (${limit}). Contact PrepCorex Super Admin.`;
  }
  if (kind === "inbound") {
    return `Inbound limit reached (${limit} per month). Contact admin.`;
  }
  if (kind === "outbound") {
    return `Outbound limit reached (${limit} per month). Contact admin.`;
  }
  if (kind === "products") {
    return `Product limit reached (${limit} SKUs). You can restock existing products only. Contact admin.`;
  }
  if (kind === "buy_labels") {
    return `Buy Labels limit reached (${limit} per month). Contact admin.`;
  }
  return `Store connection limit reached (${limit}). Contact admin.`;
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
