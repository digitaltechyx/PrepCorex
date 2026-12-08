import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  Timestamp,
  updateDoc,
  where,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import { isCrossdockClosedCarton } from "@/lib/warehouse-crossdock";
import { creditReturnInventory } from "@/lib/product-return-ops";
import type { InventoryRequest, WarehouseCartonDoc, WarehouseCartonLine } from "@/types";
import type { ShopifyInventoryPushHint } from "@/lib/shopify-inventory-sync";
import type { EbayInventoryPushHint } from "@/lib/ebay-inventory-sync";
import {
  earliestExpiryFromBatches,
  expiryBatchIso,
  consolidateExpiryBatchesByDate,
  mergeExpiryBatch,
  seedExpiryBatchesFromLegacy,
  type ExpiryBatch,
} from "@/lib/inventory-expiry-batches";
import { clientFacingSku, isWarehousePlaceholderSku } from "@/lib/inventory-sku";

export type PutawaySyncAssignment = {
  lineId: string;
  quantity: number;
  binId?: string | null;
  binPath?: string | null;
  stagingArea?: string | null;
};

export type ClientInventoryPutawayPushHints = {
  shopifyPushHints: ShopifyInventoryPushHint[];
  ebayPushHints: EbayInventoryPushHint[];
};

export type { ShopifyInventoryPushHint, EbayInventoryPushHint };

function norm(value: string | undefined | null): string {
  return (value ?? "").trim().toLowerCase();
}

