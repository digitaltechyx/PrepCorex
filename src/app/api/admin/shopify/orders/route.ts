import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { ShopifyReconnectRequired } from "@/lib/shopify-access-token";
import {
  loadAdminShopifyOrdersFromCache,
  syncAdminShopifyOrdersLive,
} from "@/lib/shopify-admin-orders";
import { requireAdminOrPartnerOperator } from "@/lib/api-admin-auth";
import {
  canCallerAccessMarketplaceUser,
  listOrganizationUserIds,
} from "@/lib/marketplace-user-access";

export const dynamic = "force-dynamic";

async function resolveOrderScope(
  auth: { uid: string; scope: "platform" | "partner"; organizationId: string | null },
  userId: string
): Promise<{ userId?: string; allowedOwnerIds?: string[] } | NextResponse> {
  if (auth.scope !== "partner") {
    return { userId: userId === "all" ? undefined : userId };
  }
  const orgId = String(auth.organizationId || "").trim();
  const allowedOwnerIds = await listOrganizationUserIds(orgId);
  if (!allowedOwnerIds.includes(auth.uid)) allowedOwnerIds.push(auth.uid);
  if (userId !== "all") {
    if (!(await canCallerAccessMarketplaceUser(auth.uid, userId))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return { userId, allowedOwnerIds };
  }
  return { allowedOwnerIds };
}

/**
 * GET /api/admin/shopify/orders?userId=all|{uid}&source=live|cache
 * Admin dashboard: Shopify orders for platform staff, or same-org clients for partners.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdminOrPartnerOperator(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const { searchParams } = new URL(request.url);
  const userId = searchParams.get("userId")?.trim() || "all";
  const source = searchParams.get("source")?.trim() || "cache";
  const scope = await resolveOrderScope(auth, userId);
  if (scope instanceof NextResponse) return scope;

  try {
    const db = adminDb();
    if (source === "live") {
      const result = await syncAdminShopifyOrdersLive(db, scope);
      return NextResponse.json({
        orders: result.orders,
        source: "live",
        syncedUsers: result.syncedUsers,
        errors: result.errors,
      });
    }

    const orders = await loadAdminShopifyOrdersFromCache(db, scope);
    return NextResponse.json({ orders, source: "cache" });
  } catch (err: unknown) {
    if (err instanceof ShopifyReconnectRequired) {
      return NextResponse.json({ error: err.message, reconnect: true }, { status: 401 });
    }
    console.error("[admin/shopify/orders GET]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
    );
  }
}

/** POST: live sync for admin dashboard (all clients or one). */
export async function POST(request: NextRequest) {
  const auth = await requireAdminOrPartnerOperator(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const body = await request.json().catch(() => ({}));
  const userId =
    String(body.userId || new URL(request.url).searchParams.get("userId") || "all").trim() || "all";
  const scope = await resolveOrderScope(auth, userId);
  if (scope instanceof NextResponse) return scope;

  try {
    const result = await syncAdminShopifyOrdersLive(adminDb(), scope);
    return NextResponse.json({
      ok: true,
      orders: result.orders,
      syncedUsers: result.syncedUsers,
      errors: result.errors,
    });
  } catch (err: unknown) {
    console.error("[admin/shopify/orders POST]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
    );
  }
}
