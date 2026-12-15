/**
 * Admin post-dispatch correction for a shipped outbound line.
 * Supports wrong product (swap) and/or wrong quantity after the order is already shipped.
 */

import type { Firestore } from "firebase-admin/firestore";
import { FieldValue } from "firebase-admin/firestore";
import type { ShopifyInventorySyncHint } from "@/lib/shopify-quick-fulfill";

export type CorrectShippedLineResult = {
  shippedId: string;
  lineIndex: number;
  oldInventoryId: string;
  newInventoryId: string;
  oldQuantity: number;
  newQuantity: number;
  shopifySyncHints: ShopifyInventorySyncHint[];
};

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

function lineUnits(line: Record<string, unknown>, shippedRoot: Record<string, unknown>): number {
  const packOf = Math.max(1, Math.floor(Number(line.packOf) || 1));
  const boxes = Math.max(0, Math.floor(Number(line.boxesShipped ?? line.quantity) || 0));
  const units = Math.max(
    0,
    Math.floor(
      Number(line.shippedQty ?? line.totalUnits) ||
        boxes * packOf ||
        Number(shippedRoot.shippedQty) ||
        0
    )
  );
  return units > 0 ? units : boxes * packOf;
}

/**
 * Correct product and/or unit qty on an already-shipped line.
 * Restores stock to the old product as needed and deducts from the new/current product.
 */
