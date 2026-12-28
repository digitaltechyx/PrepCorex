/**
 * Pre-Warehouse-Ops inbound complete: approve already happened, add remaining
 * quantity to client inventory and close the request (no bins / putaway).
 */
import {
  Timestamp,
  collection,
  doc,
  getDoc,
  runTransaction,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { getRequestedQuantity } from "@/lib/inventory-qty-display";
import type { InventoryRequest } from "@/types";

export async function fulfillInboundWithoutWarehouse(input: {
  clientUserId: string;
  requestId: string;
  adminUid: string;
}): Promise<{ quantityAdded: number }> {
  const requestRef = doc(
    db,
    `users/${input.clientUserId}/inventoryRequests`,
    input.requestId
  );

  let quantityAdded = 0;

  await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(requestRef);
    if (!snap.exists()) throw new Error("Inbound request not found.");
    const request = { id: snap.id, ...snap.data() } as InventoryRequest;
    const status = String(request.status ?? "").trim().toLowerCase();
    if (status !== "approved") {
      throw new Error("Approve this inbound request first.");
    }

    const requestedQty = getRequestedQuantity(request as never);
    const finalQuantity = Math.max(
      0,
      Math.floor(
        Number(request.receivedQuantity) ||
          Number(request.requestedQuantity) ||
          Number(request.quantity) ||
          requestedQty
      )
    );
    if (finalQuantity < 1) throw new Error("Quantity is required.");

    const alreadyReceived = Math.max(0, Number(request.warehouseGoodReceivedQty ?? 0));
    const fulfillment = String(request.fulfillmentStatus ?? "").trim().toLowerCase();
    if (fulfillment === "closed" || (fulfillment !== "open" && alreadyReceived >= finalQuantity)) {
      quantityAdded = 0;
      return;
    }

    const remaining = Math.max(0, finalQuantity - alreadyReceived);
    if (remaining < 1) {
      transaction.update(requestRef, {
        fulfillmentStatus: "closed",
        updatedAt: Timestamp.now(),
      });
      quantityAdded = 0;
      return;
    }

    const isRestock =
      (request as InventoryRequest & { productSubType?: string }).productSubType === "restock" &&
      Boolean((request as InventoryRequest & { productId?: string }).productId);

    if (isRestock) {
      const productId = String(
        (request as InventoryRequest & { productId?: string }).productId || ""
      ).trim();
      const productRef = doc(db, `users/${input.clientUserId}/inventory`, productId);
      const productSnap = await transaction.get(productRef);
      if (productSnap.exists()) {
        const current = Number(productSnap.data()?.quantity || 0);
        transaction.update(productRef, {
          quantity: current + remaining,
          receivedQuantity: finalQuantity,
          receivingDate: request.receivingDate ?? Timestamp.now(),
          updatedAt: Timestamp.now(),
          sourceRequestId: request.id,
          status: "In Stock",
        });
      } else {
        const inventoryRef = doc(collection(db, `users/${input.clientUserId}/inventory`));
        transaction.set(inventoryRef, {
          productName: request.productName,
          quantity: remaining,
          requestedQuantity: requestedQty,
          receivedQuantity: finalQuantity,
          sourceRequestId: request.id,
          dateAdded: Timestamp.now(),
          receivingDate: request.receivingDate ?? Timestamp.now(),
          status: "In Stock",
          inventoryType: request.inventoryType || "product",
          sku: (request as InventoryRequest & { sku?: string }).sku || "",
        });
      }
    } else {
      const inventoryRef = doc(collection(db, `users/${input.clientUserId}/inventory`));
      const payload: Record<string, unknown> = {
        productName: request.productName,
        quantity: remaining,
        requestedQuantity: requestedQty,
        receivedQuantity: finalQuantity,
        sourceRequestId: request.id,
        dateAdded: Timestamp.now(),
        receivingDate: request.receivingDate ?? Timestamp.now(),
        status: "In Stock",
        inventoryType: request.inventoryType || "product",
        approvedBy: input.adminUid,
        approvedAt: Timestamp.now(),
      };
      const sku = String((request as InventoryRequest & { sku?: string }).sku || "").trim();
      if (sku) payload.sku = sku;
      transaction.set(inventoryRef, payload);
    }

    transaction.update(requestRef, {
      fulfillmentStatus: "closed",
      warehouseGoodReceivedQty: finalQuantity,
      inboundWorkflowVersion: 1,
      clientInventoryAdjustedAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
    quantityAdded = remaining;
  });

  return { quantityAdded };
}
