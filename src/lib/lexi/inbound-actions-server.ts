import { Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { resolveLexiClient, resolveLexiClientForInbound } from "@/lib/lexi/access";
import { addInboundTracking } from "@/lib/inbound-tracking-service";
import { fetchOrganizationIdForUserAdmin } from "@/lib/organization-tenancy-server";
import { clientUsesWarehouseOps } from "@/lib/org-warehouse-scope";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import {
  assertClientMonthlyUsageAllowed,
  assertClientProductSkuAllowed,
} from "@/lib/org-usage-limits-server";
import type {
  LexiInboundApprovePayload,
  LexiInboundCreatePayload,
} from "@/lib/lexi/types";
import type { UserProfile } from "@/types";

function parseExpiryTimestamp(raw?: string): Timestamp | undefined {
  const value = String(raw || "").trim();
  if (!value) return undefined;
  // Prefer YYYY-MM-DD noon local-ish to avoid timezone day shifts.
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    throw new Error("expiryDate must be a valid date (use YYYY-MM-DD).");
  }
  return Timestamp.fromDate(d);
}

function optionalPositiveNumber(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n;
}

function normalizeInboundCreateLines(payload: LexiInboundCreatePayload): Array<{
  productName: string;
  sku?: string;
  quantity: number;
  productSubType: "new" | "restock";
  productId?: string;
  retailIdentifier?: string;
  expiryDate?: string;
  unitLengthIn?: number;
  unitWidthIn?: number;
  unitHeightIn?: number;
  unitWeightLb?: number;
}> {
  if (Array.isArray(payload.lines) && payload.lines.length > 0) {
    return payload.lines.map((line) => ({
      productName: String(line.productName || "").trim(),
      sku: line.sku ? String(line.sku).trim() : undefined,
      quantity: Math.floor(Number(line.quantity)),
      productSubType: line.productSubType === "restock" ? "restock" : "new",
      productId: line.productId ? String(line.productId).trim() : undefined,
      retailIdentifier: line.retailIdentifier
        ? String(line.retailIdentifier).trim()
        : payload.retailIdentifier
          ? String(payload.retailIdentifier).trim()
          : undefined,
      expiryDate: line.expiryDate || payload.expiryDate,
      unitLengthIn: line.unitLengthIn ?? payload.unitLengthIn,
      unitWidthIn: line.unitWidthIn ?? payload.unitWidthIn,
      unitHeightIn: line.unitHeightIn ?? payload.unitHeightIn,
      unitWeightLb: line.unitWeightLb ?? payload.unitWeightLb,
    }));
  }

  return [
    {
      productName: String(payload.productName || "").trim(),
      sku: payload.sku ? String(payload.sku).trim() : undefined,
      quantity: Math.floor(Number(payload.quantity)),
      productSubType: payload.productSubType === "restock" ? "restock" : "new",
      productId: payload.productId ? String(payload.productId).trim() : undefined,
      retailIdentifier: payload.retailIdentifier
        ? String(payload.retailIdentifier).trim()
        : undefined,
      expiryDate: payload.expiryDate,
      unitLengthIn: payload.unitLengthIn,
      unitWidthIn: payload.unitWidthIn,
      unitHeightIn: payload.unitHeightIn,
      unitWeightLb: payload.unitWeightLb,
    },
  ];
}

