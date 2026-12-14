import { adminDb } from "@/lib/firebase-admin";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import {
  calendarMonthBounds,
  normalizeUsageLimits,
  usageLimitReachedMessage,
} from "@/lib/org-usage-limits";
import type { OrganizationUsageLimits } from "@/types";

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
