import { adminDb } from "@/lib/firebase-admin";
import { MASTER_ORGANIZATION_ID, isWhiteLabelOrganizationId } from "@/lib/organization-constants";
import {
  calendarMonthBounds,
  effectivePeriodLimit,
  isNewProductSkuLine,
  productSkuKey,
  resolvePartnerUsageLimits,
  usageLimitReachedMessage,
  type ProductSkuLine,
} from "@/lib/org-usage-limits";
import { fetchOrganizationIdForUserAdmin } from "@/lib/organization-tenancy-server";
import type { OrganizationUsageLimits, UsageLimitPeriod } from "@/types";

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
  if (!snap.exists) return resolvePartnerUsageLimits(null);
  return resolvePartnerUsageLimits(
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

function inPeriod(ms: number, period: UsageLimitPeriod | null | undefined): boolean {
  if (period === "lifetime" || period == null) return true;
  if (period === "unlimited") return false;
  const { start, end } = calendarMonthBounds();
  return ms >= start.getTime() && ms <= end.getTime();
}

async function countUserSubcollection(
  userId: string,
  collectionName: string,
  period: UsageLimitPeriod | null | undefined
): Promise<number> {
  const snap = await adminDb()
    .collection("users")
    .doc(userId)
    .collection(collectionName)
    .limit(500)
    .get();
  let count = 0;
  for (const d of snap.docs) {
    const ms = createdAtMs(d.data() as Record<string, unknown>);
    if (inPeriod(ms, period)) count += 1;
  }
  return count;
}

async function countQuarantineRequests(
  userId: string,
  period: UsageLimitPeriod | null | undefined
): Promise<number> {
  const snap = await adminDb()
    .collection("quarantineRequests")
    .where("userId", "==", userId)
    .limit(500)
    .get();
  let count = 0;
  for (const d of snap.docs) {
    const ms = createdAtMs(d.data() as Record<string, unknown>);
    if (inPeriod(ms, period)) count += 1;
  }
  return count;
}

/**
 * Block when Super Admin set a per-user inbound/outbound cap on this white-label org.
 * Master / unlimited → no-op. Cap applies to the client account even when staff submit for them.
 */
export async function assertClientMonthlyUsageAllowed(input: {
  organizationId: string | null | undefined;
  clientUserId: string;
  kind: "inbound" | "outbound";
  additionalCount?: number;
  actor?: Record<string, unknown> | null;
}): Promise<{ used: number; limit: number | null }> {
  const limits = await loadOrganizationUsageLimits(input.organizationId);
  const period =
    input.kind === "inbound" ? limits?.inboundLimitPeriod : limits?.outboundLimitPeriod;
  const limit = effectivePeriodLimit(
    input.kind === "inbound" ? limits?.maxInboundsPerUser : limits?.maxOutboundsPerUser,
    period
  );

  if (limit == null) return { used: 0, limit: null };

  const add = Math.max(1, Math.floor(Number(input.additionalCount) || 1));
  const collectionName = input.kind === "inbound" ? "inventoryRequests" : "shipmentRequests";
  const used = await countUserSubcollection(input.clientUserId, collectionName, period);
  if (used + add > limit) {
    throw new UsageLimitError(usageLimitReachedMessage(input.kind, limit, period));
  }
  return { used, limit };
}

function isCountedClientUser(data: Record<string, unknown>): boolean {
  const orgRole = String(data.organizationRole || "").trim();
  if (orgRole === "org_owner" || orgRole === "org_admin" || orgRole === "org_staff") return false;
  if (String(data.status || "").toLowerCase() === "deleted") return false;
  const roles = Array.isArray(data.roles) ? data.roles.map((r: unknown) => String(r)) : [];
  if (
    roles.includes("commission_agent") &&
    !roles.includes("user") &&
    String(data.role || "") === "commission_agent"
  ) {
    return false;
  }
  return true;
}

async function countOrganizationClients(
  organizationId: string,
  opts?: { approvedOnly?: boolean; excludeUid?: string | null }
): Promise<number> {
  const snap = await adminDb()
    .collection("users")
    .where("organizationId", "==", organizationId)
    .limit(500)
    .get();

  let clients = 0;
  for (const d of snap.docs) {
    if (opts?.excludeUid && d.id === opts.excludeUid) continue;
    const data = (d.data() || {}) as Record<string, unknown>;
    if (!isCountedClientUser(data)) continue;
    if (opts?.approvedOnly && String(data.status || "").toLowerCase() !== "approved") continue;
    clients += 1;
  }
  return clients;
}

export async function assertClientSeatAvailable(organizationId: string): Promise<void> {
  if (!isWhiteLabelOrganizationId(organizationId)) return;
  const limits = await loadOrganizationUsageLimits(organizationId);
  const limit = limits?.maxClientUsers ?? null;
  if (limit == null) return;
  const clients = await countOrganizationClients(organizationId);
  if (clients >= limit) {
    throw new UsageLimitError(usageLimitReachedMessage("seats", limit));
  }
}

/** Approval uses approved clients only, so pending signups do not consume the last open seat. */
export async function assertClientSeatAvailableForApproval(
  organizationId: string,
  excludeUid?: string | null
): Promise<void> {
  if (!isWhiteLabelOrganizationId(organizationId)) return;
  const limits = await loadOrganizationUsageLimits(organizationId);
  const limit = limits?.maxClientUsers ?? null;
  if (limit == null) return;
  const clients = await countOrganizationClients(organizationId, {
    approvedOnly: true,
    excludeUid,
  });
  if (clients >= limit) {
    throw new UsageLimitError(usageLimitReachedMessage("seats", limit));
  }
}

export async function assertAffiliateSlotAvailable(
  organizationId: string,
  excludeUid?: string | null
): Promise<void> {
  if (!isWhiteLabelOrganizationId(organizationId)) return;
  const limits = await loadOrganizationUsageLimits(organizationId);
  const limit = limits?.maxAffiliates ?? 0;
  if (limit == null) return;

  const snap = await adminDb()
    .collection("users")
    .where("organizationId", "==", organizationId)
    .limit(500)
    .get();

  let agents = 0;
  for (const d of snap.docs) {
    if (excludeUid && d.id === excludeUid) continue;
    const data = d.data() || {};
    if (String(data.status || "").toLowerCase() === "deleted") continue;
    const roles = Array.isArray(data.roles) ? data.roles.map((r: unknown) => String(r)) : [];
    if (String(data.role || "") === "commission_agent" || roles.includes("commission_agent")) {
      agents += 1;
    }
  }

  if (agents >= limit) {
    throw new UsageLimitError(usageLimitReachedMessage("affiliates", limit));
  }
}

export async function assertAffiliateOnboardingAllowed(organizationId: string): Promise<void> {
  if (!isWhiteLabelOrganizationId(organizationId)) return;
  const snap = await adminDb().collection("organizations").doc(organizationId).get();
  const pack = snap.data()?.featurePack;
  const allowed = Array.isArray(pack?.allowedFeatures) ? pack.allowedFeatures : [];
  if (!allowed.includes("manage_affiliate")) {
    throw new UsageLimitError("Contact the sales team.");
  }
  await assertAffiliateSlotAvailable(organizationId);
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
  inStockKeys: Set<string>;
  reservedKeys: Set<string>;
}> {
  const inStockKeys = new Set<string>();
  const reservedKeys = new Set<string>();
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
    const qty = Number(data.quantity);
    if (Number.isFinite(qty) && qty <= 0) continue;
    const line = {
      sku: data.sku,
      productId: doc.id,
      productName: data.productName,
    };
    addProductLookupKeys(inStockKeys, line, doc.id);
    addProductLookupKeys(reservedKeys, line, doc.id);
    counted.add(productSkuKey(line) || `id:${doc.id}`);
  }

  for (const doc of requestSnap.docs) {
    const data = doc.data() || {};
    if (!isOpenInboundStatus(data.status)) continue;
    if (!isNewProductSkuLine(data as ProductSkuLine)) continue;
    const line = data as ProductSkuLine;
    if (productLineMatchesKeys(line, reservedKeys)) continue;
    addProductLookupKeys(reservedKeys, line);
    const key = productSkuKey(line);
    if (key) counted.add(key);
  }

  return { used: counted.size, inStockKeys, reservedKeys };
}

