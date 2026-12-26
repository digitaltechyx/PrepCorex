import { NextRequest, NextResponse } from "next/server";
import { adminDb, adminFieldValue } from "@/lib/firebase-admin";
import { assertCanManageClientUser } from "@/lib/partner-client-auth";
import { isIntegrationInventorySource } from "@/lib/integration-inventory-sources";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { assertClientDisposeAllowed, UsageLimitError } from "@/lib/org-usage-limits-server";

export const dynamic = "force-dynamic";

/**
 * Admin / partner-admin dispose request on behalf of a client via Admin SDK
 * (same pattern as /api/product-returns/submit and /api/inbound/submit — white-label
 * operators ≈ org-scoped sub-admins). The request stays `pending` for normal processing.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const userId = String(body.userId || "").trim();
    const productId = String(body.productId || "").trim();
    const reason = String(body.reason || "").trim();
    const quantity = Math.floor(Number(body.quantity));

    if (!userId || !productId) {
      return NextResponse.json(
        { error: "userId and productId are required." },
        { status: 400 }
      );
    }
    if (!Number.isFinite(quantity) || quantity < 1) {
      return NextResponse.json({ error: "Quantity must be at least 1." }, { status: 400 });
    }
    if (!reason) {
      return NextResponse.json({ error: "Reason is required." }, { status: 400 });
    }

    const auth = await assertCanManageClientUser(request, userId);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    try {
      await assertClientDisposeAllowed({ clientUserId: userId, additionalCount: 1 });
    } catch (e) {
      if (e instanceof UsageLimitError) {
        return NextResponse.json({ error: e.message }, { status: e.status });
      }
      throw e;
    }

    const userRef = adminDb().collection("users").doc(userId);
    const productSnap = await userRef.collection("inventory").doc(productId).get();
    if (!productSnap.exists) {
      return NextResponse.json({ error: "Product not found for this user." }, { status: 404 });
    }
    const product = productSnap.data() || {};
    if (isIntegrationInventorySource(product.source)) {
      return NextResponse.json(
        { error: "Integration catalog items cannot be disposed here." },
        { status: 400 }
      );
    }
    const available = Number(product.quantity) || 0;
    if (quantity > available) {
      return NextResponse.json(
        { error: `Quantity must be between 1 and ${available}.` },
        { status: 400 }
      );
    }

    const FieldValue = adminFieldValue();
    const ref = await userRef.collection("disposeRequests").add({
      productId,
      productName: String(product.productName || ""),
      quantity,
      reason,
      status: "pending",
      ...(auth.organizationId && auth.organizationId !== MASTER_ORGANIZATION_ID
        ? { organizationId: auth.organizationId }
        : {}),
      requestedBy: auth.uid,
      requestedAt: FieldValue.serverTimestamp(),
    });

    return NextResponse.json({ success: true, requestId: ref.id });
  } catch (e) {
    console.error("[POST /api/dispose-requests/submit]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to create dispose request." },
      { status: 500 }
    );
  }
}