export async function lexiCreateInboundRequest(
  adminProfile: UserProfile,
  adminUid: string,
  payload: LexiInboundCreatePayload
): Promise<{
  requestId: string;
  requestIds: string[];
  clientUserId: string;
  clientUserName: string;
  createdCount: number;
}> {
  const client = await resolveLexiClient(
    adminProfile,
    payload.clientUserId,
    payload.clientUserName
  );

  const lines = normalizeInboundCreateLines(payload);
  if (lines.length === 0) throw new Error("Add at least one product line.");

  for (const [index, line] of lines.entries()) {
    if (!line.productName) {
      throw new Error(`Product name is required on line ${index + 1}.`);
    }
    if (!Number.isFinite(line.quantity) || line.quantity <= 0) {
      throw new Error(`Quantity must be greater than zero on line ${index + 1}.`);
    }
    if (line.productSubType === "restock" && !String(line.productId || "").trim()) {
      throw new Error(`Restock requires a product on line ${index + 1}.`);
    }
  }

  const organizationId = await fetchOrganizationIdForUserAdmin(client.uid);
  await assertClientMonthlyUsageAllowed({
    organizationId,
    clientUserId: client.uid,
    kind: "inbound",
    additionalCount: lines.length,
  });
  await assertClientProductSkuAllowed({
    organizationId,
    clientUserId: client.uid,
    lines: lines.map((line) => ({
      inventoryType: "product",
      productSubType: line.productSubType,
      productId: line.productId,
      sku: line.sku,
      productName: line.productName,
    })),
  });

  const trackingNumber = payload.trackingNumber?.trim() || "";
  const carrier = payload.carrier?.trim() || undefined;
  const remarks = payload.remarks?.trim() || "";
  const requestIds: string[] = [];

  for (const line of lines) {
    const now = Timestamp.now();
    const doc: Record<string, unknown> = {
      userId: client.uid,
      userName: client.name,
      inventoryType: "product",
      productName: line.productName,
      quantity: line.quantity,
      requestedQuantity: line.quantity,
      status: "pending",
      addDate: now,
      requestedAt: now,
      requestedBy: client.uid,
      productSubType: line.productSubType,
      approvalSource: null,
      lexiCreatedBy: adminUid,
    };
    if (line.sku) doc.sku = line.sku;
    if (line.productSubType === "restock" && line.productId) {
      doc.productId = line.productId;
    }
    if (remarks) doc.remarks = remarks;
    if (line.retailIdentifier) doc.retailIdentifier = line.retailIdentifier;

    const expiry = parseExpiryTimestamp(line.expiryDate);
    if (expiry) doc.expiryDate = expiry;

    const length = optionalPositiveNumber(line.unitLengthIn);
    const width = optionalPositiveNumber(line.unitWidthIn);
    const height = optionalPositiveNumber(line.unitHeightIn);
    const weight = optionalPositiveNumber(line.unitWeightLb);
    if (length != null) doc.unitLengthIn = length;
    if (width != null) doc.unitWidthIn = width;
    if (height != null) doc.unitHeightIn = height;
    if (weight != null) doc.unitWeightLb = weight;

    if (trackingNumber) {
      doc.trackingNumber = trackingNumber;
      if (carrier) doc.carrier = carrier;
    }

    const ref = await adminDb()
      .collection(`users/${client.uid}/inventoryRequests`)
      .add(doc);
    requestIds.push(ref.id);

    if (trackingNumber) {
      try {
        await addInboundTracking({
          userId: client.uid,
          requestId: ref.id,
          trackingNumber,
          carrier,
          addedBy: adminUid,
        });
      } catch (err) {
        console.warn("[lexi] inbound tracking attach failed", err);
      }
    }
  }

  return {
    requestId: requestIds[0],
    requestIds,
    clientUserId: client.uid,
    clientUserName: client.name,
    createdCount: requestIds.length,
  };
}

