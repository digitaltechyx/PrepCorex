/**
 * Per-client Firestore subcollections that white-label partner operators (and platform
 * admins) may read through the Admin SDK route `/api/admin/client-collection`.
 *
 * Shared by the API route (allowlist) and the browser (path parsing for the
 * permission-denied fallback in `useCollection`). No server imports here.
 */
export const PARTNER_READABLE_CLIENT_COLLECTIONS = [
  "inventory",
  "shipped",
  "shipmentRequests",
  "inventoryRequests",
  "inboundBatches",
  "productReturns",
  "disposeRequests",
  "disposeBatches",
  "deleteRequests",
  "restockHistory",
  "recycledShipped",
  "recycledRestockHistory",
  "recycledInventory",
  "deleteLogs",
  "editLogs",
  "inventoryTransfers",
] as const;

export type PartnerReadableClientCollection =
  (typeof PARTNER_READABLE_CLIENT_COLLECTIONS)[number];

export function isPartnerReadableClientCollection(
  name: string
): name is PartnerReadableClientCollection {
  return (PARTNER_READABLE_CLIENT_COLLECTIONS as readonly string[]).includes(name);
}

/** Parses `users/{uid}/{collection}` (exactly 3 segments, allowlisted collection). */
export function parsePartnerReadableClientPath(
  path: string
): { userId: string; collection: PartnerReadableClientCollection } | null {
  const parts = String(path || "")
    .split("/")
    .map((p) => p.trim());
  if (parts.length !== 3 || parts[0] !== "users") return null;
  const [, userId, collection] = parts;
  if (!userId || !isPartnerReadableClientCollection(collection)) return null;
  return { userId, collection };
}

/** Default / max docs returned per collection by the Admin SDK route (bounded reads). */
export const CLIENT_COLLECTION_DEFAULT_LIMIT = 1000;
export const CLIENT_COLLECTION_MAX_LIMIT = 2000;
/** Per-user cap when listing a whole organization in one request. */
export const CLIENT_COLLECTION_ORG_PER_USER_LIMIT = 300;