/**
 * SKU cap is current in-stock products. Restock of an in-stock SKU stays allowed.
 * A zero-qty or deleted SKU needs a free slot before it can come back into stock.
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
    const inventoryType = String(line.inventoryType || "product").trim().toLowerCase();
    if (inventoryType && inventoryType !== "product") continue;
    const key = productSkuKey(line);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    incoming.push(line);
  }
  if (incoming.length === 0) return { used: 0, limit };

  const { used, inStockKeys, reservedKeys } = await loadClientProductSkuState(input.clientUserId);
  const additional = incoming.filter((line) => !productLineMatchesKeys(line, inStockKeys)).length;
  const alreadyReserved = incoming.filter(
    (line) =>
      !productLineMatchesKeys(line, inStockKeys) && productLineMatchesKeys(line, reservedKeys)
  ).length;
  if (used + additional - alreadyReserved > limit) {
    throw new UsageLimitError(usageLimitReachedMessage("products", limit));
  }
  return { used, limit };
}

async function sumBuyLabelsSpendCents(clientUserId: string): Promise<number> {
  const snap = await adminDb()
    .collection("users")
    .doc(clientUserId)
    .collection("labelPurchases")
    .limit(500)
    .get();
  let cents = 0;
  for (const doc of snap.docs) {
    const data = doc.data() || {};
    const paymentStatus = String(data.paymentStatus || "").trim().toLowerCase();
    const status = String(data.status || "").trim().toLowerCase();
    if (paymentStatus !== "succeeded" && !COUNTED_LABEL_STATUSES.has(status)) continue;
    cents += Math.max(0, Math.floor(Number(data.paymentAmount) || 0));
  }
  return cents;
}

/** White-label Buy Labels spend cap in dollars, plus optional legacy monthly count. */
export async function assertClientBuyLabelPurchaseAllowed(input: {
  clientUserId: string;
  additionalCount?: number;
  additionalAmountCents?: number;
}): Promise<{ used: number; limit: number | null }> {
  const organizationId = await fetchOrganizationIdForUserAdmin(input.clientUserId);
  const limits = await loadOrganizationUsageLimits(organizationId);
  if (!limits) return { used: 0, limit: null };

  const spendLimit = limits.maxBuyLabelsSpendDollars;
  if (spendLimit != null) {
    const usedCents = await sumBuyLabelsSpendCents(input.clientUserId);
    const addCents = Math.max(0, Math.floor(Number(input.additionalAmountCents) || 0));
    if (usedCents + addCents > Math.round(spendLimit * 100)) {
      throw new UsageLimitError(usageLimitReachedMessage("buy_labels", spendLimit));
    }
    return { used: usedCents / 100, limit: spendLimit };
  }

  const countLimit = limits.maxBuyLabelsPerUserPerMonth ?? null;
  if (countLimit == null) return { used: 0, limit: null };
  const add = Math.max(1, Math.floor(Number(input.additionalCount) || 1));
  const used = await countUserSubcollection(input.clientUserId, "labelPurchases", "monthly");
  if (used + add > countLimit) {
    throw new UsageLimitError(
      `Buy Labels limit reached (${countLimit} per month). Contact the sales team.`
    );
  }
  return { used, limit: countLimit };
}

