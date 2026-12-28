import { NextRequest, NextResponse } from "next/server";
import { adminDb, adminFieldValue } from "@/lib/firebase-admin";
import { assertCanManageClientUser } from "@/lib/partner-client-auth";
import { isAdminLikeUserDoc, isPartnerOrgOperatorDoc } from "@/lib/api-admin-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import {
  assertClientMonthlyUsageAllowed,
  assertClientProductSkuAllowed,
  UsageLimitError,
} from "@/lib/org-usage-limits-server";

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
 * Platform admins and partner operators auto-approve (agency full control).
 * Regular clients creating for themselves stay pending.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const userId = String(body.userId || "").trim();
    const userName = String(body.userName || "").trim() || "Unknown User";
    const line = (body.line || {}) as LineBody;
    const productName = String(line.productName || "").trim();
    const quantity = Math.max(1, Math.floor(Number(line.quantity) || 0));
    const inventoryType = String(line.inventoryType || "product").trim() || "product";
    const requestedQuantity = Math.max(
      1,
      Math.floor(Number(line.requestedQuantity) || quantity)
    );

    if (!userId || !productName || !quantity) {
      return NextResponse.json(
        { error: "userId, productName, and quantity are required." },
        { status: 400 }
      );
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
      auth.organizationId ||
      String(target.organizationId || "").trim() ||
      MASTER_ORGANIZATION_ID;
    const usesWarehouseOps =
      organizationId === MASTER_ORGANIZATION_ID ||
      target.organizationWarehouseOpsEnabled === true;

    const actorSnap = await adminDb().collection("users").doc(auth.uid).get();
    const actor = actorSnap.exists ? actorSnap.data() || {} : {};

    try {
      await assertClientMonthlyUsageAllowed({
        organizationId,
        clientUserId: userId,
        kind: "inbound",
        actor,
      });
      await assertClientProductSkuAllowed({
        organizationId,
        clientUserId: userId,
        lines: [
          {
            inventoryType,
            productSubType: line.productSubType,
            productId: line.productId,
            sku: line.sku,
            productName,
          },
        ],
      });
    } catch (e) {
      if (e instanceof UsageLimitError) {
        return NextResponse.json({ error: e.message }, { status: e.status });
      }
      throw e;
    }
    // Quick Add putaway flow creates pending then approves+stocks in a follow-up step.
    const deferApproval = body.deferApproval === true;
    // Partner ≈ sub-admin for their org; platform staff keep full control.
    const autoApprove =
      !deferApproval &&
      (auth.scope === "platform" ||
        auth.scope === "partner" ||
        isAdminLikeUserDoc(actor) ||
        isPartnerOrgOperatorDoc(actor));

    const FieldValue = adminFieldValue();
    const payload: Record<string, unknown> = {
      userId,
      userName: userName || String(target.name || target.email || "Unknown User"),
      organizationId,
      inventoryType,
      productName,
      quantity,
      requestedQuantity,
      status: autoApprove ? "approved" : "pending",
      addDate: FieldValue.serverTimestamp(),
      requestedAt: FieldValue.serverTimestamp(),
      requestedBy: auth.uid,
    };

    if (autoApprove) {
      payload.approvedBy = auth.uid;
      payload.approvedAt = FieldValue.serverTimestamp();
      payload.approvalSource = isPartnerOrgOperatorDoc(actor)
        ? "partner_admin_submit"
        : "admin_submit";
      payload.receivingDate = FieldValue.serverTimestamp();
      payload.receivedQuantity = quantity;
      if (inventoryType === "product" && usesWarehouseOps) {
        // Same as admin approve → warehouse receive + putaway next.
        payload.inboundReceiveMode = "normal";
        payload.fulfillmentStatus = "open";
        payload.warehouseGoodReceivedQty = 0;
        payload.warehouseDamagedReceivedQty = 0;
        payload.inboundWorkflowVersion = 2;
      } else if (inventoryType === "product") {
        payload.fulfillmentStatus = "closed";
        payload.inboundWorkflowVersion = 1;
      }
    }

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

    const userRef = adminDb().collection("users").doc(userId);
    const requestRef = userRef.collection("inventoryRequests").doc();
    const batch = adminDb().batch();
    batch.set(requestRef, payload);

    // Non-product inbound, or partner inbound with Warehouse Ops off, stocks immediately.
    if (autoApprove && (inventoryType !== "product" || !usesWarehouseOps)) {
      const restockProductId = String(line.productId || "").trim();
      const isRestock =
        String(line.productSubType || "").trim() === "restock" && Boolean(restockProductId);
      let restockedExisting = false;
      if (isRestock) {
        const productRef = userRef.collection("inventory").doc(restockProductId);
        const productSnap = await productRef.get();
        if (productSnap.exists) {
          const current = Number(productSnap.data()?.quantity || 0);
          batch.update(productRef, {
            quantity: current + quantity,
            receivedQuantity: quantity,
            receivingDate: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            sourceRequestId: requestRef.id,
            status: "In Stock",
          });
          restockedExisting = true;
        }
      }
      if (!restockedExisting) {
        const inventoryRef = userRef.collection("inventory").doc();
        const inventoryPayload: Record<string, unknown> = {
          productName,
          quantity,
          requestedQuantity,
          receivedQuantity: quantity,
          sourceRequestId: requestRef.id,
          dateAdded: FieldValue.serverTimestamp(),
          receivingDate: FieldValue.serverTimestamp(),
          status: "In Stock",
          inventoryType,
          organizationId,
          requestedBy: auth.uid,
          approvedBy: auth.uid,
          approvedAt: FieldValue.serverTimestamp(),
          remarks: line.remarks ? String(line.remarks) : "",
        };
        if (Array.isArray(line.imageUrls) && line.imageUrls.length > 0) {
          inventoryPayload.imageUrls = line.imageUrls.map(String);
        } else if (line.imageUrl) {
          inventoryPayload.imageUrls = [String(line.imageUrl)];
        }
        if (line.sku) inventoryPayload.sku = String(line.sku);
        if (line.containerSize) inventoryPayload.containerSize = String(line.containerSize);
        if (line.retailIdentifier) {
          inventoryPayload.retailIdentifier = String(line.retailIdentifier);
        }
        batch.set(inventoryRef, inventoryPayload);
      }
    }

    await batch.commit();

    return NextResponse.json({
      success: true,
      batchId: null,
      requestIds: [requestRef.id],
      autoApproved: autoApprove,
    });
  } catch (e) {
    console.error("[POST /api/inbound/submit]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to submit inbound request." },
      { status: 500 }
    );
  }
}
