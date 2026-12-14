import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireAdminOrPartnerOperator } from "@/lib/api-admin-auth";
import { assertCanManageClientUser } from "@/lib/partner-client-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { toFirestoreJson } from "@/lib/firestore-json-server";
import {
  CLIENT_COLLECTION_DEFAULT_LIMIT,
  CLIENT_COLLECTION_MAX_LIMIT,
  CLIENT_COLLECTION_ORG_PER_USER_LIMIT,
  isPartnerReadableClientCollection,
} from "@/lib/partner-client-collections";

export const dynamic = "force-dynamic";

function parseLimit(raw: string | null, fallback: number, max: number): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(n, max);
}

/**
 * Admin SDK read of per-client subcollections for white-label partner operators
 * (and platform admins). Same idea as /api/admin/notifications: partners must not
 * depend on client-side Firestore rules / collectionGroup for same-org client data.
 *
 * One-shot, bounded reads only — no listeners, no polling.
 *
 *  - `?collection=inventory&userId={uid}`        → one client (must be in the actor's org)
 *  - `?collection=productReturns&scope=org`      → every user in the partner's org
 *    (platform staff must also pass `organizationId`)
 */
export async function GET(request: NextRequest) {
  try {
    const sp = request.nextUrl.searchParams;
    const collectionName = String(sp.get("collection") || "").trim();
    if (!isPartnerReadableClientCollection(collectionName)) {
      return NextResponse.json({ error: "Unsupported collection." }, { status: 400 });
    }

    const scope = String(sp.get("scope") || "").trim().toLowerCase();

    if (scope === "org") {
      const auth = await requireAdminOrPartnerOperator(request);
      if (!auth.ok) {
        return NextResponse.json({ error: auth.error }, { status: auth.status });
      }

      const orgId =
        auth.scope === "partner"
          ? String(auth.organizationId || "").trim()
          : String(sp.get("organizationId") || "").trim();
      if (!orgId || orgId === MASTER_ORGANIZATION_ID) {
        return NextResponse.json(
          { error: "organizationId is required for organization-wide reads." },
          { status: 400 }
        );
      }

      const perUserLimit = parseLimit(
        sp.get("limit"),
        CLIENT_COLLECTION_ORG_PER_USER_LIMIT,
        CLIENT_COLLECTION_ORG_PER_USER_LIMIT
      );

      const usersSnap = await adminDb()
        .collection("users")
        .where("organizationId", "==", orgId)
        .limit(500)
        .get();
      const userIds: string[] = usersSnap.docs.map((d: { id: string }) => d.id);
      if (auth.scope === "partner" && !userIds.includes(auth.uid)) userIds.push(auth.uid);

      const rows: Record<string, unknown>[] = [];
      let truncated = false;

      await Promise.all(
        userIds.map(async (userId) => {
          const snap = await adminDb()
            .collection("users")
            .doc(userId)
            .collection(collectionName)
            .limit(perUserLimit + 1)
            .get();
          const docs = snap.docs as Array<{ id: string; data: () => Record<string, unknown> }>;
          if (docs.length > perUserLimit) truncated = true;
          for (const d of docs.slice(0, perUserLimit)) {
            rows.push({
              id: d.id,
              ...(toFirestoreJson(d.data()) as Record<string, unknown>),
              ownerUserId: userId,
            });
          }
        })
      );

      return NextResponse.json({
        success: true,
        organizationId: orgId,
        collection: collectionName,
        rows,
        truncated,
      });
    }

    const userId = String(sp.get("userId") || "").trim();
    if (!userId) {
      return NextResponse.json({ error: "userId is required." }, { status: 400 });
    }

    // Same gate as inbound/returns submit: platform staff, self, or same-org partner.
    // Reads never auto-heal a missing organizationId.
    const auth = await assertCanManageClientUser(request, userId, {
      autoHealOrganizationId: false,
    });
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const limit = parseLimit(
      sp.get("limit"),
      CLIENT_COLLECTION_DEFAULT_LIMIT,
      CLIENT_COLLECTION_MAX_LIMIT
    );

    const snap = await adminDb()
      .collection("users")
      .doc(userId)
      .collection(collectionName)
      .limit(limit + 1)
      .get();
    const docs = snap.docs as Array<{ id: string; data: () => Record<string, unknown> }>;
    const truncated = docs.length > limit;

    return NextResponse.json({
      success: true,
      userId,
      collection: collectionName,
      rows: docs.slice(0, limit).map((d) => ({
        id: d.id,
        ...(toFirestoreJson(d.data()) as Record<string, unknown>),
      })),
      truncated,
    });
  } catch (e) {
    console.error("[GET /api/admin/client-collection]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load client data." },
      { status: 500 }
    );
  }
}
