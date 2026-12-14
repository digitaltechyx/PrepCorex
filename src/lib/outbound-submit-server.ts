import { Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { buildClientFefoStockRows, fefoLotsForProduct } from "@/lib/client-fefo-stock";
import { earliestExpiryFromBatches } from "@/lib/inventory-expiry-batches";
import {
  removeUndefined,
  reserveDeductibleRowsGroupedByProduct,
  shipmentLineIsPrepOnly,
  shipmentUnits,
  type DeductibleInventoryRow,
} from "@/lib/outbound-reserve-core";

/** Validation / business-rule failure that is safe to show to the operator. */
export class OutboundSubmitError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "OutboundSubmitError";
    this.status = status;
  }
}

/** Statuses a creator may set; anything else becomes `pending`. */
const CREATE_ALLOWED_STATUSES = new Set(["pending", "awaiting_label_upload", "awaiting_label"]);

/** Reserve / confirm / dispatch markers are server-managed — never trusted from the browser. */
const SERVER_OWNED_KEYS = [
  "id",
  "clientInventoryDeductionTiming",
  "clientInventoryDeductedAt",
  "clientInventoryRestoredAt",
  "clientInventoryReserveBackfilledAt",
  "warehouseDispatchStatus",
  "warehouseDispatchedClientSyncAt",
  "confirmedAt",
  "confirmedBy",
  "invoiceId",
  "invoiceNumber",
  "invoiceStatus",
] as const;

/** `{ __ts: millis }` (sent by outbound-submit-client) → Admin Timestamp. */
export function decodeApiTimestamps(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeApiTimestamps);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1 && keys[0] === "__ts") {
      const ms = Number(record.__ts);
      if (Number.isFinite(ms)) return Timestamp.fromMillis(ms);
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) {
      out[key] = decodeApiTimestamps(item);
    }
    return out;
  }
  return value;
}

export function prepareOutboundRequestData(input: {
  raw: Record<string, unknown>;
  clientUserId: string;
  clientName: string;
  organizationId: string;
  actorUid: string;
  scope: "self" | "platform" | "partner";
}): Record<string, unknown> {
  const data = decodeApiTimestamps(input.raw) as Record<string, unknown>;
  for (const key of SERVER_OWNED_KEYS) delete data[key];

  const shipments = (Array.isArray(data.shipments) ? data.shipments : []).filter(
    (row): row is Record<string, unknown> => Boolean(row) && typeof row === "object"
  );
  if (shipments.length === 0) {
    throw new OutboundSubmitError("Outbound request must include at least one line.");
  }
  for (const shipment of shipments) {
    if (Math.floor(Number(shipment.quantity) || 0) < 1) {
      throw new OutboundSubmitError("Each outbound line needs a quantity of at least 1.");
    }
  }

  const status = String(data.status || "pending").trim().toLowerCase();
  const now = Timestamp.now();
  data.shipments = shipments;
  data.userId = input.clientUserId;
  data.userName = String(data.userName || "").trim() || input.clientName;
  data.organizationId = input.organizationId;
  data.status = CREATE_ALLOWED_STATUSES.has(status) ? status : "pending";
  data.requestedBy = String(data.requestedBy || "").trim() || input.clientUserId;
  if (!data.requestedAt) data.requestedAt = now;
  if (!data.date) data.date = now;
  if (input.scope === "self") delete data.approvalSource;
  data.submittedVia = "admin_api";
  data.submittedByUid = input.actorUid;
  return data;
}

/**
 * Mirror of client-fefo-hydrate (Admin SDK): when an inventory doc has no expiry lots but the
 * FEFO tab would show some (receive logs / inbound requests), persist them before reserving.
 * Reads only the requested product docs unless hydration is actually needed.
 */
async function hydrateMissingExpiryBatchesAdmin(
  clientUserId: string,
  productIds: string[]
): Promise<void> {
  const ids = [...new Set(productIds.map((id) => String(id || "").trim()).filter(Boolean))];
  if (ids.length === 0) return;

  const db = adminDb();
  const userRef = db.collection("users").doc(clientUserId);
  const productSnaps = await db.getAll(...ids.map((id) => userRef.collection("inventory").doc(id)));
  const needsHydrate = productSnaps.filter((snap: FirebaseFirestore.DocumentSnapshot) => {
    if (!snap.exists) return false;
    const batches = (snap.data() || {}).expiryBatches;
    if (!Array.isArray(batches) || batches.length === 0) return true;
    return !batches.some(
      (b: unknown) =>
        b &&
        typeof b === "object" &&
        String((b as { expiry?: unknown }).expiry ?? "").trim() &&
        Math.max(0, Math.floor(Number((b as { quantity?: unknown }).quantity) || 0)) > 0
    );
  });
  if (needsHydrate.length === 0) return;

  const [invSnap, reqSnap, logSnap] = await Promise.all([
    userRef.collection("inventory").get(),
    userRef.collection("inventoryRequests").get(),
    userRef.collection("inboundReceiveLogs").get(),
  ]);
  const toDocs = (snap: FirebaseFirestore.QuerySnapshot) =>
    snap.docs.map((d) => ({ id: d.id, data: d.data() as Record<string, unknown> }));

  const rows = buildClientFefoStockRows(toDocs(invSnap), toDocs(reqSnap), new Date(), toDocs(logSnap));

  await Promise.all(
    needsHydrate.map(async (snap: FirebaseFirestore.DocumentSnapshot) => {
      const data = (snap.data() || {}) as Record<string, unknown>;
      const lots = fefoLotsForProduct(rows, {
        id: snap.id,
        sku: String(data.sku ?? ""),
        productName: String(data.productName ?? ""),
      });
      if (lots.length === 0) return;
      await snap.ref.update({
        expiryBatches: lots.map((lot) => ({
          expiry: lot.expiry,
          quantity: lot.quantity,
          lot: null,
          requestId: null,
        })),
        expiryDate: earliestExpiryFromBatches(lots),
      });
    })
  );
}