export async function correctShippedLineAfterDispatch(input: {
  db: Firestore;
  ownerUserId: string;
  shippedId: string;
  lineIndex: number;
  /** When set, swap warehouse product on this line. */
  newInventoryId?: string | null;
  /** When set, change units shipped on this line. */
  newQuantity?: number | null;
  actorUid: string;
  actorName?: string | null;
  reason?: string | null;
}): Promise<CorrectShippedLineResult> {
  const ownerUserId = String(input.ownerUserId || "").trim();
  const shippedId = String(input.shippedId || "").trim();
  const lineIndex = Math.floor(Number(input.lineIndex));
  const reason = String(input.reason || "").trim() || "Admin post-dispatch correction";

  if (!ownerUserId || !shippedId) {
    throw new Error("userId and shippedId are required.");
  }
  if (!Number.isFinite(lineIndex) || lineIndex < 0) {
    throw new Error("Invalid line index.");
  }

  const wantProduct = String(input.newInventoryId || "").trim() || null;
  const wantQtyRaw =
    input.newQuantity == null || !Number.isFinite(Number(input.newQuantity))
      ? null
      : Math.max(0, Math.floor(Number(input.newQuantity)));
  if (wantProduct == null && wantQtyRaw == null) {
    throw new Error("Provide a new product and/or a new quantity.");
  }
  if (wantQtyRaw != null && wantQtyRaw < 1) {
    throw new Error("Quantity must be at least 1. To remove a line, set quantity after restoring stock manually or use recycle.");
  }

  const shippedRef = input.db.collection("users").doc(ownerUserId).collection("shipped").doc(shippedId);
  const shopifySyncHints: ShopifyInventorySyncHint[] = [];

  let oldInventoryId = "";
  let newInventoryId = "";
  let oldQuantity = 0;
  let newQuantity = 0;

  await input.db.runTransaction(async (tx) => {
    const shippedSnap = await tx.get(shippedRef);
    if (!shippedSnap.exists) throw new Error("Shipped entry not found.");
    const shipped = asRecord(shippedSnap.data());

    const items = Array.isArray(shipped.items) ? [...shipped.items] : [];
    // Legacy single-SKU shipped docs (no items[]) — synthesize one editable line.
    if (items.length === 0 && shipped.productId) {
      items.push({
        productId: shipped.productId,
        productName: shipped.productName,
        sku: shipped.sku ?? null,
        retailIdentifier: shipped.retailIdentifier ?? null,
        boxesShipped: shipped.boxesShipped ?? shipped.quantity ?? 1,
        shippedQty: shipped.shippedQty ?? shipped.totalUnits ?? null,
        packOf: shipped.packOf ?? 1,
      });
    }
    if (lineIndex >= items.length) throw new Error("Shipment line not found.");

    const line = asRecord(items[lineIndex]);
    oldInventoryId = String(line.productId || shipped.productId || "").trim();
    if (!oldInventoryId) throw new Error("Shipped line has no warehouse product id.");

    oldQuantity = lineUnits(line, shipped);
    if (oldQuantity < 1) throw new Error("Shipped line quantity is invalid.");

    newInventoryId = wantProduct || oldInventoryId;
    newQuantity = wantQtyRaw != null ? wantQtyRaw : oldQuantity;

    if (newInventoryId === oldInventoryId && newQuantity === oldQuantity) {
      throw new Error("No changes to apply.");
    }

    const oldInvRef = input.db
      .collection("users")
      .doc(ownerUserId)
      .collection("inventory")
      .doc(oldInventoryId);
    const newInvRef =
      newInventoryId === oldInventoryId
        ? oldInvRef
        : input.db.collection("users").doc(ownerUserId).collection("inventory").doc(newInventoryId);

    const oldInvSnap = await tx.get(oldInvRef);
    if (!oldInvSnap.exists) throw new Error("Original warehouse product no longer exists.");
    const oldData = asRecord(oldInvSnap.data());
    let oldStock = Math.max(0, Math.floor(Number(oldData.quantity) || 0));

    let newData = oldData;
    let newStock = oldStock;
    if (newInventoryId !== oldInventoryId) {
      const newInvSnap = await tx.get(newInvRef);
      if (!newInvSnap.exists) throw new Error("Selected warehouse product not found.");
      newData = asRecord(newInvSnap.data());
      newStock = Math.max(0, Math.floor(Number(newData.quantity) || 0));
    }

    // All reads before writes (Firestore transaction rule).
    const requestId = String(shipped.shipmentRequestId || shipped.requestId || "").trim();
    const reqRef = requestId
      ? input.db.collection("users").doc(ownerUserId).collection("shipmentRequests").doc(requestId)
      : null;
    const reqSnap = reqRef ? await tx.get(reqRef) : null;

    // Inventory deltas:
    // - Always restore oldQuantity to the old product (undo the mistaken ship).
    // - Always deduct newQuantity from the target product (re-apply correct ship).
    // Same product qty-only: net = oldStock + oldQty - newQty
    const restoreToOld = oldQuantity;
    const deductFromNew = newQuantity;

    if (newInventoryId === oldInventoryId) {
      const next = oldStock + restoreToOld - deductFromNew;
      if (next < 0) {
        throw new Error(
          `Not enough stock on ${String(oldData.productName || oldInventoryId)}. Available after restore: ${oldStock + restoreToOld}, needed: ${deductFromNew}.`
        );
      }
    } else if (newStock < deductFromNew) {
      throw new Error(
        `Not enough stock on ${String(newData.productName || newInventoryId)}. Available: ${newStock}, needed: ${deductFromNew}.`
      );
    }

    const now = FieldValue.serverTimestamp();
    const oldSku = oldData.sku != null ? String(oldData.sku).trim() || null : null;
    const oldProductName = oldData.productName != null ? String(oldData.productName) : null;
    const newSku = newData.sku != null ? String(newData.sku).trim() || null : null;
    const newProductName =
      newData.productName != null ? String(newData.productName) : "Product";
    const newRetail =
      newData.retailIdentifier != null ? String(newData.retailIdentifier).trim() || null : null;
    const packOf = Math.max(1, Math.floor(Number(line.packOf) || 1));
    const nextBoxes = Math.max(1, Math.ceil(newQuantity / packOf));

    if (newInventoryId === oldInventoryId) {
      const nextQty = oldStock + restoreToOld - deductFromNew;
      tx.update(oldInvRef, {
        quantity: nextQty,
        status: nextQty > 0 ? "In Stock" : "Out of Stock",
        updatedAt: now,
      });
      if (oldData.source === "shopify" && oldData.shop && oldData.shopifyVariantId) {
        shopifySyncHints.push({
          shop: String(oldData.shop),
          shopifyVariantId: String(oldData.shopifyVariantId),
          shopifyInventoryItemId: oldData.shopifyInventoryItemId
            ? String(oldData.shopifyInventoryItemId)
            : undefined,
          newQuantity: nextQty,
        });
      }
    } else {
      const restoredOld = oldStock + restoreToOld;
      const nextNew = newStock - deductFromNew;
      tx.update(oldInvRef, {
        quantity: restoredOld,
        status: restoredOld > 0 ? "In Stock" : "Out of Stock",
        updatedAt: now,
      });
      tx.update(newInvRef, {
        quantity: nextNew,
        status: nextNew > 0 ? "In Stock" : "Out of Stock",
        updatedAt: now,
      });
      if (oldData.source === "shopify" && oldData.shop && oldData.shopifyVariantId) {
        shopifySyncHints.push({
          shop: String(oldData.shop),
          shopifyVariantId: String(oldData.shopifyVariantId),
          shopifyInventoryItemId: oldData.shopifyInventoryItemId
            ? String(oldData.shopifyInventoryItemId)
            : undefined,
          newQuantity: restoredOld,
        });
      }
      if (newData.source === "shopify" && newData.shop && newData.shopifyVariantId) {
        shopifySyncHints.push({
          shop: String(newData.shop),
          shopifyVariantId: String(newData.shopifyVariantId),
          shopifyInventoryItemId: newData.shopifyInventoryItemId
            ? String(newData.shopifyInventoryItemId)
            : undefined,
          newQuantity: nextNew,
        });
      }
    }

    const creditLog = input.db
      .collection("users")
      .doc(ownerUserId)
      .collection("inventoryChangeLogs")
      .doc();
    tx.set(creditLog, {
      inventoryId: oldInventoryId,
      productName: oldProductName,
      sku: oldSku,
      eventType: "admin_shipped_correct_credit",
      qtyChange: restoreToOld,
      shippedId,
      details: `${reason} — restored ${restoreToOld} unit(s) from shipped line`,
      correctedBy: input.actorUid,
      correctedByName: input.actorName || null,
      at: now,
    });

    const debitLog = input.db
      .collection("users")
      .doc(ownerUserId)
      .collection("inventoryChangeLogs")
      .doc();
    tx.set(debitLog, {
      inventoryId: newInventoryId,
      productName: newProductName,
      sku: newSku,
      eventType: "admin_shipped_correct_debit",
      qtyChange: -deductFromNew,
      shippedId,
      details: `${reason} — deducted ${deductFromNew} unit(s) for corrected shipped line`,
      correctedBy: input.actorUid,
      correctedByName: input.actorName || null,
      at: now,
    });

    const nextLine = {
      ...line,
      productId: newInventoryId,
      productName: newProductName,
      sku: newSku,
      retailIdentifier: newRetail,
      packOf,
      boxesShipped: nextBoxes,
      shippedQty: newQuantity,
      remainingQty:
        newInventoryId === oldInventoryId
          ? oldStock + restoreToOld - deductFromNew
          : newStock - deductFromNew,
    };
    items[lineIndex] = nextLine;

    const totalUnits = items.reduce((sum, row) => {
      const r = asRecord(row);
      return sum + lineUnits(r, shipped);
    }, 0);
    const totalBoxes = items.reduce(
      (sum, row) => sum + Math.max(0, Math.floor(Number(asRecord(row).boxesShipped) || 0)),
      0
    );

    const rootPatch: Record<string, unknown> = {
      items,
      shippedQty: totalUnits,
      totalUnits,
      boxesShipped: totalBoxes,
      totalBoxes,
      updatedAt: now,
      adminCorrectedAt: now,
      adminCorrectedBy: input.actorUid,
      adminCorrectedByName: input.actorName || null,
      adminCorrectionReason: reason,
    };
    if (items.length === 1) {
      rootPatch.productId = newInventoryId;
      rootPatch.productName = newProductName;
      rootPatch.sku = newSku;
      rootPatch.retailIdentifier = newRetail;
      rootPatch.packOf = packOf;
      rootPatch.remainingQty = nextLine.remainingQty;
    }
    tx.set(shippedRef, rootPatch, { merge: true });

    if (reqRef && reqSnap?.exists) {
      const req = asRecord(reqSnap.data());
      const shipments = Array.isArray(req.shipments) ? [...req.shipments] : [];
      if (shipments[lineIndex]) {
        const s = asRecord(shipments[lineIndex]);
        shipments[lineIndex] = {
          ...s,
          productId: newInventoryId,
          productName: newProductName,
          sku: newSku,
          retailIdentifier: newRetail,
          packOf,
          quantity: nextBoxes,
          shippedQty: newQuantity,
        };
        tx.set(
          reqRef,
          {
            shipments,
            updatedAt: now,
            adminCorrectedAt: now,
            adminCorrectedBy: input.actorUid,
            adminCorrectionReason: reason,
          },
          { merge: true }
        );
      }
    }
  });

  return {
    shippedId,
    lineIndex,
    oldInventoryId,
    newInventoryId,
    oldQuantity,
    newQuantity,
    shopifySyncHints,
  };
}
