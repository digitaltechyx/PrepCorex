import { NextRequest, NextResponse } from "next/server";
import { adminDb, adminFieldValue } from "@/lib/firebase-admin";
import { assertCanSubmitInboundForUser } from "@/lib/inbound-submit-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

export const dynamic = "force-dynamic";

type LineBody = {
  inventoryType?: string;
  productSubType?: string;
  productEntryMode?: string;
  productId?: string;
  productName?: string;
  sku?: string;
  quantity?: number;
  requestedQuantity?: number;
  color?: string;
  size?: string;
  variantLabel?: string;
  parentProductName?: string;
  containerSize?: string;
  retailIdentifier?: string;
  remarks?: string;
  imageUrl?: string;
  imageUrls?: string[];
  trackingNumber?: string;
  carrier?: string;
  unitLengthIn?: number;
  unitWidthIn?: number;
  unitHeightIn?: number;
  unitWeightLb?: number;
  expiryDate?: string | null;
};

/**
 * Admin / partner-admin inbound create via Admin SDK.
 * Avoids client Firestore rule edge cases when managing self or same-org clients.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const userId = String(body.userId || "").trim();
    const userName = String(body.userName || "").trim() || "Unknown User";
    const line = (body.line || {}) as LineBody;
    const productName = String(line.productName || "").trim();
    const quantity = Math.max(1, Math.floor(Number(line.quantity) || 0));

    if (!userId || !productName || !quantity) {
      return NextResponse.json(
        { error: "userId, productName, and quantity are required." },
        { status: 400 }
      );
    }

    const auth = await assertCanSubmitInboundForUser(request, userId);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const targetSnap = await adminDb().collection("users").doc(userId).get();
    if (!targetSnap.exists) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }
    const target = targetSnap.data() || {};
    const organizationId =
      String(target.organizationId || "").trim() || MASTER_ORGANIZATION_ID;

    const FieldValue = adminFieldValue();
    const payload: Record<string, unknown> = {
      userId,
      userName: userName || String(target.name || target.email || "Unknown User"),
      organizationId,
      inventoryType: String(line.inventoryType || "product"),
      productName,
      quantity,
      requestedQuantity: Math.max(
        1,
        Math.floor(Number(line.requestedQuantity) || quantity)
      ),
      status: "pending",
      addDate: FieldValue.serverTimestamp(),
      requestedAt: FieldValue.serverTimestamp(),
      requestedBy: auth.uid,
    };

    if (body.shipmentType) payload.shipmentType = String(body.shipmentType);
    if (body.loadContents) payload.loadContents = body.loadContents;
    if (body.productNotes) payload.productNotes = String(body.productNotes).trim();
    if (line.productSubType) payload.productSubType = String(line.productSubType);
    if (line.productEntryMode) payload.productEntryMode = String(line.productEntryMode);
    if (line.productId) payload.productId = String(line.productId);
    if (line.sku) payload.sku = String(line.sku);
    if (line.color) payload.color = String(line.color);
    if (line.size) payload.size = String(line.size);
    if (line.variantLabel) payload.variantLabel = String(line.variantLabel);
    if (line.parentProductName) payload.parentProductName = String(line.parentProductName);
    if (line.containerSize) payload.containerSize = String(line.containerSize);
    if (line.retailIdentifier) payload.retailIdentifier = String(line.retailIdentifier);
    if (line.remarks) payload.remarks = String(line.remarks);
    if (line.unitLengthIn != null) payload.unitLengthIn = Number(line.unitLengthIn);
    if (line.unitWidthIn != null) payload.unitWidthIn = Number(line.unitWidthIn);
    if (line.unitHeightIn != null) payload.unitHeightIn = Number(line.unitHeightIn);
    if (line.unitWeightLb != null) payload.unitWeightLb = Number(line.unitWeightLb);
    if (Array.isArray(line.imageUrls) && line.imageUrls.length > 0) {
      payload.imageUrls = line.imageUrls.map(String);
      payload.imageUrl = String(line.imageUrl || line.imageUrls[0]);
    } else if (line.imageUrl) {
      payload.imageUrl = String(line.imageUrl);
    }
    if (line.trackingNumber?.trim()) {
      payload.trackingNumber = String(line.trackingNumber).trim();
      if (line.carrier) payload.carrier = String(line.carrier);
    }

    const ref = await adminDb()
      .collection("users")
      .doc(userId)
      .collection("inventoryRequests")
      .add(payload);

    return NextResponse.json({
      success: true,
      batchId: null,
      requestIds: [ref.id],
    });
  } catch (e) {
    console.error("[POST /api/inbound/submit]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to submit inbound request." },
      { status: 500 }
    );
  }
}