/**
 * Admin SDK twin of createOutboundRequestWithClientReserve: one transaction that reserves
 * client sellable inventory (FEFO/FIFO/manual lots, change logs) and creates the shipmentRequest.
 * `requestData` must already be sanitized by prepareOutboundRequestData.
 */
export async function createOutboundRequestAdmin(input: {
  clientUserId: string;
  requestData: Record<string, unknown>;
}): Promise<{ requestId: string; reservedProductIds: string[] }> {
  const db = adminDb();
  const userRef = db.collection("users").doc(input.clientUserId);
  const requestRef = userRef.collection("shipmentRequests").doc();
  const reservedAt = Timestamp.now();

  const shipments = input.requestData.shipments as Array<Record<string, unknown>>;
  const deductible = shipments
    .map((shipment, index) => ({ shipment, index }))
    .filter(({ shipment }) => !shipmentLineIsPrepOnly(shipment));

  const hydrateIds = deductible
    .map(({ shipment }) => String(shipment.productId ?? "").trim())
    .filter(Boolean);
  if (hydrateIds.length > 0) {
    try {
      await hydrateMissingExpiryBatchesAdmin(input.clientUserId, hydrateIds);
    } catch (err) {
      console.warn("[createOutboundRequestAdmin] FEFO hydrate skipped", err);
    }
  }

  let reservedProductIds: string[] = [];
  await db.runTransaction(async (transaction: FirebaseFirestore.Transaction) => {
    const inventoryReads: DeductibleInventoryRow[] = await Promise.all(
      deductible.map(async ({ shipment, index }) => {
        const productId = String(shipment.productId ?? "").trim();
        if (!productId) throw new OutboundSubmitError("Missing product on shipment line.");
        const inventoryRef: FirebaseFirestore.DocumentReference = userRef
          .collection("inventory")
          .doc(productId);
        const inventorySnap = await transaction.get(inventoryRef);
        if (!inventorySnap.exists) {
          throw new OutboundSubmitError(`Product ${productId} not found in inventory.`, 404);
        }
        return {
          shipment,
          index,
          productId,
          inventoryRef,
          inventorySnap,
          totalUnits: shipmentUnits(input.requestData, shipment, index),
        };
      })
    );

    reservedProductIds = reserveDeductibleRowsGroupedByProduct({
      transaction,
      changeLogRef: (logId) => userRef.collection("inventoryChangeLogs").doc(logId),
      clientUserId: input.clientUserId,
      requestId: requestRef.id,
      requestData: input.requestData,
      rows: inventoryReads,
      reservedAt,
      awaitingShipDetail: "Outbound Scheduled",
    });

    const requestPayload: Record<string, unknown> = { ...input.requestData };
    if (reservedProductIds.length > 0) {
      requestPayload.clientInventoryDeductionTiming = "create";
      requestPayload.clientInventoryDeductedAt = reservedAt;
    }
    transaction.set(requestRef, removeUndefined(requestPayload) as Record<string, unknown>);
  });

  return { requestId: requestRef.id, reservedProductIds };
}

/** `sourceInventoryRequestId` on the line, or the id inside a `prep:{inboundId}` product id. */
function prepSourceInboundId(shipment: Record<string, unknown>): string {
  const explicit = String(shipment.sourceInventoryRequestId ?? "").trim();
  if (explicit) return explicit;
  const productId = String(shipment.productId ?? "");
  return productId.startsWith("prep:") ? productId.slice("prep:".length).trim() : "";
}

/**
 * Admin SDK twin of getCommittedPrepUnitsAgainstInbound: units already reserved against an
 * inbound by other open pre-outbounds (single-field `in` filter — no composite index needed).
 */
export async function getCommittedPrepUnitsAgainstInboundAdmin(
  clientUserId: string,
  inboundRequestId: string,
  excludeRequestId?: string
): Promise<number> {
  const snap = await adminDb()
    .collection("users")
    .doc(clientUserId)
    .collection("shipmentRequests")
    .where("status", "in", ["pending", "awaiting_label_upload", "confirmed"])
    .get();

  let committed = 0;
  for (const reqDoc of snap.docs) {
    if (excludeRequestId && reqDoc.id === excludeRequestId) continue;
    const data = reqDoc.data() as Record<string, unknown>;
    if (data.warehouseDispatchStatus === "dispatched") continue;
    if (data.clientInventoryDeductedAt) continue;
    const lines = Array.isArray(data.shipments) ? (data.shipments as Array<Record<string, unknown>>) : [];
    lines.forEach((shipment, index) => {
      if (prepSourceInboundId(shipment) !== inboundRequestId) return;
      committed += shipmentUnits(data, shipment, index);
    });
  }
  return committed;
}