function buildSyncKey(input: {
  warehouseId: string;
  cartonId: string;
  lineId: string;
  binId?: string | null;
  stagingArea?: string | null;
}): string {
  const dest = input.binId?.trim() || `area:${(input.stagingArea ?? "").trim().toUpperCase()}`;
  return `${input.warehouseId}_${input.cartonId}_${input.lineId}_${dest}`.replace(/\//g, "_");
}

function cartonPhotoUrls(carton: WarehouseCartonDoc): string[] {
  const fromList = Array.isArray(carton.photoUrls)
    ? carton.photoUrls.map((u) => String(u || "").trim()).filter(Boolean)
    : [];
  if (fromList.length > 0) return [...new Set(fromList)];
  if (carton.photoUrl?.trim()) return [carton.photoUrl.trim()];
  return [];
}

function isWarehouseReceivePhotoUrl(url: string): boolean {
  return /warehouse-receive\//i.test(url) || /warehouse-receive%2F/i.test(url);
}

function requestPhotoUrls(request: InventoryRequest | null): string[] {
  if (!request) return [];
  const data = request as InventoryRequest & { imageUrl?: string; imageUrls?: string[] };
  const urls: string[] = [];
  if (Array.isArray(data.imageUrls) && data.imageUrls.length > 0) {
    urls.push(...data.imageUrls.map((u) => String(u || "").trim()).filter(Boolean));
  } else if (typeof data.imageUrl === "string" && data.imageUrl.trim()) {
    urls.push(data.imageUrl.trim());
  }
  // Product thumbnails only — dock receive paths belong under remarks.
  return [...new Set(urls.filter((u) => !isWarehouseReceivePhotoUrl(u)))];
}

function requestRemarksPhotoUrls(request: InventoryRequest | null): string[] {
  if (!request) return [];
  const data = request as InventoryRequest & {
    remarksImageUrls?: string[];
    imageUrl?: string;
    imageUrls?: string[];
  };
  const fromRemarks = Array.isArray(data.remarksImageUrls)
    ? data.remarksImageUrls.map((u) => String(u || "").trim()).filter(Boolean)
    : [];
  const fromLegacyProduct: string[] = [];
  if (Array.isArray(data.imageUrls)) {
    fromLegacyProduct.push(
      ...data.imageUrls.map((u) => String(u || "").trim()).filter(isWarehouseReceivePhotoUrl)
    );
  } else if (typeof data.imageUrl === "string" && isWarehouseReceivePhotoUrl(data.imageUrl.trim())) {
    fromLegacyProduct.push(data.imageUrl.trim());
  }
  return [...new Set([...fromRemarks, ...fromLegacyProduct])];
}

function mergePhotoUrls(...groups: string[][]): string[] {
  return [...new Set(groups.flat().map((u) => String(u || "").trim()).filter(Boolean))];
}

function expectedRequestQty(req: InventoryRequest): number {
  if (typeof req.receivedQuantity === "number" && req.receivedQuantity > 0) {
    return req.receivedQuantity;
  }
  if (typeof req.requestedQuantity === "number" && req.requestedQuantity > 0) {
    return req.requestedQuantity;
  }
  return Math.max(0, req.quantity ?? 0);
}

/** Sum prior putaway logs for a request (excludes the current syncKey write). */
async function sumPutawayQtyForRequest(
  clientUserId: string,
  requestId: string
): Promise<{ good: number; damaged: number }> {
  const snap = await getDocs(
    query(
      collection(db, "users", clientUserId, "inboundReceiveLogs"),
      where("inventoryRequestId", "==", requestId)
    )
  );
  let good = 0;
  let damaged = 0;
  for (const d of snap.docs) {
    good += Math.max(0, Math.floor(Number(d.data()?.goodQty) || 0));
    damaged += Math.max(0, Math.floor(Number(d.data()?.damagedQty) || 0));
  }
  return { good, damaged };
}

/**
 * Reset warehouseGood/DamagedReceivedQty from putaway logs.
 * Heals legacy dock+putaway double-counts; reopens product requests that were
 * auto-closed as "fully received" while putaway qty is still under requested
 * (admin-only close — those should stay Pending receive).
 */
export async function healInboundReceivedQtyFromPutawayLogs(input: {
  clientUserId: string;
  requestId: string;
}): Promise<{ good: number; damaged: number; reopened: boolean }> {
  const totals = await sumPutawayQtyForRequest(input.clientUserId, input.requestId);
  const requestRef = doc(
    db,
    "users",
    input.clientUserId,
    "inventoryRequests",
    input.requestId
  );
  const snap = await getDoc(requestRef);
  if (!snap.exists()) return { ...totals, reopened: false };
  const data = snap.data() as InventoryRequest;
  const prevGood = Math.max(0, Number(data.warehouseGoodReceivedQty ?? 0));
  const prevDamaged = Math.max(0, Number(data.warehouseDamagedReceivedQty ?? 0));
  const expected = expectedRequestQty(data);
  const fulfillment = String(data.fulfillmentStatus ?? "")
    .trim()
    .toLowerCase();
  const receiveMode = String(data.inboundReceiveMode ?? "normal")
    .trim()
    .toLowerCase();
  const isPartialReceive = receiveMode === "partial";
  const closedByAdmin = Boolean(String(data.closedBy ?? "").trim());
  // Only reopen accidental closes on *partial* workflow. Normal short receive
  // (e.g. 90 of 100) is intentionally closed after putaway and must stay closed.
  const shouldReopen =
    isPartialReceive &&
    data.inventoryType === "product" &&
    fulfillment === "closed" &&
    !closedByAdmin &&
    expected > 0 &&
    totals.good < expected;
  // Heal can leave normal inbounds wrongly open after a short receive — close them.
  const shouldCloseNormal =
    !isPartialReceive &&
    data.inventoryType === "product" &&
    fulfillment === "open" &&
    !closedByAdmin &&
    totals.good + totals.damaged > 0;

  const patch: Record<string, unknown> = {};
  if (prevGood !== totals.good || prevDamaged !== totals.damaged) {
    patch.warehouseGoodReceivedQty = totals.good;
    patch.warehouseDamagedReceivedQty = totals.damaged;
  }
  if (shouldReopen) {
    patch.fulfillmentStatus = "open";
    patch.closedAt = deleteField();
    patch.closeReason = deleteField();
  } else if (shouldCloseNormal) {
    patch.fulfillmentStatus = "closed";
    patch.closedAt = serverTimestamp();
    patch.closeReason = "Normal inbound — closed after receive & putaway";
    patch.receivingDate = serverTimestamp();
  }
  if (Object.keys(patch).length === 0) {
    return { ...totals, reopened: false };
  }
  patch.updatedAt = serverTimestamp();
  await updateDoc(requestRef, patch);
  return { ...totals, reopened: shouldReopen };
}

function applyPutawayExpiryBatches(input: {
  prevBatches: ExpiryBatch[] | undefined;
  prevGood: number;
  legacyExpiry: unknown;
  lineExpiry: string | null;
  goodQty: number;
  nextGood: number;
  lot?: string | null;
  requestId?: string | null;
}): { batches: ExpiryBatch[]; earliest: string | null } | null {
  const { goodQty, nextGood, lot, requestId } = input;
  if (goodQty <= 0) return null;

  const lineExpiry =
    input.lineExpiry ||
    expiryBatchIso(input.legacyExpiry) ||
    earliestExpiryFromBatches(
      seedExpiryBatchesFromLegacy(input.prevBatches, input.prevGood, input.legacyExpiry)
    );
  if (!lineExpiry) return null;

  const prevBatches = seedExpiryBatchesFromLegacy(
    input.prevBatches,
    input.prevGood,
    input.legacyExpiry
  );
  let batches = mergeExpiryBatch(prevBatches, {
    expiry: lineExpiry,
    quantity: goodQty,
    lot: lot ?? null,
    requestId: requestId || null,
  });
  // Keep lot totals aligned with sellable on-hand after this putaway.
  const sum = batches.reduce((total, batch) => total + Math.max(0, batch.quantity), 0);
  if (sum < nextGood) {
    batches = mergeExpiryBatch(batches, {
      expiry: lineExpiry,
      quantity: nextGood - sum,
      lot: lot ?? null,
      requestId: requestId || null,
    });
  }
  batches = consolidateExpiryBatchesByDate(batches);
  return { batches, earliest: earliestExpiryFromBatches(batches) };
}

/** After warehouse putaway — update client sellable stock (good) or damaged on hand. */
export async function syncClientInventoryFromPutaway(input: {
  warehouseId: string;
  cartonId: string;
  carton: WarehouseCartonDoc;
  applied: PutawaySyncAssignment[];
  operatorId?: string | null;
}): Promise<ClientInventoryPutawayPushHints> {
  const shopifyHints: ShopifyInventoryPushHint[] = [];
  const ebayHints: EbayInventoryPushHint[] = [];
  // Closed cross-dock (placeholder SKU only) never updates client inventory.
  // Opened / convert-to-open-receive cartons do sync once real SKUs exist.
  if (
    input.carton.receiveMode === "crossdock" &&
    (isCrossdockClosedCarton(input.carton) || input.carton.isClosedCrossdock === true)
  ) {
    return { shopifyPushHints: shopifyHints, ebayPushHints: ebayHints };
  }

  for (const assignment of input.applied) {
    const line = input.carton.lines?.find((l) => l.lineId === assignment.lineId);
    if (!line?.clientId?.trim()) continue;

    const productReturnId =
      line.productReturnId?.trim() || input.carton.productReturnId?.trim() || "";
    if (productReturnId) {
      // Returns: credit client inventory on putaway (no Return QC step).
      if (line.condition !== "damaged") {
        try {
          const photos = cartonPhotoUrls(input.carton);
          const dest = assignment.binPath || assignment.stagingArea || "storage";
          const note = input.carton.notes?.trim();
          await creditReturnInventory({
            ownerUserId: line.clientId.trim(),
            returnId: productReturnId,
            quantity: assignment.quantity,
            operatorId: input.operatorId,
            summaryNote: [
              `Return putaway ${input.carton.cartonCode} → ${dest}`,
              note ? `Receive remarks: ${note}` : null,
            ]
              .filter(Boolean)
              .join("\n"),
            photoUrls: photos,
          });
        } catch (err) {
          console.error("[syncClientInventoryFromPutaway] return credit failed", err);
        }
      }
      continue;
    }

    const hints = await syncPutawayLine({
      warehouseId: input.warehouseId,
      cartonId: input.cartonId,
      carton: input.carton,
      line,
      putawayQty: assignment.quantity,
      binId: assignment.binId ?? null,
      binPath: assignment.binPath ?? null,
      stagingArea: assignment.stagingArea ?? null,
      operatorId: input.operatorId ?? null,
    });
    if (hints.shopify) shopifyHints.push(hints.shopify);
    if (hints.ebay) ebayHints.push(hints.ebay);
  }
  return { shopifyPushHints: shopifyHints, ebayPushHints: ebayHints };
}

async function syncPutawayLine(input: {
  warehouseId: string;
  cartonId: string;
  carton: WarehouseCartonDoc;
  line: WarehouseCartonLine;
  putawayQty: number;
  binId: string | null;
  binPath: string | null;
  stagingArea: string | null;
  operatorId: string | null;
}): Promise<{ shopify: ShopifyInventoryPushHint | null; ebay: EbayInventoryPushHint | null }> {
  const clientUserId = input.line.clientId!.trim();
  const syncKey = buildSyncKey({
    warehouseId: input.warehouseId,
    cartonId: input.cartonId,
    lineId: input.line.lineId,
    binId: input.binId,
    stagingArea: input.stagingArea,
  });

  const logRef = doc(db, "users", clientUserId, "inboundReceiveLogs", syncKey);
  const existingLog = await getDoc(logRef);

  const requestId = input.line.inventoryRequestId?.trim() || input.carton.inventoryRequestId?.trim() || "";
  let requestData: InventoryRequest | null = null;
  if (requestId) {
    const reqSnap = await getDoc(doc(db, "users", clientUserId, "inventoryRequests", requestId));
    if (reqSnap.exists()) {
      requestData = { id: reqSnap.id, ...(reqSnap.data() as Omit<InventoryRequest, "id">) };
    }
  }

  const photoUrls = mergePhotoUrls(cartonPhotoUrls(input.carton), requestRemarksPhotoUrls(requestData));
  const productPhotoUrls = requestPhotoUrls(requestData);

  // Already synced qty — still backfill missing product photos / receiving date / remarks photos when possible.
  if (existingLog.exists()) {
    const inventoryId = String(existingLog.data()?.inventoryId ?? "").trim();
    if (!inventoryId) return { shopify: null, ebay: null };
    const invRef = doc(db, "users", clientUserId, "inventory", inventoryId);
    const invSnap = await getDoc(invRef);
    if (!invSnap.exists()) return { shopify: null, ebay: null };
    const patch: Record<string, unknown> = {};
    const rawProductUrls = Array.isArray(invSnap.data()?.imageUrls)
      ? (invSnap.data()?.imageUrls as string[]).map((u) => String(u || "").trim()).filter(Boolean)
      : typeof invSnap.data()?.imageUrl === "string" && String(invSnap.data()?.imageUrl).trim()
        ? [String(invSnap.data()?.imageUrl).trim()]
        : [];
    const legacyReceiveOnProduct = rawProductUrls.filter(isWarehouseReceivePhotoUrl);
    const prevProductUrls = rawProductUrls.filter((u) => !isWarehouseReceivePhotoUrl(u));
    if (productPhotoUrls.length > 0 && prevProductUrls.length === 0) {
      patch.imageUrls = productPhotoUrls;
      patch.imageUrl = productPhotoUrls[0];
    } else if (legacyReceiveOnProduct.length > 0) {
      patch.imageUrls = prevProductUrls;
      patch.imageUrl = prevProductUrls[0] ?? null;
    }
    const prevRemarksUrls = Array.isArray(invSnap.data()?.remarksImageUrls)
      ? (invSnap.data()?.remarksImageUrls as string[]).map((u) => String(u || "").trim()).filter(Boolean)
      : [];
    const remarksMerged = mergePhotoUrls(prevRemarksUrls, photoUrls, legacyReceiveOnProduct);
    if (remarksMerged.length > 0 && (prevRemarksUrls.length === 0 || legacyReceiveOnProduct.length > 0)) {
      patch.remarksImageUrls = remarksMerged;
    }
    if (!invSnap.data()?.receivingDate) {
      patch.receivingDate = serverTimestamp();
    }
    // Strip warehouse placeholder SKUs so the client can add a real SKU once.
    if (isWarehousePlaceholderSku(String(invSnap.data()?.sku ?? ""))) {
      patch.sku = deleteField();
    }
    if (Object.keys(patch).length === 0) return { shopify: null, ebay: null };
    patch.updatedAt = serverTimestamp();
    await updateDoc(invRef, patch);
    return { shopify: null, ebay: null };
  }

  const isDamaged = input.line.condition === "damaged";
  const goodQty = isDamaged ? 0 : Math.max(0, Math.floor(input.putawayQty));
  const damagedQty = isDamaged ? Math.max(0, Math.floor(input.putawayQty)) : 0;
  if (goodQty === 0 && damagedQty === 0) return { shopify: null, ebay: null };

  const productName =
    input.line.productTitle?.trim() ||
    (requestData?.inventoryType === "container"
      ? null
      : requestData?.productName?.trim()) ||
    input.carton.productTitle?.trim() ||
    "Product";
  // Never credit client inventory with warehouse NOSKU-* placeholders.
  const sku = clientFacingSku(
    input.line.sku?.trim() ||
      (requestData?.inventoryType === "container" ? null : requestData?.sku?.trim()) ||
      null
  );
  const isRestock = requestData?.productSubType === "restock";
  const remarks = input.carton.notes?.trim() || requestData?.remarks?.trim() || null;

  const inventoryRef = await findInventoryDocRef(clientUserId, {
    requestId,
    requestData,
    productName,
    sku,
    productId:
      requestData?.inventoryType === "container"
        ? null
        : requestData?.productId?.trim() || null,
  });

  // Putaway logs are the source of truth for warehouseGoodReceivedQty (avoids
  // double-count when dock receive previously bumped the same field).
  const priorPutaway =
    requestId && requestData?.inventoryType !== "container"
      ? await sumPutawayQtyForRequest(clientUserId, requestId)
      : { good: 0, damaged: 0 };

  await runTransaction(db, async (tx) => {
    const logSnap = await tx.get(logRef);
    if (logSnap.exists()) return;

    const invSnap = await tx.get(inventoryRef);
    const prevGood = invSnap.exists() ? Math.max(0, Number(invSnap.data()?.quantity ?? 0)) : 0;
    const prevDamaged = invSnap.exists()
      ? Math.max(0, Number(invSnap.data()?.damagedQuantity ?? 0))
      : 0;
    const nextGood = prevGood + goodQty;
    const nextDamaged = prevDamaged + damagedQty;

    const invPatch: Record<string, unknown> = {
      quantity: nextGood,
      damagedQuantity: nextDamaged,
      status: nextGood > 0 ? "In Stock" : "Out of Stock",
      updatedAt: serverTimestamp(),
      // Warehouse putaway is the moment stock is received into client inventory.
      receivingDate: serverTimestamp(),
    };
    if (damagedQty > 0) {
      invPatch.quarantineAt = serverTimestamp();
    }

    if (!invSnap.exists()) {
      invPatch.productName = productName;
      if (sku) invPatch.sku = sku;
      invPatch.dateAdded = serverTimestamp();
      invPatch.inventoryType = "product";
      if (requestId) invPatch.sourceRequestId = requestId;
      if (requestData?.retailIdentifier) invPatch.retailIdentifier = requestData.retailIdentifier;
      if (requestData?.expiryDate) invPatch.expiryDate = requestData.expiryDate;
      if (requestData?.unitLengthIn != null) invPatch.unitLengthIn = Number(requestData.unitLengthIn);
      if (requestData?.unitWidthIn != null) invPatch.unitWidthIn = Number(requestData.unitWidthIn);
      if (requestData?.unitHeightIn != null) invPatch.unitHeightIn = Number(requestData.unitHeightIn);
      if (requestData?.unitWeightLb != null) invPatch.unitWeightLb = Number(requestData.unitWeightLb);
      if (Array.isArray(requestData?.inboundTrackings) && requestData.inboundTrackings.length > 0) {
        invPatch.inboundTrackings = requestData.inboundTrackings;
      }
      if (remarks) invPatch.remarks = remarks;
      if (photoUrls.length > 0) {
        invPatch.remarksImageUrls = photoUrls;
      }
      if (productPhotoUrls.length > 0) {
        invPatch.imageUrls = productPhotoUrls;
        invPatch.imageUrl = productPhotoUrls[0];
      }
      const createdExpiry = applyPutawayExpiryBatches({
        prevBatches: undefined,
        prevGood: 0,
        legacyExpiry: requestData?.expiryDate,
        lineExpiry:
          expiryBatchIso(input.line.expiry) || expiryBatchIso(requestData?.expiryDate),
        goodQty,
        nextGood,
        lot: input.line.lot ?? null,
        requestId: requestId || null,
      });
      if (createdExpiry) {
        invPatch.expiryBatches = createdExpiry.batches;
        if (createdExpiry.earliest) invPatch.expiryDate = createdExpiry.earliest;
      } else if (requestData?.expiryDate) {
        invPatch.expiryDate = requestData.expiryDate;
      }
      tx.set(inventoryRef, invPatch);
    } else {
      if (isWarehousePlaceholderSku(String(invSnap.data()?.sku ?? ""))) {
        invPatch.sku = deleteField();
      }
      if (remarks) invPatch.remarks = remarks;
      if (photoUrls.length > 0) {
        const prevRemarks = Array.isArray(invSnap.data()?.remarksImageUrls)
          ? (invSnap.data()?.remarksImageUrls as string[]).map((u) => String(u || "").trim()).filter(Boolean)
          : [];
        invPatch.remarksImageUrls = mergePhotoUrls(prevRemarks, photoUrls);
      }
      if (productPhotoUrls.length > 0) {
        const prevUrls = Array.isArray(invSnap.data()?.imageUrls)
          ? (invSnap.data()?.imageUrls as string[]).map((u) => String(u || "").trim()).filter(Boolean)
          : [];
        const prevSingle =
          typeof invSnap.data()?.imageUrl === "string" && String(invSnap.data()?.imageUrl).trim()
            ? [String(invSnap.data()?.imageUrl).trim()]
            : [];
        if (prevUrls.length === 0 && prevSingle.length === 0) {
          invPatch.imageUrls = productPhotoUrls;
          invPatch.imageUrl = productPhotoUrls[0];
        }
      }
      if (requestId && !invSnap.data()?.sourceRequestId) {
        invPatch.sourceRequestId = requestId;
      }
      // Prefer inbound-request measurements (client or warehouse may set/correct them).
      if (requestData?.unitLengthIn != null) invPatch.unitLengthIn = Number(requestData.unitLengthIn);
      if (requestData?.unitWidthIn != null) invPatch.unitWidthIn = Number(requestData.unitWidthIn);
      if (requestData?.unitHeightIn != null) invPatch.unitHeightIn = Number(requestData.unitHeightIn);
      if (requestData?.unitWeightLb != null) invPatch.unitWeightLb = Number(requestData.unitWeightLb);
      // Don't overwrite an earlier receiving date on restock — only set if missing.
      if (invSnap.data()?.receivingDate) {
        delete invPatch.receivingDate;
      }
      const restockExpiry = applyPutawayExpiryBatches({
        prevBatches: invSnap.data()?.expiryBatches as ExpiryBatch[] | undefined,
        prevGood,
        legacyExpiry: invSnap.data()?.expiryDate ?? requestData?.expiryDate,
        lineExpiry:
          expiryBatchIso(input.line.expiry) ||
          expiryBatchIso(requestData?.expiryDate) ||
          expiryBatchIso(invSnap.data()?.expiryDate),
        goodQty,
        nextGood,
        lot: input.line.lot ?? null,
        requestId: requestId || null,
      });
      if (restockExpiry) {
        invPatch.expiryBatches = restockExpiry.batches;
        if (restockExpiry.earliest) invPatch.expiryDate = restockExpiry.earliest;
      }
      tx.update(inventoryRef, invPatch);
    }

    tx.set(logRef, {
      inventoryId: inventoryRef.id,
      inventoryRequestId: requestId || null,
      productName,
      sku,
      eventType: isRestock ? "restock" : "initial",
      goodQty,
      damagedQty,
      goodQtyBefore: prevGood,
      goodQtyAfter: nextGood,
      damagedQtyBefore: prevDamaged,
      damagedQtyAfter: nextDamaged,
      remarks,
      photoUrls,
      warehouseId: input.warehouseId,
      cartonId: input.cartonId,
      cartonCode: input.carton.cartonCode,
      lineId: input.line.lineId,
      binPath: input.binPath,
      stagingArea: input.stagingArea ?? input.line.stagingArea ?? input.carton.stagingArea ?? null,
      operatorId: input.operatorId,
      putawayAt: serverTimestamp(),
      expiry:
        expiryBatchIso(input.line.expiry) || expiryBatchIso(requestData?.expiryDate) || null,
      lot: input.line.lot?.trim() || null,
      syncKey,
    });

    if (requestId && requestData) {
      const reqRef = doc(db, "users", clientUserId, "inventoryRequests", requestId);
      const isContainerReq = requestData.inventoryType === "container";
      const prevReqGood = Math.max(0, Number(requestData.warehouseGoodReceivedQty ?? 0));
      const prevReqDamaged = Math.max(0, Number(requestData.warehouseDamagedReceivedQty ?? 0));
      // Container handling is 1 unit — don't inflate with product SKU quantities inside.
      // Products: prior putaway logs + this putaway (heals dock+putaway double-counts).
      const nextReqGood = isContainerReq
        ? Math.max(prevReqGood, 1)
        : priorPutaway.good + goodQty;
      const nextReqDamaged = isContainerReq
        ? prevReqDamaged
        : priorPutaway.damaged + damagedQty;
      const expected = isContainerReq ? 1 : expectedRequestQty(requestData);
      const totalReceived = isContainerReq
        ? nextReqGood
        : nextReqGood + nextReqDamaged;

      const alreadyClosed =
        requestData.fulfillmentStatus === "closed";
      const receiveMode = String(requestData.inboundReceiveMode ?? "normal")
        .trim()
        .toLowerCase();
      const isPartialReceive = receiveMode === "partial";

      const reqPatch: Record<string, unknown> = {
        warehouseGoodReceivedQty: nextReqGood,
        warehouseDamagedReceivedQty: nextReqDamaged,
        fulfillmentStatus: alreadyClosed ? "closed" : "open",
        updatedAt: serverTimestamp(),
      };

      // Remember putaway destination for later partial receives (same bin by default).
      const putawayBinPath = String(input.binPath ?? "").trim() || null;
      const putawayArea =
        String(input.stagingArea ?? input.line.stagingArea ?? "").trim() || null;
      if (goodQty > 0) {
        reqPatch.lastGoodPutawayWarehouseId = input.warehouseId;
        reqPatch.lastGoodPutawayBinPath = putawayBinPath;
        reqPatch.lastGoodPutawayBinId = putawayBinPath ? input.line.binId ?? null : null;
        reqPatch.lastGoodPutawayAreaCode = putawayBinPath ? null : putawayArea;
      }
      if (damagedQty > 0) {
        reqPatch.lastDamagedPutawayWarehouseId = input.warehouseId;
        reqPatch.lastDamagedPutawayBinPath = putawayBinPath;
        reqPatch.lastDamagedPutawayBinId = putawayBinPath
          ? input.line.binId ?? null
          : null;
        reqPatch.lastDamagedPutawayAreaCode = putawayBinPath ? null : putawayArea;
      }

      // Normal product inbound: close after receive + putaway.
      // Partial stays open until an admin closes manually (multi-lot / over-receive).
      // Container handling still auto-closes once contents are put away.
      if (!alreadyClosed) {
        if (isContainerReq && totalReceived >= expected && expected > 0) {
          reqPatch.fulfillmentStatus = "closed";
          reqPatch.closedAt = serverTimestamp();
          reqPatch.closeReason =
            "Container contents put away — products added to inventory";
          reqPatch.receivingDate = serverTimestamp();
        } else if (!isContainerReq && !isPartialReceive) {
          reqPatch.fulfillmentStatus = "closed";
          reqPatch.closedAt = serverTimestamp();
          reqPatch.closeReason = "Normal inbound — closed after receive & putaway";
          reqPatch.receivingDate = serverTimestamp();
        }
      }

      tx.update(reqRef, reqPatch);
    }
  });

  try {
    const { linkInventoryToBillingCycles } = await import("@/lib/pallet-storage-receive-billing");
    await linkInventoryToBillingCycles({
      userId: clientUserId,
      inventoryId: inventoryRef.id,
      receiveBatchId: input.cartonId,
    });
  } catch (err) {
    console.error("[syncPutawayLine] storage billing link failed", err);
  }

  if (goodQty <= 0) return { shopify: null, ebay: null };
  const invAfter = await getDoc(inventoryRef);
  if (!invAfter.exists()) return { shopify: null, ebay: null };
  const data = invAfter.data() || {};
  const newQuantity = Math.max(0, Math.floor(Number(data.quantity) || 0));

  let shopify: ShopifyInventoryPushHint | null = null;
  if (data.source === "shopify") {
    const shop = typeof data.shop === "string" ? data.shop.trim() : "";
    const shopifyVariantId =
      data.shopifyVariantId != null ? String(data.shopifyVariantId).trim() : "";
    if (shop && shopifyVariantId) {
      shopify = {
        userId: clientUserId,
        shop,
        shopifyVariantId,
        shopifyInventoryItemId:
          data.shopifyInventoryItemId != null ? String(data.shopifyInventoryItemId) : null,
        newQuantity,
      };
    }
  }

  let ebay: EbayInventoryPushHint | null = null;
  if (data.source === "ebay") {
    const connectionId =
      data.ebayConnectionId != null ? String(data.ebayConnectionId).trim() : "";
    const offerId = data.ebayOfferId != null ? String(data.ebayOfferId).trim() : "";
    const listingId = data.ebayListingId != null ? String(data.ebayListingId).trim() : "";
    if (connectionId && (offerId || listingId)) {
      ebay = {
        userId: clientUserId,
        connectionId,
        offerId: offerId || null,
        listingId: listingId || null,
        newQuantity,
      };
    }
  }

  return { shopify, ebay };
}

async function findInventoryDocRef(
  clientUserId: string,
  input: {
    requestId: string;
    requestData: InventoryRequest | null;
    productName: string;
    sku: string | null;
    productId: string | null;
  }
) {
  const inventoryCol = collection(db, "users", clientUserId, "inventory");

  if (input.productId) {
    const ref = doc(inventoryCol, input.productId);
    const snap = await getDoc(ref);
    if (snap.exists()) return ref;
  }

  // Container handling requests can link many SKUs — never merge them into one inventory row.
  if (input.requestId && input.requestData?.inventoryType !== "container") {
    const snap = await getDocs(
      query(inventoryCol, where("sourceRequestId", "==", input.requestId), limit(1))
    );
    if (!snap.empty) return snap.docs[0].ref;
  }

  if (input.sku) {
    const snap = await getDocs(query(inventoryCol, where("sku", "==", input.sku), limit(5)));
    const match = snap.docs.find((d) => {
      const name = String(d.data().productName ?? "");
      return norm(name) === norm(input.productName);
    });
    if (match) return match.ref;
  }

  return doc(inventoryCol);
}

/** Admin closes an inbound request (short ship, over-receive, or client done). */
export async function closeInventoryRequest(input: {
  clientUserId: string;
  requestId: string;
  closedBy: string;
  closeReason?: string | null;
  /** Optional note visible to the client on inventory remarks. */
  closeRemarks?: string | null;
}): Promise<void> {
  const ref = doc(db, "users", input.clientUserId, "inventoryRequests", input.requestId);
  const remarksNote = input.closeRemarks?.trim() || "";

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Request not found.");
    const data = snap.data() as InventoryRequest;
    if (data.status !== "approved") {
      throw new Error("Only approved requests can be closed.");
    }
    if (String(data.fulfillmentStatus ?? "").trim().toLowerCase() === "closed") {
      throw new Error("This inbound is already closed.");
    }

    const patch: Record<string, unknown> = {
      fulfillmentStatus: "closed",
      closedAt: Timestamp.now(),
      closedBy: input.closedBy,
      closeReason: input.closeReason?.trim() || "Closed by admin",
      updatedAt: serverTimestamp(),
    };

    if (remarksNote) {
      patch.closeRemarks = remarksNote;
    }

    tx.update(ref, patch);
  });

  // Detach inventory rows from this inbound so the client table stops showing
  // "Receiving" / recv progress after close (sourceRequestId would otherwise keep linking).
  try {
    const inventoryCol = collection(db, "users", input.clientUserId, "inventory");
    const linked = await getDocs(
      query(inventoryCol, where("sourceRequestId", "==", input.requestId), limit(25))
    );
    await Promise.all(
      linked.docs.map((inventoryDoc) =>
        updateDoc(inventoryDoc.ref, {
          sourceRequestId: deleteField(),
          updatedAt: serverTimestamp(),
        })
      )
    );
  } catch (err) {
    console.warn("[closeInventoryRequest] clear sourceRequestId failed", err);
  }

  if (!remarksNote) return;

  try {
    const { appendInboundRemarksLog } = await import("@/lib/inventory-remarks-log");
    await appendInboundRemarksLog({
      clientUserId: input.clientUserId,
      requestId: input.requestId,
      entries: [{ text: `[Closed] ${remarksNote}`, imageUrls: [] }],
      by: input.closedBy,
      source: "admin_close",
    });
  } catch (err) {
    console.warn("[closeInventoryRequest] remarks log append failed", err);
  }
}