export async function lexiApproveInboundRequest(
  adminProfile: UserProfile,
  adminUid: string,
  payload: LexiInboundApprovePayload
): Promise<{ requestId: string; clientUserId: string }> {
  const client = await resolveLexiClientForInbound(adminProfile, {
    clientUserId: payload.clientUserId,
    clientUserName: payload.clientUserName,
    requestId: payload.requestId,
  });

  const ref = adminDb()
    .collection(`users/${client.uid}/inventoryRequests`)
    .doc(payload.requestId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Inbound request not found.");

  const request = snap.data()!;
  if (String(request.status ?? "").toLowerCase() !== "pending") {
    throw new Error("Only pending requests can be approved.");
  }
  if (String(request.inventoryType ?? "product") !== "product") {
    throw new Error("LEXI v1 supports product inbound only.");
  }

  const requestedQty =
    Number(request.requestedQuantity) ||
    Number(request.quantity) ||
    payload.quantity;
  const finalQuantity = Math.max(1, Math.floor(payload.quantity || requestedQty));
  const now = Timestamp.now();
  const clientSnap = await adminDb().collection("users").doc(client.uid).get();
  const clientData = clientSnap.data() || {};
  const usesWarehouseOps = clientUsesWarehouseOps({
    organizationId: String(clientData.organizationId || MASTER_ORGANIZATION_ID),
    organizationWarehouseOpsEnabled:
      typeof clientData.organizationWarehouseOpsEnabled === "boolean"
        ? clientData.organizationWarehouseOpsEnabled
        : null,
  });

  await ref.update({
    status: "approved",
    approvedBy: adminUid,
    approvedAt: now,
    approvalSource: "lexi_assistant",
    receivingDate: now,
    remarks: String(request.remarks ?? "").trim(),
    imageUrls: Array.isArray(request.imageUrls) ? request.imageUrls : [],
    requestedQuantity: requestedQty,
    receivedQuantity: finalQuantity,
    ...(usesWarehouseOps
      ? {
          fulfillmentStatus: "open",
          warehouseGoodReceivedQty: 0,
          warehouseDamagedReceivedQty: 0,
          inboundWorkflowVersion: 2,
        }
      : {
          fulfillmentStatus: "closed",
          inboundWorkflowVersion: 1,
        }),
    lexiApprovedBy: adminUid,
  });

  if (!usesWarehouseOps) {
    const restockProductId = String(request.productId || "").trim();
    const isRestock =
      String(request.productSubType || "").trim() === "restock" && Boolean(restockProductId);
    let restockedExisting = false;
    if (isRestock) {
      const productRef = adminDb().collection(`users/${client.uid}/inventory`).doc(restockProductId);
      const productSnap = await productRef.get();
      if (productSnap.exists) {
        const current = Number(productSnap.data()?.quantity || 0);
        await productRef.update({
          quantity: current + finalQuantity,
          receivedQuantity: finalQuantity,
          receivingDate: now,
          updatedAt: now,
          sourceRequestId: payload.requestId,
          status: "In Stock",
        });
        restockedExisting = true;
      }
    }
    if (!restockedExisting) {
      const inventoryRef = adminDb().collection(`users/${client.uid}/inventory`).doc();
      await inventoryRef.set({
        productName: String(request.productName || "Product"),
        quantity: finalQuantity,
        requestedQuantity: requestedQty,
        receivedQuantity: finalQuantity,
        sourceRequestId: payload.requestId,
        dateAdded: now,
        receivingDate: now,
        status: "In Stock",
        inventoryType: "product",
        sku: String(request.sku || ""),
        approvedBy: adminUid,
        approvedAt: now,
      });
    }
  }

  return { requestId: payload.requestId, clientUserId: client.uid };
}

export async function lexiRejectInboundRequest(
  adminProfile: UserProfile,
  adminUid: string,
  payload: { clientUserId: string; clientUserName?: string; requestId: string; reason: string }
): Promise<{ requestId: string; clientUserId: string }> {
  const client = await resolveLexiClient(
    adminProfile,
    payload.clientUserId,
    payload.clientUserName
  );
  const reason = payload.reason.trim();
  if (reason.length < 3) throw new Error("Rejection reason is required.");

  const ref = adminDb()
    .collection(`users/${client.uid}/inventoryRequests`)
    .doc(payload.requestId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Inbound request not found.");
  if (String(snap.data()?.status ?? "").toLowerCase() !== "pending") {
    throw new Error("Only pending inbound requests can be rejected.");
  }

  const now = Timestamp.now();
  await ref.update({
    status: "rejected",
    rejectedBy: adminUid,
    rejectedAt: now,
    rejectionReason: reason,
    remarks: reason,
    lexiRejectedBy: adminUid,
  });

  await adminDb().collection(`users/${client.uid}/notifications`).add({
    type: "inventory_request",
    title: "Inventory request rejected",
    message: `Your inventory request was rejected. Reason: ${reason}`,
    isRead: false,
    targetUrl: "/dashboard/inventory",
    relatedRequestId: payload.requestId,
    createdAt: now,
    createdBy: adminUid,
  });

  return { requestId: payload.requestId, clientUserId: client.uid };
}
