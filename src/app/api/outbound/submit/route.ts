import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { assertCanManageClientUser } from "@/lib/partner-client-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import {
  OutboundSubmitError,
  createOutboundRequestAdmin,
  prepareOutboundRequestData,
} from "@/lib/outbound-submit-server";
import {
  assertClientMonthlyUsageAllowed,
  UsageLimitError,
} from "@/lib/org-usage-limits-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Create an outbound shipment request + reserve client inventory via the Admin SDK.
 *
 * Same intent as /api/inbound/submit: white-label partner operators act like org-scoped
 * sub-admins, so browser Firestore rules (organizationId on the client doc, etc.) cannot
 * block the create. Platform admins and the client themselves are also accepted.
 *
 * Body: { userId, requestData } — Firestore Timestamps encoded as `{ __ts: millis }`.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const userId = String(body.userId || "").trim();
    const rawRequest = body.requestData;

    if (!userId || !rawRequest || typeof rawRequest !== "object" || Array.isArray(rawRequest)) {
      return NextResponse.json({ error: "userId and requestData are required." }, { status: 400 });
    }

    const auth = await assertCanManageClientUser(request, userId);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const targetSnap = await adminDb().collection("users").doc(userId).get();
    if (!targetSnap.exists) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }
    const target = targetSnap.data() || {};
    const organizationId =
      auth.organizationId || String(target.organizationId || "").trim() || MASTER_ORGANIZATION_ID;

    try {
      const actorSnap = await adminDb().collection("users").doc(auth.uid).get();
      await assertClientMonthlyUsageAllowed({
        organizationId,
        clientUserId: userId,
        kind: "outbound",
        actor: actorSnap.exists ? actorSnap.data() || {} : {},
      });
    } catch (e) {
      if (e instanceof UsageLimitError) {
        return NextResponse.json({ error: e.message }, { status: e.status });
      }
      throw e;
    }

    const requestData = prepareOutboundRequestData({
      raw: rawRequest as Record<string, unknown>,
      clientUserId: userId,
      clientName: String(target.name || target.email || "Unknown User"),
      organizationId,
      actorUid: auth.uid,
      scope: auth.scope,
    });

    const created = await createOutboundRequestAdmin({ clientUserId: userId, requestData });
    return NextResponse.json({
      success: true,
      requestId: created.requestId,
      reservedProductIds: created.reservedProductIds,
    });
  } catch (e) {
    console.error("[POST /api/outbound/submit]", e);
    if (e instanceof OutboundSubmitError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    // Reserve errors ("Not enough stock…") are plain Errors; Firestore/gRPC errors carry a code.
    const hasCode = typeof (e as { code?: unknown } | null)?.code !== "undefined";
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to submit outbound request." },
      { status: hasCode ? 500 : 400 }
    );
  }
}
