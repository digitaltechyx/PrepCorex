import { adminDb } from "@/lib/firebase-admin";
import {
  buildAdminDashboardFinanceMetrics,
  resolveClientUserIdsForDashboard,
  type AdminDashboardFinanceMetrics,
} from "@/lib/admin-dashboard-finance-server";
import {
  countPendingNotificationItems,
  INVENTORY_PENDING_STATUS_QUERY,
  isPendingInventoryNotificationStatus,
  isPendingRequestStatus,
  type PendingNotificationCountItem,
} from "@/lib/pending-notification-count";

export type AdminDashboardSummary = {
  pendingRequestsCount: number;
  pendingInvoicesCount: number;
  pendingInvoicesAmount: number;
  ordersShippedToday: number;
  receivedUnitsToday: number;
  financial: AdminDashboardFinanceMetrics;
};

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
}

function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
}

function toMs(v: unknown): number {
  if (!v) return 0;
  if (typeof v === "string") {
    const t = new Date(v).getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  if (typeof v === "object" && v !== null && "seconds" in v && typeof (v as { seconds: number }).seconds === "number") {
    return (v as { seconds: number }).seconds * 1000;
  }
  if (v instanceof Date) return v.getTime();
  return 0;
}

function uidFromDocPath(path: string): string {
  const parts = path.split("/");
  return parts[0] === "users" ? parts[1] || "" : "";
}

type QueryDoc = {
  id: string;
  ref: { path: string };
  data: () => Record<string, unknown>;
};

function mapPendingDocs(
  docs: Array<{ id: string; ref: { path: string }; data: () => Record<string, unknown> }>,
  allowedUserIds: Set<string>,
  opts?: { topLevelUserIdField?: boolean }
): QueryDoc[] {
  return docs
    .filter((d) => {
      if (!isPendingRequestStatus(d.data().status)) return false;
      if (opts?.topLevelUserIdField) {
        return allowedUserIds.has(String(d.data().userId || ""));
      }
      return allowedUserIds.has(uidFromDocPath(d.ref.path));
    })
    .map((d) => ({
      id: d.id,
      ref: { path: d.ref.path },
      data: () => d.data() as Record<string, unknown>,
    }));
}

/**
 * Resilient pending load — matches Notifications / sidebar badges.
 * Tries status in ["pending","Pending"], then full scan + filter, then per-user fallback.
 */
async function pendingDocs(
  collectionId: string,
  allowedUserIds: Set<string>,
  opts?: { topLevelUserIdField?: boolean }
): Promise<QueryDoc[]> {
  const db = adminDb();

  if (opts?.topLevelUserIdField) {
    try {
      const snap = await db.collection(collectionId).where("status", "in", ["pending", "Pending"]).get();
      return mapPendingDocs(snap.docs, allowedUserIds, opts);
    } catch (e) {
      console.warn(`[dashboard-summary] bounded pending query failed for ${collectionId}:`, e);
      return [];
    }
  }

  try {
    const snap = await db.collectionGroup(collectionId).where("status", "in", ["pending", "Pending"]).get();
    return mapPendingDocs(snap.docs, allowedUserIds);
  } catch (e) {
    // Fail closed rather than turning an index/rules problem into an unbounded scan.
    console.warn(`[dashboard-summary] bounded pending query failed for ${collectionId}:`, e);
    return [];
  }
}

/** Inbound lines on the Notifications Pending tab, including pending_approval and dock receive. */
async function pendingInventoryDocs(allowedUserIds: Set<string>): Promise<QueryDoc[]> {
  const db = adminDb();
  const byId = new Map<string, QueryDoc>();
  const addDocs = (
    docs: Array<{ id: string; ref: { path: string }; data: () => Record<string, unknown> }>
  ) => {
    for (const d of docs) {
      if (!allowedUserIds.has(uidFromDocPath(d.ref.path))) continue;
      byId.set(d.ref.path, {
        id: d.id,
        ref: { path: d.ref.path },
        data: () => d.data() as Record<string, unknown>,
      });
    }
  };

  try {
    const snap = await db
      .collectionGroup("inventoryRequests")
      .where("status", "in", [...INVENTORY_PENDING_STATUS_QUERY])
      .get();
    addDocs(
      snap.docs.filter((d: { data: () => Record<string, unknown> }) =>
        isPendingInventoryNotificationStatus(d.data().status)
      )
    );
  } catch (e) {
    console.warn("[dashboard-summary] inventory pending query failed:", e);
  }

  try {
    const openSnap = await db
      .collectionGroup("inventoryRequests")
      .where("fulfillmentStatus", "==", "open")
      .get();
    addDocs(openSnap.docs);
  } catch (e) {
    console.warn("[dashboard-summary] inventory open-receive query failed:", e);
  }

  return [...byId.values()];
}

function mapScopedDocs(
  docs: Array<{ id: string; ref: { path: string }; data: () => Record<string, unknown> }>,
  allowedUserIds: Set<string>,
  opts?: { topLevelUserIdField?: boolean }
): QueryDoc[] {
  return docs
    .filter((d) => {
      if (opts?.topLevelUserIdField) {
        return allowedUserIds.has(String(d.data().userId || ""));
      }
      return allowedUserIds.has(uidFromDocPath(d.ref.path));
    })
    .map((d) => ({
      id: d.id,
      ref: { path: d.ref.path },
      data: () => d.data() as Record<string, unknown>,
    }));
}

/**
 * Load actionable batch parents only. Pending-count callers never need historical
 * completed/cancelled batches, so a failed bounded query must not fall back to a scan.
 */
async function scopedDocs(
  collectionId: string,
  allowedUserIds: Set<string>,
  opts?: { topLevelUserIdField?: boolean }
): Promise<QueryDoc[]> {
  const db = adminDb();

  if (opts?.topLevelUserIdField) {
    try {
      const snap = await db
        .collection(collectionId)
        .where("status", "in", ["pending", "Pending", "partial", "Partial"])
        .get();
      return mapScopedDocs(snap.docs, allowedUserIds, opts);
    } catch (e) {
      console.warn(`[dashboard-summary] bounded actionable query failed for ${collectionId}:`, e);
      return [];
    }
  }

  try {
    const snap = await db
      .collectionGroup(collectionId)
      .where("status", "in", ["pending", "Pending", "partial", "Partial"])
      .get();
    return mapScopedDocs(snap.docs, allowedUserIds);
  } catch (e) {
    console.warn(`[dashboard-summary] bounded actionable query failed for ${collectionId}:`, e);
    return [];
  }
}

/**
 * Pending-only count for Notifications types (Pending tab).
 * Each inbound line is its own row. Dispose batches stay one row, including partial.
 */
export async function countPendingRequests(allowedUserIds: Set<string>): Promise<number> {
  const [
    shipDocs,
    invDocs,
    retDocs,
    disposeDocs,
    deleteDocs,
    labelDocs,
    disposeBatchDocs,
    quarantineDocs,
    walletTopupDocs,
    apiFeeDocs,
  ] = await Promise.all([
    pendingDocs("shipmentRequests", allowedUserIds),
    pendingInventoryDocs(allowedUserIds),
    pendingDocs("productReturns", allowedUserIds),
    pendingDocs("disposeRequests", allowedUserIds),
    pendingDocs("deleteRequests", allowedUserIds),
    pendingDocs("labelRefundRequests", allowedUserIds),
    scopedDocs("disposeBatches", allowedUserIds),
    pendingDocs("quarantineRequests", allowedUserIds, { topLevelUserIdField: true }),
    pendingDocs("labelWalletTopupRequests", allowedUserIds),
    pendingDocs("labelApiFeePaymentRequests", allowedUserIds),
  ]);

  const toItem = (
    d: QueryDoc,
    opts?: { topLevelUserIdField?: boolean }
  ): PendingNotificationCountItem => {
    const data = d.data();
    return {
      id: d.id,
      uid: opts?.topLevelUserIdField
        ? String(data.userId || "")
        : uidFromDocPath(d.ref.path),
      status: data.status,
      batchId: String(data.batchId || ""),
      totalLines: Number(data.totalLines || 0),
      fulfillmentStatus: data.fulfillmentStatus,
      inboundReceiveMode: data.inboundReceiveMode,
      inventoryType: data.inventoryType,
      inboundWorkflowVersion: data.inboundWorkflowVersion,
    };
  };

  return countPendingNotificationItems(allowedUserIds, {
    ship: shipDocs.map((d) => toItem(d)),
    inv: invDocs.map((d) => toItem(d)),
    ret: retDocs.map((d) => toItem(d)),
    dispose: disposeDocs.map((d) => toItem(d)),
    del: deleteDocs.map((d) => toItem(d)),
    quarantine: quarantineDocs.map((d) => toItem(d, { topLevelUserIdField: true })),
    labelRefund: labelDocs.map((d) => toItem(d)),
    inboundBatches: [],
    disposeBatches: disposeBatchDocs.map((d) => toItem(d)),
    wallet: walletTopupDocs.map((d) => toItem(d)),
    apiFee: apiFeeDocs.map((d) => toItem(d)),
  });
}

async function countTodayActivity(allowedUserIds: Set<string>): Promise<{
  ordersShippedToday: number;
  receivedUnitsToday: number;
}> {
  const todayStart = startOfDay(new Date());
  const todayEnd = endOfDay(new Date());
  const startMs = todayStart.getTime();
  const endMs = todayEnd.getTime();
  const db = adminDb();
  // Admin SDK Timestamp for range queries (indexes exist on shipped.date / inventory.receivingDate).
  const { Timestamp } = await import("firebase-admin/firestore");
  const startTs = Timestamp.fromDate(todayStart);
  const endTs = Timestamp.fromDate(todayEnd);

  let ordersShippedToday = 0;
  let receivedUnitsToday = 0;

  try {
    const shippedSnap = await db
      .collectionGroup("shipped")
      .where("date", ">=", startTs)
      .where("date", "<=", endTs)
      .get();
    for (const doc of shippedSnap.docs) {
      if (!allowedUserIds.has(uidFromDocPath(doc.ref.path))) continue;
      ordersShippedToday += 1;
    }
  } catch (e) {
    console.warn("[dashboard-summary] today shipped query failed:", e);
  }

  try {
    const invByReceiving = await db
      .collectionGroup("inventory")
      .where("receivingDate", ">=", startTs)
      .where("receivingDate", "<=", endTs)
      .get();
    for (const doc of invByReceiving.docs) {
      if (!allowedUserIds.has(uidFromDocPath(doc.ref.path))) continue;
      receivedUnitsToday += Number(doc.data().quantity) || 0;
    }
  } catch (e) {
    console.warn("[dashboard-summary] today inventory receivingDate query failed:", e);
  }

  // Also catch string-date inventory rows via dateAdded range when possible.
  try {
    const invByAdded = await db
      .collectionGroup("inventory")
      .where("dateAdded", ">=", startTs)
      .where("dateAdded", "<=", endTs)
      .get();
    const seen = new Set<string>();
    // Avoid double-count if both receivingDate and dateAdded match — only add when
    // receivingDate is missing/out of range.
    for (const doc of invByAdded.docs) {
      if (!allowedUserIds.has(uidFromDocPath(doc.ref.path))) continue;
      const data = doc.data();
      const recvMs = toMs(data.receivingDate);
      if (recvMs >= startMs && recvMs <= endMs) continue;
      if (seen.has(doc.ref.path)) continue;
      seen.add(doc.ref.path);
      receivedUnitsToday += Number(data.quantity) || 0;
    }
  } catch (e) {
    console.warn("[dashboard-summary] today inventory dateAdded query failed:", e);
  }

  return { ordersShippedToday, receivedUnitsToday };
}

const EMPTY_FINANCE: AdminDashboardFinanceMetrics = {
  billedInRange: 0,
  paidInRange: 0,
  dueInRange: 0,
  todayPaidRevenue: 0,
  todayPaidCount: 0,
  topClientsByRevenue: [],
  pendingInvoicesCount: 0,
  pendingInvoicesAmount: 0,
};

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise
      .then((v) => {
        clearTimeout(timer);
        resolve(v);
      })
      .catch((e) => {
        clearTimeout(timer);
        reject(e);
      });
  });
}

