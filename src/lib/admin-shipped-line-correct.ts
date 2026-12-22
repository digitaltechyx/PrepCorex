/**
 * Admin post-dispatch correction for a shipped outbound line.
 * Supports wrong product (swap) and/or wrong quantity after the order is already shipped.
 */

import type { Firestore } from "firebase-admin/firestore";
import { FieldValue } from "firebase-admin/firestore";
import type { ShopifyInventorySyncHint } from "@/lib/shopify-quick-fulfill";

export type ShippedLineStockEffect = "restored" | "deducted" | "swapped" | "removed";

export type CorrectShippedLineResult = {
  shippedId: string;
  lineIndex: number;
  oldInventoryId: string;
  newInventoryId: string;
  oldQuantity: number;
  newQuantity: number;
  removed: boolean;
  /** How client on-hand changed: net restore, net deduct, product swap, or line removal. */
  stockEffect: ShippedLineStockEffect;
  shopifySyncHints: ShopifyInventorySyncHint[];
  /** True when this line had no warehouse product and one was selected after fulfill. */
  attached?: boolean;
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
 * Correct product and/or unit qty on an already-shipped line, or remove the line.
 * Same-product qty edits log only the difference (restore or deduct).
 * A product swap restores the old product and deducts the new one.
 * Removing a line restores every unit on that line.
 */
export async function correctShippedLineAfterDispatch(input: {
  db: Firestore;
  ownerUserId: string;
  shippedId: string;
  lineIndex: number;
  /** When set, swap warehouse product on this line. */
  newInventoryId?: string | null;
  /** When set, change units shipped on this line. Ignored when removeLine is true. */
  newQuantity?: number | null;
  /** Restore this line's units and drop it from the shipped order. */
  removeLine?: boolean;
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

  const removeLine = input.removeLine === true;
  const wantProduct = removeLine ? null : String(input.newInventoryId || "").trim() || null;
  const wantQtyRaw =
    removeLine || input.newQuantity == null || !Number.isFinite(Number(input.newQuantity))
      ? null
      : Math.floor(Number(input.newQuantity));
  if (!removeLine && wantProduct == null && wantQtyRaw == null) {
    throw new Error("Provide a new product and/or a new quantity, or remove the line.");
  }
  if (!removeLine && wantQtyRaw != null && wantQtyRaw < 1) {
    throw new Error("Quantity must be at least 1. Use Remove line to take this product off the shipment.");
  }

  const shippedRef = input.db.collection("users").doc(ownerUserId).collection("shipped").doc(shippedId);
  const shopifySyncHints: ShopifyInventorySyncHint[] = [];

  let oldInventoryId = "";
  let newInventoryId = "";
  let oldQuantity = 0;
  let newQuantity = 0;
  let removed = false;
  let stockEffect: ShippedLineStockEffect = "restored";
  let attached = false;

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
    const attachingMissingProduct = !oldInventoryId;
    attached = attachingMissingProduct && !removeLine;

    oldQuantity = lineUnits(line, shipped);
    if (removeLine) {
      newInventoryId = oldInventoryId;
      newQuantity = 0;
      removed = true;
    } else {
      if (oldQuantity < 1 && !attachingMissingProduct) {
        throw new Error("Shipped line quantity is invalid.");
      }
      if (attachingMissingProduct && !wantProduct) {
        throw new Error("Select a warehouse product for this line.");
      }
      newInventoryId = wantProduct || oldInventoryId;
      newQuantity = wantQtyRaw != null ? wantQtyRaw : Math.max(1, oldQuantity);
      if (!attachingMissingProduct && newInventoryId === oldInventoryId && newQuantity === oldQuantity) {
        throw new Error("No changes to apply.");
      }
    }

    const oldInvRef = oldInventoryId
      ? input.db.collection("users").doc(ownerUserId).collection("inventory").doc(oldInventoryId)
      : null;
    const newInvRef = input.db
      .collection("users")
      .doc(ownerUserId)
      .collection("inventory")
      .doc(newInventoryId || oldInventoryId || "_missing");

    let oldData: Record<string, unknown> = {};
    let oldStock = 0;
    if (oldInvRef) {
      const oldInvSnap = await tx.get(oldInvRef);
      if (!oldInvSnap.exists) throw new Error("Original warehouse product no longer exists.");
      oldData = asRecord(oldInvSnap.data());
      oldStock = Math.max(0, Math.floor(Number(oldData.quantity) || 0));
    }

    let newData = oldData;
    let newStock = oldStock;
    if (attachingMissingProduct || newInventoryId !== oldInventoryId) {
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

    // Same product: move only the difference.
    // Product swap: restore the full old line, then deduct the new line.
    // Remove: restore the full line and drop it.
    const sameProduct = !attachingMissingProduct && newInventoryId === oldInventoryId;
    const netDelta = sameProduct ? oldQuantity - newQuantity : 0;
    if (sameProduct && !removeLine && netDelta < 0 && oldStock + netDelta < 0) {
      throw new Error(
        `Not enough stock on ${String(oldData.productName || oldInventoryId)}. On hand: ${oldStock}, extra units needed: ${Math.abs(netDelta)}.`
      );
    }
    if (!removeLine && (attachingMissingProduct || !sameProduct) && newStock < newQuantity) {
      throw new Error(
        `Not enough stock on ${String(newData.productName || newInventoryId)}. Available: ${newStock}, needed: ${newQuantity}.`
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
    const nextBoxes = newQuantity > 0 ? Math.max(1, Math.ceil(newQuantity / packOf)) : 0;
    const reasonNote =
      reason && reason !== "Admin post-dispatch correction" ? ` ${reason}` : "";

    const pushShopify = (
      data: Record<string, unknown>,
      quantity: number
    ) => {
      if (data.source === "shopify" && data.shop && data.shopifyVariantId) {
        shopifySyncHints.push({
          shop: String(data.shop),
          shopifyVariantId: String(data.shopifyVariantId),
          shopifyInventoryItemId: data.shopifyInventoryItemId
            ? String(data.shopifyInventoryItemId)
            : undefined,
          newQuantity: quantity,
        });
      }
    };

    const writeStockLog = (entry: {
      inventoryId: string;
      productName: string | null;
      sku: string | null;
      eventType:
        | "admin_shipped_correct_credit"
        | "admin_shipped_correct_debit"
        | "admin_shipped_line_removed";
      qtyBefore: number;
      qtyAfter: number;
      qtyChange: number;
      details: string;
    }) => {
      if (!entry.qtyChange) return;
      const logRef = input.db
        .collection("users")
        .doc(ownerUserId)
        .collection("inventoryChangeLogs")
        .doc();
      tx.set(logRef, {
        inventoryId: entry.inventoryId,
        productName: entry.productName,
        sku: entry.sku,
        eventType: entry.eventType,
        qtyBefore: entry.qtyBefore,
        qtyAfter: entry.qtyAfter,
        qtyChange: entry.qtyChange,
        shippedId,
        shipmentRequestId: requestId || null,
        lineIndex,
        details: entry.details,
        correctedBy: input.actorUid,
        correctedByName: input.actorName || null,
        actedByName: input.actorName || null,
        at: now,
      });
    };

    let lineRemainingQty = oldStock;

    if (removeLine) {
      stockEffect = "removed";
      const qtyAfter = oldStock + oldQuantity;
      lineRemainingQty = qtyAfter;
      if (oldInvRef && oldQuantity > 0) {
        tx.update(oldInvRef, {
          quantity: qtyAfter,
          status: qtyAfter > 0 ? "In Stock" : "Out of Stock",
          updatedAt: now,
        });
        pushShopify(oldData, qtyAfter);
        writeStockLog({
          inventoryId: oldInventoryId,
          productName: oldProductName,
          sku: oldSku,
          eventType: "admin_shipped_line_removed",
          qtyBefore: oldStock,
          qtyAfter,
          qtyChange: oldQuantity,
          details: `Line removed after dispatch. Shipped units ${oldQuantity} → 0. ${oldQuantity} units restored to inventory.${reasonNote}`,
        });
      }
    } else if (attachingMissingProduct) {
      stockEffect = "deducted";
      const nextNew = newStock - newQuantity;
      lineRemainingQty = nextNew;
      tx.update(newInvRef, {
        quantity: nextNew,
        status: nextNew > 0 ? "In Stock" : "Out of Stock",
        updatedAt: now,
      });
      pushShopify(newData, nextNew);
      writeStockLog({
        inventoryId: newInventoryId,
        productName: newProductName,
        sku: newSku,
        eventType: "admin_shipped_correct_debit",
        qtyBefore: newStock,
        qtyAfter: nextNew,
        qtyChange: -newQuantity,
        details: `Warehouse product selected after Shopify fulfill. ${newQuantity} units deducted from inventory.${reasonNote}`,
      });
    } else if (sameProduct) {
      if (!oldInvRef) throw new Error("Original warehouse product no longer exists.");
      const qtyAfter = oldStock + netDelta;
      lineRemainingQty = qtyAfter;
      tx.update(oldInvRef, {
        quantity: qtyAfter,
        status: qtyAfter > 0 ? "In Stock" : "Out of Stock",
        updatedAt: now,
      });
      pushShopify(oldData, qtyAfter);
      if (netDelta > 0) {
        stockEffect = "restored";
        writeStockLog({
          inventoryId: oldInventoryId,
          productName: oldProductName,
          sku: oldSku,
          eventType: "admin_shipped_correct_credit",
          qtyBefore: oldStock,
          qtyAfter,
          qtyChange: netDelta,
          details: `Shipped units ${oldQuantity} → ${newQuantity}. ${netDelta} units restored to inventory.${reasonNote}`,
        });
      } else if (netDelta < 0) {
        stockEffect = "deducted";
        writeStockLog({
          inventoryId: oldInventoryId,
          productName: oldProductName,
          sku: oldSku,
          eventType: "admin_shipped_correct_debit",
          qtyBefore: oldStock,
          qtyAfter,
          qtyChange: netDelta,
          details: `Shipped units ${oldQuantity} → ${newQuantity}. ${Math.abs(netDelta)} units deducted from inventory.${reasonNote}`,
        });
      }
    } else {
      stockEffect = "swapped";
      const restoredOld = oldStock + oldQuantity;
      const nextNew = newStock - newQuantity;
      lineRemainingQty = nextNew;
      if (!oldInvRef) throw new Error("Original warehouse product no longer exists.");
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
      pushShopify(oldData, restoredOld);
      pushShopify(newData, nextNew);
      writeStockLog({
        inventoryId: oldInventoryId,
        productName: oldProductName,
        sku: oldSku,
        eventType: "admin_shipped_correct_credit",
        qtyBefore: oldStock,
        qtyAfter: restoredOld,
        qtyChange: oldQuantity,
        details: `Moved off this shipment (was ${oldQuantity} units). ${oldQuantity} units restored to inventory.${reasonNote}`,
      });
      writeStockLog({
        inventoryId: newInventoryId,
        productName: newProductName,
        sku: newSku,
        eventType: "admin_shipped_correct_debit",
        qtyBefore: newStock,
        qtyAfter: nextNew,
        qtyChange: -newQuantity,
        details: `Moved onto this shipment. ${newQuantity} units deducted from inventory.${reasonNote}`,
      });
    }

    const unitPrice = Number(line.unitPrice);
    const explicitTotal = Number(line.totalPrice);
    let nextTotal: number | null = null;
    if (!removeLine && oldQuantity > 0 && Number.isFinite(explicitTotal) && explicitTotal > 0) {
      nextTotal = Math.round(explicitTotal * (newQuantity / oldQuantity) * 100) / 100;
    } else if (!removeLine && Number.isFinite(unitPrice) && unitPrice > 0) {
      nextTotal = Math.round(unitPrice * nextBoxes * 100) / 100;
    }

    const nextLine = {
      ...line,
      productId: newInventoryId,
      productName: newProductName,
      sku: newSku,
      retailIdentifier: newRetail,
      packOf,
      boxesShipped: nextBoxes,
      shippedQty: newQuantity,
      remainingQty: lineRemainingQty,
      warehouseProductPending: false,
      ...(nextTotal != null ? { totalPrice: nextTotal } : {}),
    };
    if (removeLine) items.splice(lineIndex, 1);
    else items[lineIndex] = nextLine;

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
      unitsForPricing: totalBoxes,
      updatedAt: now,
      adminCorrectedAt: now,
      adminCorrectedBy: input.actorUid,
      adminCorrectedByName: input.actorName || null,
      adminCorrectionReason: reason,
      adminClearedLines: items.length === 0,
    };
    if (items.length === 0) {
      rootPatch.productId = FieldValue.delete();
      rootPatch.productName = "Removed after dispatch";
      rootPatch.sku = FieldValue.delete();
      rootPatch.retailIdentifier = FieldValue.delete();
      rootPatch.packOf = FieldValue.delete();
      rootPatch.remainingQty = lineRemainingQty;
    } else if (items.length === 1) {
      const only = asRecord(items[0]);
      rootPatch.productId = only.productId ?? null;
      rootPatch.productName = only.productName ?? null;
      rootPatch.sku = only.sku ?? null;
      rootPatch.retailIdentifier = only.retailIdentifier ?? null;
      rootPatch.packOf = only.packOf ?? 1;
      rootPatch.remainingQty = only.remainingQty ?? null;
    } else {
      const first = asRecord(items[0]);
      rootPatch.productName = first.productName || "Multiple Products";
    }
    tx.set(shippedRef, rootPatch, { merge: true });

    if (reqRef && reqSnap?.exists) {
      const req = asRecord(reqSnap.data());
      const shipments = Array.isArray(req.shipments) ? [...req.shipments] : [];
      let reqIndex = -1;
      if (lineIndex >= 0 && lineIndex < shipments.length) {
        const atId = String(asRecord(shipments[lineIndex]).productId || "").trim();
        if (!atId || atId === oldInventoryId) reqIndex = lineIndex;
      }
      if (reqIndex < 0) {
        reqIndex = shipments.findIndex(
          (row) => String(asRecord(row).productId || "").trim() === oldInventoryId
        );
      }
      if (reqIndex >= 0) {
        if (removeLine) {
          shipments.splice(reqIndex, 1);
        } else {
          const s = asRecord(shipments[reqIndex]);
          shipments[reqIndex] = {
            ...s,
            productId: newInventoryId,
            productName: newProductName,
            sku: newSku,
            retailIdentifier: newRetail,
            packOf,
            quantity: nextBoxes,
            shippedQty: newQuantity,
            ...(nextTotal != null ? { totalPrice: nextTotal } : {}),
          };
        }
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
    removed,
    stockEffect,
    shopifySyncHints,
    attached,
  };
}
