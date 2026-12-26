import { adminDb } from "@/lib/firebase-admin";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import {
  calendarMonthBounds,
  isNewProductSkuLine,
  normalizeUsageLimits,
  productSkuKey,
  usageLimitReachedMessage,
  type ProductSkuLine,
} from "@/lib/org-usage-limits";
import { fetchOrganizationIdForUserAdmin } from "@/lib/organization-tenancy-server";
import type { OrganizationUsageLimits } from "@/types";

const STORE_CONNECTION_COLLECTIONS = [
  "shopifyConnections",
  "amazonConnections",
  "ebayConnections",
  "etsyConnections",
  "woocommerceConnections",
  "tiktokConnections",
  "veeqoConnections",
  "shipstationConnections",
] as const;

const COUNTED_LABEL_STATUSES = new Set([
  "payment_succeeded",
  "label_purchased",
  "label_failed",
  "completed",
]);

export class UsageLimitError extends Error {
  status = 403;
  constructor(message: string) {
    super(message);
    this.name = "UsageLimitError";
  }
}

function toMs(v: unknown): number {
  if (!v) return 0;
  if (typeof v === "string") {
    const t = new Date(v).getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  if (typeof v === "object" && v !== null && "toMillis" in v && typeof (v as { toMillis: () => number }).toMillis === "function") {
    try {
      return (v as { toMillis: () => number }).toMillis();
    } catch {
      /* fall through */
    }
  }
  if (typeof v === "object" && v !== null && "seconds" in v) {
    return Number((v as { seconds: number }).seconds || 0) * 1000;
  }
  if (v instanceof Date) return v.getTime();
  return 0;
}

function createdAtMs(data: Record<string, unknown>): number {
  return (
    toMs(data.requestedAt) ||
    toMs(data.createdAt) ||
    toMs(data.addDate) ||
    toMs(data.date) ||
    toMs(data.updatedAt) ||
    0
  );
}

export async function loadOrganizationUsageLimits(
  organizationId: string | null | undefined
): Promise<OrganizationUsageLimits | null> {
  const orgId = String(organizationId || "").trim();
  if (!orgId || orgId === MASTER_ORGANIZATION_ID) return null;
  const snap = await adminDb().collection("organizations").doc(orgId).get();
  if (!snap.exists) return null;
  return normalizeUsageLimits(
    (snap.data()?.usageLimits as OrganizationUsageLimits | null | undefined) || null
  );
}

/** Partner operators are not capped by client usage limits. */
export function isUsageLimitExemptActor(actor: Record<string, unknown> | null | undefined): boolean {
  if (!actor) return false;
  const role = String(actor.organizationRole || "").trim();
  if (role === "org_owner" || role === "org_admin" || role === "org_staff") return true;
  const platformRole = String(actor.role || "").toLowerCase();
  if (platformRole === "admin" || platformRole === "sub_admin") return true;
  const roles = Array.isArray(actor.roles) ? actor.roles.map((r) => String(r).toLowerCase()) : [];
  return roles.includes("admin") || roles.includes("sub_admin");
}

async function countDocsCreatedThisMonth(
  userId: string,
  collectionName: "inventoryRequests" | "shipmentRequests"
): Promise<number> {
  const { start, end } = calendarMonthBounds();
  const startMs = start.getTime();
  const endMs = end.getTime();
  const snap = await adminDb()
    .collection("users")
    .doc(userId)
    .collection(collectionName)
    .limit(500)
    .get();
  let count = 0;
  for (const d of snap.docs) {
    const ms = createdAtMs(d.data() as Record<string, unknown>);
    if (ms >= startMs && ms <= endMs) count += 1;
  }
  return count;
}

/**
 * Block when Super Admin set a per-user monthly inbound/outbound cap on this white-label org.
 * Master / unlimited / exempt actors → no-op.
 */
export async function assertClientMonthlyUsageAllowed(input: {
  organizationId: string | null | undefined;
  clientUserId: string;
  kind: "inbound" | "outbound";
  /** How many new docs this action will create (default 1). */
  additionalCount?: number;
  /** Actor creating on behalf of the client (partner admin / platform). */
  actor?: Record<string, unknown> | null;
}): Promise<{ used: number; limit: number | null }> {
  const limits = await loadOrganizationUsageLimits(input.organizationId);
  const limit =
    input.kind === "inbound"
      ? limits?.maxInboundsPerUserPerMonth ?? null
      : limits?.maxOutboundsPerUserPerMonth ?? null;

  if (limit == null) return { used: 0, limit: null };

  const add = Math.max(1, Math.floor(Number(input.additionalCount) || 1));
  // Cap applies to the client account’s usage, even when a partner admin submits for them.
  const collectionName = input.kind === "inbound" ? "inventoryRequests" : "shipmentRequests";
  const used = await countDocsCreatedThisMonth(input.clientUserId, collectionName);
  if (used + add > limit) {
    throw new UsageLimitError(usageLimitReachedMessage(input.kind, limit));
  }
  return { used, limit };
}

/** Enforce max end-client seats on a white-label org (excludes partner operators). */
export async function assertClientSeatAvailable(organizationId: string): Promise<void> {
  const limits = await loadOrganizationUsageLimits(organizationId);
  const limit = limits?.maxClientUsers ?? null;
  if (limit == null) return;

  const snap = await adminDb()
    .collection("users")
    .where("organizationId", "==", organizationId)
    .limit(500)
    .get();

  let clients = 0;
  for (const d of snap.docs) {
    const data = d.data() || {};
    const orgRole = String(data.organizationRole || "").trim();
    if (orgRole === "org_owner" || orgRole === "org_admin" || orgRole === "org_staff") continue;
    if (String(data.status || "").toLowerCase() === "deleted") continue;
    clients += 1;
  }

  if (clients >= limit) {
    throw new UsageLimitError(usageLimitReachedMessage("seats", limit));
  }
}

function isOpenInboundStatus(status: unknown): boolean {
  const value = String(status || "").trim().toLowerCase();
  return value !== "rejected" && value !== "cancelled" && value !== "canceled";
}

function addProductLookupKeys(keys: Set<string>, line: ProductSkuLine, fallbackId?: string) {
  const skuKey = productSkuKey({ sku: line.sku });
  const nameKey = productSkuKey({ productName: line.productName });
  const idKey = productSkuKey({ productId: line.productId || fallbackId });
  if (skuKey) keys.add(skuKey);
  if (nameKey) keys.add(nameKey);
  if (idKey) keys.add(idKey);
}

function productLineMatchesKeys(line: ProductSkuLine, keys: Set<string>): boolean {
  const skuKey = productSkuKey({ sku: line.sku });
  const nameKey = productSkuKey({ productName: line.productName });
  const idKey = productSkuKey({ productId: line.productId });
  return Boolean(
    (skuKey && keys.has(skuKey)) || (nameKey && keys.has(nameKey)) || (idKey && keys.has(idKey))
  );
}

async function loadClientProductSkuState(clientUserId: string): Promise<{
  used: number;
  lookupKeys: Set<string>;
}> {
  const lookupKeys = new Set<string>();
  const counted = new Set<string>();
  const userRef = adminDb().collection("users").doc(clientUserId);
  const [inventorySnap, requestSnap] = await Promise.all([
    userRef.collection("inventory").limit(500).get(),
    userRef.collection("inventoryRequests").limit(500).get(),
  ]);

  for (const doc of inventorySnap.docs) {
    const data = doc.data() || {};
    const inventoryType = String(data.inventoryType || "product").trim().toLowerCase();
    if (inventoryType && inventoryType !== "product") continue;
    const line = {
      sku: data.sku,
      productId: doc.id,
      productName: data.productName,
    };
    addProductLookupKeys(lookupKeys, line, doc.id);
    counted.add(productSkuKey(line) || `id:${doc.id}`);
  }

  for (const doc of requestSnap.docs) {
    const data = doc.data() || {};
    if (!isOpenInboundStatus(data.status)) continue;
    if (!isNewProductSkuLine(data as ProductSkuLine)) continue;
    const line = data as ProductSkuLine;
    if (productLineMatchesKeys(line, lookupKeys)) continue;
    addProductLookupKeys(lookupKeys, line);
    const key = productSkuKey(line);
    if (key) counted.add(key);
  }

  return { used: counted.size, lookupKeys };
}

/**
 * After the SKU cap, clients may restock existing products only.
 * Pending new-product inbounds count toward the cap.
 */
export async function assertClientProductSkuAllowed(input: {
  organizationId: string | null | undefined;
  clientUserId: string;
  lines: ProductSkuLine[];
}): Promise<{ used: number; limit: number | null }> {
  const limits = await loadOrganizationUsageLimits(input.organizationId);
  const limit = limits?.maxProductSkusPerUser ?? null;
  if (limit == null) return { used: 0, limit: null };

  const incoming: ProductSkuLine[] = [];
  const seen = new Set<string>();
  for (const line of input.lines) {
    if (!isNewProductSkuLine(line)) continue;
    const key = productSkuKey(line);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    incoming.push(line);
  }
  if (incoming.length === 0) return { used: 0, limit };

  const { used, lookupKeys } = await loadClientProductSkuState(input.clientUserId);
  const additional = incoming.filter((line) => !productLineMatchesKeys(line, lookupKeys)).length;
  if (used + additional > limit) {
    throw new UsageLimitError(usageLimitReachedMessage("products", limit));
  }
  return { used, limit };
}

async function countBuyLabelsThisMonth(clientUserId: string): Promise<number> {
  const { start, end } = calendarMonthBounds();
  const startMs = start.getTime();
  const endMs = end.getTime();
  const snap = await adminDb()
    .collection("users")
    .doc(clientUserId)
    .collection("labelPurchases")
    .limit(500)
    .get();
  let count = 0;
  for (const doc of snap.docs) {
    const data = doc.data() || {};
    const paymentStatus = String(data.paymentStatus || "").trim().toLowerCase();
    const status = String(data.status || "").trim().toLowerCase();
    if (paymentStatus !== "succeeded" && !COUNTED_LABEL_STATUSES.has(status)) continue;
    const ms = createdAtMs(data as Record<string, unknown>);
    if (ms >= startMs && ms <= endMs) count += 1;
  }
  return count;
}

/** White-label Buy Labels are charged on PrepCorex Stripe and capped per client. */
export async function assertClientBuyLabelPurchaseAllowed(input: {
  clientUserId: string;
  additionalCount?: number;
}): Promise<{ used: number; limit: number | null }> {
  const organizationId = await fetchOrganizationIdForUserAdmin(input.clientUserId);
  const limits = await loadOrganizationUsageLimits(organizationId);
  const limit = limits?.maxBuyLabelsPerUserPerMonth ?? null;
  if (limit == null) return { used: 0, limit: null };

  const add = Math.max(1, Math.floor(Number(input.additionalCount) || 1));
  const used = await countBuyLabelsThisMonth(input.clientUserId);
  if (used + add > limit) {
    throw new UsageLimitError(usageLimitReachedMessage("buy_labels", limit));
  }
  return { used, limit };
}

async function countStoreConnections(clientUserId: string): Promise<number> {
  const userRef = adminDb().collection("users").doc(clientUserId);
  const snaps = await Promise.all(
    STORE_CONNECTION_COLLECTIONS.map((name) => userRef.collection(name).limit(50).get())
  );
  return snaps.reduce((sum, snap) => sum + snap.size, 0);
}

/** Block a new store/account connection when the white-label cap is reached. Reconnects stay allowed. */
export async function assertClientStoreConnectionAllowed(input: {
  clientUserId: string;
  additionalCount?: number;
}): Promise<{ used: number; limit: number | null }> {
  const organizationId = await fetchOrganizationIdForUserAdmin(input.clientUserId);
  const limits = await loadOrganizationUsageLimits(organizationId);
  const limit = limits?.maxStoreConnectionsPerUser ?? null;
  if (limit == null) return { used: 0, limit: null };

  const add = Math.max(1, Math.floor(Number(input.additionalCount) || 1));
  const used = await countStoreConnections(input.clientUserId);
  if (used + add > limit) {
    throw new UsageLimitError(usageLimitReachedMessage("stores", limit));
  }
  return { used, limit };
}