export async function buildAdminDashboardSummary(input: {
  callerUid: string;
  from?: Date;
  to?: Date;
  allTime?: boolean;
  topClientsDays?: number;
}): Promise<AdminDashboardSummary> {
  const { userIds, nameByUid } = await resolveClientUserIdsForDashboard(input.callerUid);
  const allowedUserIds = new Set(userIds);
  const allTime = input.allTime ?? !(input.from && input.to);

  // Pending Requests on the dashboard uses the live sidebar badge, not this summary.
  // Skipping the count here avoids repeating those collection reads on the 2-minute refresh.
  const [pendingRequestsCount, todayActivity, financial] = await Promise.all([
    Promise.resolve(0),
    countTodayActivity(allowedUserIds),
    withTimeout(
      buildAdminDashboardFinanceMetrics({
        callerUid: input.callerUid,
        from: allTime ? undefined : input.from,
        to: allTime ? undefined : input.to,
        allTime,
        topClientsDays: input.topClientsDays,
        allowedUserIds,
        nameByUid,
      }),
      25000,
      "finance metrics"
    ).catch((e) => {
      console.warn("[dashboard-summary] finance metrics failed:", e);
      return EMPTY_FINANCE;
    }),
  ]);

  return {
    pendingRequestsCount,
    pendingInvoicesCount: financial.pendingInvoicesCount,
    pendingInvoicesAmount: financial.pendingInvoicesAmount,
    ordersShippedToday: todayActivity.ordersShippedToday,
    receivedUnitsToday: todayActivity.receivedUnitsToday,
    financial,
  };
}