async function countStoreConnections(clientUserId: string): Promise<number> {
  const userRef = adminDb().collection("users").doc(clientUserId);
  const snaps = await Promise.all(
    STORE_CONNECTION_COLLECTIONS.map((name) => userRef.collection(name).limit(50).get())
  );
  return snaps.reduce((sum, snap) => sum + snap.size, 0);
}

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

export async function assertClientDisposeAllowed(input: {
  clientUserId: string;
  additionalCount?: number;
}): Promise<{ used: number; limit: number | null }> {
  const organizationId = await fetchOrganizationIdForUserAdmin(input.clientUserId);
  const limits = await loadOrganizationUsageLimits(organizationId);
  const period = limits?.disposeLimitPeriod;
  const limit = effectivePeriodLimit(limits?.maxDisposePerUser, period);
  if (limit == null) return { used: 0, limit: null };
  const add = Math.max(1, Math.floor(Number(input.additionalCount) || 1));
  const used = await countUserSubcollection(input.clientUserId, "disposeRequests", period);
  const batches = await countUserSubcollection(input.clientUserId, "disposeBatches", period);
  if (used + batches + add > limit) {
    throw new UsageLimitError(usageLimitReachedMessage("dispose", limit, period));
  }
  return { used: used + batches, limit };
}

export async function assertClientQuarantineAllowed(input: {
  clientUserId: string;
  additionalCount?: number;
}): Promise<{ used: number; limit: number | null }> {
  const organizationId = await fetchOrganizationIdForUserAdmin(input.clientUserId);
  const limits = await loadOrganizationUsageLimits(organizationId);
  const period = limits?.quarantineLimitPeriod;
  const limit = effectivePeriodLimit(limits?.maxQuarantinePerUser, period);
  if (limit == null) return { used: 0, limit: null };
  const add = Math.max(1, Math.floor(Number(input.additionalCount) || 1));
  const used = await countQuarantineRequests(input.clientUserId, period);
  if (used + add > limit) {
    throw new UsageLimitError(usageLimitReachedMessage("quarantine", limit, period));
  }
  return { used, limit };
}

