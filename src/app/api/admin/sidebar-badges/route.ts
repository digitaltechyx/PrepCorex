import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireAdminOrPartnerOperator } from "@/lib/api-admin-auth";
import { countPendingRequests } from "@/lib/admin-dashboard-summary-server";
import { getUserRoles } from "@/lib/permissions";
import type { UserProfile } from "@/types";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type SidebarBadgesPayload = {
  pendingRequestsCount: number;
  pendingInvoicesCount: number;
  pendingDocumentRequestsCount: number;
  pendingUsersCount: number;
  pendingCommissionAgentsCount: number;
  unfulfilledShopifyOrdersCount: number;
  unfulfilledEbayOrdersCount: number;
  pendingLabelsCount: number;
};

const BADGE_CACHE_MS = 45_000;
const badgeCache = new Map<string, { value: SidebarBadgesPayload; storedAt: number }>();

/**
 * Org-scoped sidebar badge counts for white-label partner admins (and platform staff).
 * Uses Admin SDK so partner clients are not blocked by collectionGroup + missing organizationId
 * fields (same reason the Notifications page uses /api/admin/notifications).
 *
 * Cost: sidebar polls ~every 90s while the tab is visible; responses are cached ~45s per caller.
 * Not a Cloud Scheduler / every-minute job.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdminOrPartnerOperator(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const cacheKey =
    auth.scope === "partner"
      ? `partner:${auth.organizationId}:${auth.uid}`
      : `platform:${auth.uid}`;
  const cached = badgeCache.get(cacheKey);
  if (cached && Date.now() - cached.storedAt < BADGE_CACHE_MS) {
    return NextResponse.json(cached.value);
  }

  try {
    const db = adminDb();
    let userIds: string[] = [];
    let pendingUsersCount = 0;
    let pendingCommissionAgentsCount = 0;

    if (auth.scope === "partner") {
      const orgId = auth.organizationId;
      const usersSnap = await db
        .collection("users")
        .where("organizationId", "==", orgId)
        .limit(500)
        .get();
      userIds = usersSnap.docs.map((d) => d.id);
      if (!userIds.includes(auth.uid)) userIds.push(auth.uid);

      for (const d of usersSnap.docs) {
        const data = { ...(d.data() as UserProfile), uid: d.id };
        if (data.status === "pending") {
          pendingUsersCount += 1;
          if (getUserRoles(data).includes("commission_agent")) {
            pendingCommissionAgentsCount += 1;
          }
        }
      }
    } else {
      const { resolveClientUserIdsForDashboard } = await import(
        "@/lib/admin-dashboard-finance-server"
      );
      const resolved = await resolveClientUserIdsForDashboard(auth.uid);
      userIds = resolved.userIds;
    }

    const allowed = new Set(userIds);
    const pendingRequestsCount =
      allowed.size > 0 ? await countPendingRequests(allowed) : 0;

    let pendingInvoicesCount = 0;
    let pendingDocumentRequestsCount = 0;
    const uidFromPath = (path: string) => {
      const parts = path.split("/");
      return parts[0] === "users" ? parts[1] || "" : "";
    };
    try {
      const [invSnap, docSnap] = await Promise.all([
        db.collectionGroup("invoices").where("status", "in", ["pending", "Pending"]).get(),
        db
          .collectionGroup("documentRequests")
          .where("status", "in", ["pending", "Pending"])
          .get(),
      ]);
      for (const d of invSnap.docs) {
        if (allowed.has(uidFromPath(d.ref.path))) pendingInvoicesCount += 1;
      }
      for (const d of docSnap.docs) {
        if (allowed.has(uidFromPath(d.ref.path))) pendingDocumentRequestsCount += 1;
      }
    } catch (e) {
      console.warn("[sidebar-badges] invoice/document count failed", e);
    }

    const payload: SidebarBadgesPayload = {
      pendingRequestsCount,
      pendingInvoicesCount,
      pendingDocumentRequestsCount,
      pendingUsersCount,
      pendingCommissionAgentsCount,
      unfulfilledShopifyOrdersCount: 0,
      unfulfilledEbayOrdersCount: 0,
      pendingLabelsCount: 0,
    };
    badgeCache.set(cacheKey, { value: payload, storedAt: Date.now() });
    return NextResponse.json(payload);
  } catch (e) {
    console.error("[GET /api/admin/sidebar-badges]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load sidebar badges." },
      { status: 500 }
    );
  }
}
