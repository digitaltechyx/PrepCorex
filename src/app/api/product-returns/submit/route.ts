import { NextRequest, NextResponse } from "next/server";
import { adminDb, adminFieldValue } from "@/lib/firebase-admin";
import { assertCanManageClientUser } from "@/lib/partner-client-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import {
  assertClientProductReturnAllowed,
  UsageLimitError,
} from "@/lib/org-usage-limits-server";

export const dynamic = "force-dynamic";

/**
 * Admin / partner-admin product return create via Admin SDK
 * (same pattern as inbound submit — white-label operators = org-scoped sub-admins).
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const userId = String(body.userId || "").trim();
    const payload = (body.payload && typeof body.payload === "object"
      ? body.payload
      : {}) as Record<string, unknown>;

    if (!userId) {
      return NextResponse.json({ error: "userId is required." }, { status: 400 });
    }

    const auth = await assertCanManageClientUser(request, userId);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    try {
      await assertClientProductReturnAllowed({
        clientUserId: userId,
        additionalCount: 1,
        returnType: String(payload.type || payload.returnType || ""),
        lines: [
          {
            inventoryType: "product",
            productSubType: String(payload.type || "") === "new" ? "new" : "restock",
            productId: String(payload.productId || ""),
            sku: String(payload.sku || payload.newProductSku || ""),
            productName: String(payload.productName || payload.newProductName || ""),
          },
        ],
      });
    } catch (e) {
      if (e instanceof UsageLimitError) {
        return NextResponse.json({ error: e.message }, { status: e.status });
      }
      throw e;
    }

    const FieldValue = adminFieldValue();
    const organizationId =
      auth.organizationId ||
      String(payload.organizationId || "").trim() ||
      MASTER_ORGANIZATION_ID;

    const doc: Record<string, unknown> = {
      ...payload,
      userId,
      organizationId,
      status: String(payload.status || "pending"),
      requestedBy: auth.uid,
      createdAt: payload.createdAt || FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };

    // Prefer server timestamps over client Timestamp blobs in JSON.
    if (payload.createdAt && typeof payload.createdAt === "object") {
      doc.createdAt = FieldValue.serverTimestamp();
    }

    const ref = await adminDb()
      .collection("users")
      .doc(userId)
      .collection("productReturns")
      .add(doc);

    return NextResponse.json({
      success: true,
      returnId: ref.id,
      autoApproved: auth.scope === "partner" || auth.scope === "platform",
    });
  } catch (e) {
    console.error("[POST /api/product-returns/submit]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to submit product return." },
      { status: 500 }
    );
  }
}
