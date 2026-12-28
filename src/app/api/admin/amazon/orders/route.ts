import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import {
  loadAdminAmazonOrdersFromCache,
  syncAdminAmazonOrdersLive,
} from "@/lib/amazon-admin-orders";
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
      const result = await syncAdminAmazonOrdersLive(db, scope);
      return NextResponse.json({
        orders: result.orders,
        source: "live",
        syncedUsers: result.syncedUsers,
        errors: result.errors,
      });
    }

    const orders = await loadAdminAmazonOrdersFromCache(db, scope);
    return NextResponse.json({ orders, source: "cache" });
  } catch (err: unknown) {
    console.error("[admin/amazon/orders GET]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdminOrPartnerOperator(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const body = await request.json().catch(() => ({}));
  const userId = String(body.userId || "all").trim() || "all";
  const scope = await resolveOrderScope(auth, userId);
  if (scope instanceof NextResponse) return scope;

  try {
    const result = await syncAdminAmazonOrdersLive(adminDb(), scope);
    return NextResponse.json({
      ok: true,
      synced: result.orders.length,
      orders: result.orders,
      syncedUsers: result.syncedUsers,
      errors: result.errors,
    });
  } catch (err: unknown) {
    console.error("[admin/amazon/orders POST]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
    );
  }
}
