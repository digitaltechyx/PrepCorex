/**
 * Shared Pending-count rules for:
 * - Notifications Pending tab
 * - Admin sidebar Notifications badge
 * - Admin dashboard "Pending Requests" card
 *
 * Keep these in sync — do not diverge client vs server filters.
 */

function normStatus(status: unknown): string {
  return String(status || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^\w]/g, "")
    .replace(/_+/g, "_");
}

export function isPendingRequestStatus(status: unknown): boolean {
  return normStatus(status) === "pending";
}

/** Notifications Pending tab treats inbound `pending_approval` the same as `pending`. */
export function isPendingInventoryNotificationStatus(status: unknown): boolean {
  const s = normStatus(status);
  return s === "pending" || s === "pending_approval";
}

/** Firestore `in` values that normalize to a pending inbound notification. */
export const INVENTORY_PENDING_STATUS_QUERY = [
  "pending",
  "Pending",
  "pending_approval",
  "Pending Approval",
  "pending approval",
] as const;

/** Inbound/dispose batch parents stay actionable while pending or partial. */
export function isActionableBatchStatus(status: unknown): boolean {
  const s = normStatus(status);
  return s === "pending" || s === "partial";
}

export type PendingNotificationCountItem = {
  id: string;
  uid: string;
  status?: unknown;
  batchId?: string;
  totalLines?: number;
};

export type PendingNotificationCountBags = {
  ship: PendingNotificationCountItem[];
  inv: PendingNotificationCountItem[];
  ret: PendingNotificationCountItem[];
  dispose: PendingNotificationCountItem[];
  del: PendingNotificationCountItem[];
  quarantine: PendingNotificationCountItem[];
  labelRefund: PendingNotificationCountItem[];
  inboundBatches: PendingNotificationCountItem[];
  disposeBatches: PendingNotificationCountItem[];
  wallet: PendingNotificationCountItem[];
  apiFee: PendingNotificationCountItem[];
};

/**
 * Count rows that belong on Notifications → Pending (managed users only).
 * Each inbound request is its own row, including lines inside a multi-line batch.
 * Dispose lines that belong to a batch are replaced by that batch row.
 * A partial dispose batch stays on Pending.
 */
export function countPendingNotificationItems(
  managedUids: Set<string>,
  bags: PendingNotificationCountBags
): number {
  let count = 0;
  const addOwned = (
    docs: PendingNotificationCountItem[],
    skip?: (d: PendingNotificationCountItem) => boolean
  ) => {
    for (const d of docs) {
      if (!managedUids.has(d.uid)) continue;
      if (skip?.(d)) continue;
      count += 1;
    }
  };

  addOwned(bags.ship);
  addOwned(bags.ret);
  addOwned(bags.del);
  addOwned(bags.labelRefund);
  addOwned(bags.wallet);
  addOwned(bags.apiFee);
  addOwned(bags.inv, (d) => !isPendingInventoryNotificationStatus(d.status));
  // Any dispose line with batchId is represented by the dispose batch row.
  addOwned(bags.dispose, (d) => Boolean(String(d.batchId || "").trim()));
  addOwned(bags.quarantine);

  for (const d of bags.disposeBatches) {
    if (!managedUids.has(d.uid)) continue;
    if (!isActionableBatchStatus(d.status)) continue;
    count += 1;
  }

  return count;
}
