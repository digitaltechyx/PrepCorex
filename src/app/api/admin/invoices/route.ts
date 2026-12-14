import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireAdminOrPartnerOperator } from "@/lib/api-admin-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

export const dynamic = "force-dynamic";

/** Safety caps — this is a one-shot read used only as a fallback (no polling). */
const ORG_USER_LIMIT = 500;
const PER_USER_INVOICE_LIMIT = 300;

/** Marker for Firestore Timestamps so the browser can rebuild real `Timestamp` objects. */
const TS_KEY = "__ts";

function toJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return value;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isNaN(ms)
      ? null
      : { [TS_KEY]: [Math.floor(ms / 1000), (ms % 1000) * 1_000_000] };
  }
  if (Array.isArray(value)) return value.map(toJsonValue);

  const obj = value as Record<string, unknown>;
  if (
    typeof obj.seconds === "number" &&
    typeof obj.nanoseconds === "number" &&
    typeof obj.toMillis === "function"
  ) {
    return { [TS_KEY]: [obj.seconds, obj.nanoseconds] };
  }
  // DocumentReference → path string
  if (typeof obj.path === "string" && typeof obj.collection === "function") return obj.path;

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) out[k] = toJsonValue(v);
  return out;
}

/**
 * GET — invoices for every user in a white-label partner's organization (Admin SDK).
 *
 * Fallback for the Invoices page when the browser's Firestore rules reject a partner
 * operator's direct read of `users/{clientUid}/invoices`. One-shot and bounded.
 *
 * Partner operators are always scoped to their own organization. Platform staff must
 * pass `?organizationId=`.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdminOrPartnerOperator(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const orgId =
    auth.scope === "partner"
      ? String(auth.organizationId || "").trim()
      : String(request.nextUrl.searchParams.get("organizationId") || "").trim();
  if (!orgId || orgId === MASTER_ORGANIZATION_ID) {
    return NextResponse.json(
      { error: "organizationId is required for organization invoice reads." },
      { status: 400 }
    );
  }

  try {
    const db = adminDb();
    const usersSnap = await db
      .collection("users")
      .where("organizationId", "==", orgId)
      .limit(ORG_USER_LIMIT)
      .get();
    const userIds: string[] = usersSnap.docs.map((d) => String(d.id));
    // Partner operators always see their own account too (matches the client user list).
    if (auth.scope === "partner" && !userIds.includes(auth.uid)) userIds.push(auth.uid);

    let truncated = false;
    const invoicesByUser: Record<string, Record<string, unknown>[]> = {};

    // Bounded concurrency so a large org does not open hundreds of queries at once.
    for (let i = 0; i < userIds.length; i += 10) {
      const group = userIds.slice(i, i + 10);
      await Promise.all(
        group.map(async (userId: string) => {
          // Same ordering the Invoices page uses for its direct Firestore read.
          const snap = await db
            .collection("users")
            .doc(userId)
            .collection("invoices")
            .orderBy("createdAt", "desc")
            .limit(PER_USER_INVOICE_LIMIT + 1)
            .get();
          if (snap.docs.length > PER_USER_INVOICE_LIMIT) truncated = true;
          invoicesByUser[userId] = snap.docs.slice(0, PER_USER_INVOICE_LIMIT).map((d) => {
            const data = d.data() as Record<string, unknown>;
            return {
              ...(toJsonValue(data) as Record<string, unknown>),
              id: d.id,
              userId: String(data.userId || userId),
            };
          });
        })
      );
    }

    return NextResponse.json({
      success: true,
      organizationId: orgId,
      invoicesByUser,
      truncated,
    });
  } catch (e) {
    console.error("[GET /api/admin/invoices]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load invoices." },
      { status: 500 }
    );
  }
}