export async function assertClientProductReturnAllowed(input: {
  clientUserId: string;
  additionalCount?: number;
  returnType?: "existing" | "new" | string | null;
  lines?: ProductSkuLine[];
}): Promise<{ used: number; limit: number | null }> {
  const organizationId = await fetchOrganizationIdForUserAdmin(input.clientUserId);
  const limits = await loadOrganizationUsageLimits(organizationId);
  const period = limits?.productReturnsLimitPeriod;
  const limit = effectivePeriodLimit(limits?.maxProductReturnsPerUser, period);
  const add = Math.max(1, Math.floor(Number(input.additionalCount) || 1));

  if (limit != null) {
    const used = await countUserSubcollection(input.clientUserId, "productReturns", period);
    if (used + add > limit) {
      throw new UsageLimitError(usageLimitReachedMessage("returns", limit, period));
    }
  }

  if (String(input.returnType || "").toLowerCase() === "new") {
    await assertClientProductSkuAllowed({
      organizationId,
      clientUserId: input.clientUserId,
      lines:
        input.lines && input.lines.length > 0
          ? input.lines
          : [{ inventoryType: "product", productSubType: "new" }],
    });
  }

  return { used: 0, limit };
}

export async function assertPartnerTrackerAddAllowed(input: {
  organizationId: string;
  kind: "inbound" | "outbound";
}): Promise<void> {
  if (!isWhiteLabelOrganizationId(input.organizationId)) return;
  const limits = await loadOrganizationUsageLimits(input.organizationId);
  const limit =
    input.kind === "inbound"
      ? limits?.maxInboundTrackerEntries ?? null
      : limits?.maxOutboundTrackerEntries ?? null;
  if (limit == null) return;

  const collectionName = input.kind === "inbound" ? "inboundTracker" : "outboundTracker";
  const snap = await adminDb()
    .collection("organizations")
    .doc(input.organizationId)
    .collection(collectionName)
    .limit(500)
    .get();
  if (snap.size >= limit) {
    throw new UsageLimitError(
      usageLimitReachedMessage(
        input.kind === "inbound" ? "inbound_tracker" : "outbound_tracker",
        limit
      )
    );
  }
}

export async function loadPartnerBuyLabelsMarkupDollars(
  organizationId: string | null | undefined
): Promise<number | null> {
  const limits = await loadOrganizationUsageLimits(organizationId);
  return limits?.buyLabelsMarkupDollars ?? null;
}
