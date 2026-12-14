"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  collection,
  collectionGroup,
  onSnapshot,
  query,
  where,
  type QueryDocumentSnapshot,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  LABEL_API_FEE_PAYMENT_COLLECTION,
  LABEL_WALLET_TOPUP_COLLECTION,
} from "@/lib/label-billing";
import { getUserRoles } from "@/lib/permissions";
import type { UserProfile } from "@/types";
import { countPendingNotificationItems } from "@/lib/pending-notification-count";

/** Explicit unfulfilled only — missing/null must not inflate sidebar badges. */
function isUnfulfilledShopifyOrder(status: unknown): boolean {
  const s = status == null ? "" : String(status).trim().toLowerCase();
  return s === "unfulfilled";
}

/** Matches admin eBay orders "Quick Fulfill" eligibility. */
function isActionableEbayOrder(data: Record<string, unknown>): boolean {
  if (String(data.orderFulfillmentStatus || "") === "FULFILLED") return false;
  const items = Array.isArray(data.lineItems) ? data.lineItems : [];
  return items.some((li) => {
    const fs = String((li as Record<string, unknown>).lineItemFulfillmentStatus || "");
    return fs === "NOT_STARTED" || fs === "IN_PROGRESS";
  });
}

function ownerUid(doc: QueryDocumentSnapshot): string | null {
  return doc.ref.parent.parent?.id ?? null;
}

function countScopedMarketplaceOrders(
  docs: QueryDocumentSnapshot[],
  managedUids: Set<string>,
  connectedUids: Set<string>,
  isCountable: (data: Record<string, unknown>) => boolean
): number {
  let count = 0;
  for (const docSnap of docs) {
    const uid = ownerUid(docSnap);
    if (!uid || !managedUids.has(uid) || !connectedUids.has(uid)) continue;
    if (isCountable(docSnap.data())) count++;
  }
  return count;
}

/** Same rules as Notifications Pending tab + dashboard Pending Requests card. */
function countPendingNotificationDocs(
  managedUids: Set<string>,
  bags: {
    ship: QueryDocumentSnapshot[];
    inv: QueryDocumentSnapshot[];
    ret: QueryDocumentSnapshot[];
    dispose: QueryDocumentSnapshot[];
    del: QueryDocumentSnapshot[];
    quarantine: QueryDocumentSnapshot[];
    labelRefund: QueryDocumentSnapshot[];
    inboundBatches: QueryDocumentSnapshot[];
    disposeBatches: QueryDocumentSnapshot[];
    wallet: QueryDocumentSnapshot[];
    apiFee: QueryDocumentSnapshot[];
  }
): number {
  const mapOwned = (docs: QueryDocumentSnapshot[]) =>
    docs
      .map((d) => {
        const uid = ownerUid(d);
        if (!uid) return null;
        const data = d.data();
        return {
          id: d.id,
          uid,
          status: data.status,
          batchId: String(data.batchId || ""),
          totalLines: Number(data.totalLines || 0),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x != null);

  const mapQuarantine = (docs: QueryDocumentSnapshot[]) =>
    docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        uid: String(data.userId || ""),
        status: data.status,
      };
    });

  return countPendingNotificationItems(managedUids, {
    ship: mapOwned(bags.ship),
    inv: mapOwned(bags.inv),
    ret: mapOwned(bags.ret),
    dispose: mapOwned(bags.dispose),
    del: mapOwned(bags.del),
    quarantine: mapQuarantine(bags.quarantine),
    labelRefund: mapOwned(bags.labelRefund),
    inboundBatches: mapOwned(bags.inboundBatches),
    disposeBatches: mapOwned(bags.disposeBatches),
    wallet: mapOwned(bags.wallet),
    apiFee: mapOwned(bags.apiFee),
  });
}

export function useAdminSidebarBadges(
  managedUsers: UserProfile[],
  enabled = true,
  options?: { organizationId?: string | null }
) {
  const partnerOrgId = String(options?.organizationId || "").trim() || null;
  const [shipmentPendingCount, setShipmentPendingCount] = useState(0);
  const [inventoryPendingCount, setInventoryPendingCount] = useState(0);
  const [productReturnsPendingCount, setProductReturnsPendingCount] = useState(0);
  const [disposePendingCount, setDisposePendingCount] = useState(0);
  const [deletePendingCount, setDeletePendingCount] = useState(0);
  const [quarantinePendingCount, setQuarantinePendingCount] = useState(0);
  const [labelRefundPendingCount, setLabelRefundPendingCount] = useState(0);
  /** Aligned with Notifications Pending tab + dashboard Pending Requests card. */
  const [pendingRequestsCount, setPendingRequestsCount] = useState(0);
  const [pendingDocumentRequestsCount, setPendingDocumentRequestsCount] = useState(0);
  const [pendingInvoicesCount, setPendingInvoicesCount] = useState(0);
  const [pendingLabelsCount, setPendingLabelsCount] = useState(0);
  const [unfulfilledShopifyOrdersCount, setUnfulfilledShopifyOrdersCount] = useState(0);
  const [unfulfilledEbayOrdersCount, setUnfulfilledEbayOrdersCount] = useState(0);
  /** Partner API overrides when client `users` list is empty / denied. */
  const [partnerPendingUsersCount, setPartnerPendingUsersCount] = useState<number | null>(null);
  const [partnerPendingAgentsCount, setPartnerPendingAgentsCount] = useState<number | null>(null);

  const managedUidSet = useMemo(
    () => new Set(managedUsers.map((user) => user.uid).filter((uid): uid is string => Boolean(uid))),
    [managedUsers]
  );
  const managedUidSetRef = useRef(managedUidSet);
  managedUidSetRef.current = managedUidSet;

  const marketplaceStateRef = useRef({
    shopifyDocs: [] as QueryDocumentSnapshot[],
    ebayDocs: [] as QueryDocumentSnapshot[],
    shopifyConnectedUids: new Set<string>(),
    ebayConnectedUids: new Set<string>(),
  });
  const recomputeMarketplaceCountsRef = useRef<() => void>(() => {});
  const pendingDocsRef = useRef({
    ship: [] as QueryDocumentSnapshot[],
    inv: [] as QueryDocumentSnapshot[],
    ret: [] as QueryDocumentSnapshot[],
    dispose: [] as QueryDocumentSnapshot[],
    del: [] as QueryDocumentSnapshot[],
    quarantine: [] as QueryDocumentSnapshot[],
    labelRefund: [] as QueryDocumentSnapshot[],
    inboundBatches: [] as QueryDocumentSnapshot[],
    disposeBatches: [] as QueryDocumentSnapshot[],
    wallet: [] as QueryDocumentSnapshot[],
    apiFee: [] as QueryDocumentSnapshot[],
  });
  const recomputePendingRequestsCountRef = useRef<() => void>(() => {});

  /** Tear down expensive collectionGroup listeners while the admin tab is in the background. */
  const [tabVisible, setTabVisible] = useState(() =>
    typeof document === "undefined" ? true : document.visibilityState !== "hidden"
  );
  useEffect(() => {
    const onVis = () => setTabVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const pendingUsersCount = useMemo(() => {
    if (partnerOrgId && partnerPendingUsersCount != null) return partnerPendingUsersCount;
    return managedUsers.filter((user) => user.status === "pending").length;
  }, [managedUsers, partnerOrgId, partnerPendingUsersCount]);

  const pendingCommissionAgentsCount = useMemo(() => {
    if (partnerOrgId && partnerPendingAgentsCount != null) return partnerPendingAgentsCount;
    return managedUsers.filter(
      (user) => getUserRoles(user).includes("commission_agent") && user.status === "pending"
    ).length;
  }, [managedUsers, partnerOrgId, partnerPendingAgentsCount]);

  const inventoryActionCount = useMemo(
    () => shipmentPendingCount + inventoryPendingCount,
    [shipmentPendingCount, inventoryPendingCount]
  );

  const totalAdminAttentionCount = useMemo(
    () =>
      pendingRequestsCount +
      pendingInvoicesCount +
      pendingLabelsCount +
      pendingUsersCount +
      pendingCommissionAgentsCount,
    [
      pendingRequestsCount,
      pendingInvoicesCount,
      pendingLabelsCount,
      pendingUsersCount,
      pendingCommissionAgentsCount,
    ]
  );

  // White-label partners: client collectionGroup listeners fail or return empty when
  // request docs lack organizationId. Use Admin SDK badge API instead (tab-visible poll).
  useEffect(() => {
    if (!enabled || !partnerOrgId || !tabVisible) return;

    let cancelled = false;
    const PARTNER_BADGE_POLL_MS = 90_000;

    const loadPartnerBadges = async () => {
      try {
        const { auth } = await import("@/lib/firebase");
        const user = auth.currentUser;
        if (!user) return;
        const token = await user.getIdToken();
        const res = await fetch(`/api/admin/sidebar-badges?t=${Date.now()}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          pendingRequestsCount?: number;
          pendingInvoicesCount?: number;
          pendingDocumentRequestsCount?: number;
          pendingUsersCount?: number;
          pendingCommissionAgentsCount?: number;
          unfulfilledShopifyOrdersCount?: number;
          unfulfilledEbayOrdersCount?: number;
          pendingLabelsCount?: number;
        };
        if (cancelled) return;
        setPendingRequestsCount(Number(data.pendingRequestsCount) || 0);
        setPendingInvoicesCount(Number(data.pendingInvoicesCount) || 0);
        setPendingDocumentRequestsCount(Number(data.pendingDocumentRequestsCount) || 0);
        setPartnerPendingUsersCount(Number(data.pendingUsersCount) || 0);
        setPartnerPendingAgentsCount(Number(data.pendingCommissionAgentsCount) || 0);
        setUnfulfilledShopifyOrdersCount(Number(data.unfulfilledShopifyOrdersCount) || 0);
        setUnfulfilledEbayOrdersCount(Number(data.unfulfilledEbayOrdersCount) || 0);
        setPendingLabelsCount(Number(data.pendingLabelsCount) || 0);
        // Keep shipment/inventory breakdowns aligned for any UI that still reads them.
        setShipmentPendingCount(0);
        setInventoryPendingCount(0);
        setProductReturnsPendingCount(0);
        setDisposePendingCount(0);
        setDeletePendingCount(0);
        setQuarantinePendingCount(0);
        setLabelRefundPendingCount(0);
      } catch (e) {
        console.warn("[AdminSidebarBadges] partner API poll failed", e);
      }
    };

    void loadPartnerBadges();
    const timer = window.setInterval(() => {
      void loadPartnerBadges();
    }, PARTNER_BADGE_POLL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [enabled, tabVisible, partnerOrgId]);

  useEffect(() => {
    // Platform staff keep realtime collectionGroup listeners.
    if (!enabled || !tabVisible || partnerOrgId) return;

    let cancelled = false;

    const recomputePendingRequestsCount = () => {
      if (cancelled) return;
      // Avoid wiping the badge to 0 before managed users finish loading.
      if (managedUidSetRef.current.size === 0) return;
      setPendingRequestsCount(
        countPendingNotificationDocs(managedUidSetRef.current, pendingDocsRef.current)
      );
    };
    recomputePendingRequestsCountRef.current = recomputePendingRequestsCount;

    const orgEq = [] as const;

    const shipmentQ = query(
      collectionGroup(db, "shipmentRequests"),
      ...orgEq,
      where("status", "in", ["pending", "Pending"])
    );
    const inventoryQ = query(
      collectionGroup(db, "inventoryRequests"),
      ...orgEq,
      where("status", "in", ["pending", "Pending"])
    );
    const returnsQ = query(
      collectionGroup(db, "productReturns"),
      ...orgEq,
      where("status", "in", ["pending", "Pending"])
    );
    const deleteQ = query(
      collectionGroup(db, "deleteRequests"),
      ...orgEq,
      where("status", "in", ["pending", "Pending"])
    );
    const quarantineQ = partnerOrgId
      ? query(
          collection(db, "quarantineRequests"),
          where("organizationId", "==", partnerOrgId),
          where("status", "in", ["pending", "Pending"])
        )
      : query(
          collection(db, "quarantineRequests"),
          where("status", "in", ["pending", "Pending"])
        );
    const labelRefundQ = query(
      collectionGroup(db, "labelRefundRequests"),
      ...orgEq,
      where("status", "in", ["pending", "Pending"])
    );
    const actionableBatchStatuses = ["pending", "Pending", "partial", "Partial"];
    const inboundBatchesQ = query(
      collectionGroup(db, "inboundBatches"),
      ...orgEq,
      where("status", "in", actionableBatchStatuses)
    );
    const disposeBatchesQ = query(
      collectionGroup(db, "disposeBatches"),
      ...orgEq,
      where("status", "in", actionableBatchStatuses)
    );
    const walletTopupQ = query(
      collectionGroup(db, LABEL_WALLET_TOPUP_COLLECTION),
      ...orgEq,
      where("status", "in", ["pending", "Pending"])
    );
    const apiFeeQ = query(
      collectionGroup(db, LABEL_API_FEE_PAYMENT_COLLECTION),
      ...orgEq,
      where("status", "in", ["pending", "Pending"])
    );
    const documentsQ = query(
      collectionGroup(db, "documentRequests"),
      ...orgEq,
      where("status", "in", ["pending", "Pending"])
    );
    const disposeQ = query(
      collectionGroup(db, "disposeRequests"),
      ...orgEq,
      where("status", "in", ["pending", "Pending"])
    );
    const invoicesQ = query(
      collectionGroup(db, "invoices"),
      ...orgEq,
      where("status", "in", ["pending", "Pending"])
    );
    // uploadedPDFs is platform-global; partners skip this listener (managed UID filter alone is unsafe).
    const labelsQ = partnerOrgId
      ? null
      : collection(db, "uploadedPDFs");
    const shopifyQ = partnerOrgId
      ? query(collectionGroup(db, "shopifyOrders"), where("organizationId", "==", partnerOrgId))
      : query(collectionGroup(db, "shopifyOrders"));
    const ebayQ = partnerOrgId
      ? query(collectionGroup(db, "ebayOrders"), where("organizationId", "==", partnerOrgId))
      : query(collectionGroup(db, "ebayOrders"));
    const shopifyConnectionsQ = partnerOrgId
      ? query(
          collectionGroup(db, "shopifyConnections"),
          where("organizationId", "==", partnerOrgId)
        )
      : query(collectionGroup(db, "shopifyConnections"));
    const ebayConnectionsQ = partnerOrgId
      ? query(
          collectionGroup(db, "ebayConnections"),
          where("organizationId", "==", partnerOrgId)
        )
      : query(collectionGroup(db, "ebayConnections"));

    const recomputeMarketplaceCounts = () => {
      if (cancelled) return;
      const state = marketplaceStateRef.current;
      const managed = managedUidSetRef.current;
      setUnfulfilledShopifyOrdersCount(
        countScopedMarketplaceOrders(
          state.shopifyDocs,
          managed,
          state.shopifyConnectedUids,
          (data) =>
            isUnfulfilledShopifyOrder(
              data.fulfillmentStatus ?? data.fulfillment_status
            )
        )
      );
      setUnfulfilledEbayOrdersCount(
        countScopedMarketplaceOrders(
          state.ebayDocs,
          managed,
          state.ebayConnectedUids,
          isActionableEbayOrder
        )
      );
    };
    recomputeMarketplaceCountsRef.current = recomputeMarketplaceCounts;

    const onListenerError = (label: string) => (err: unknown) => {
      if (cancelled) return;
      const e = err as { code?: string; message?: string };
      console.warn(`[AdminSidebarBadges] ${label} badge listener:`, e?.code || e?.message || err);
    };

    const unsub1 = onSnapshot(
      shipmentQ,
      (snap) => {
        if (cancelled) return;
        pendingDocsRef.current.ship = snap.docs;
        setShipmentPendingCount(snap.size);
        recomputePendingRequestsCount();
      },
      onListenerError("shipmentRequests")
    );
    const unsub2 = onSnapshot(
      inventoryQ,
      (snap) => {
        if (cancelled) return;
        pendingDocsRef.current.inv = snap.docs;
        setInventoryPendingCount(snap.size);
        recomputePendingRequestsCount();
      },
      onListenerError("inventoryRequests")
    );
    const unsub3 = onSnapshot(
      returnsQ,
      (snap) => {
        if (cancelled) return;
        pendingDocsRef.current.ret = snap.docs;
        setProductReturnsPendingCount(snap.size);
        recomputePendingRequestsCount();
      },
      onListenerError("productReturns")
    );
    const unsub5 = onSnapshot(
      disposeQ,
      (snap) => {
        if (cancelled) return;
        pendingDocsRef.current.dispose = snap.docs;
        setDisposePendingCount(snap.size);
        recomputePendingRequestsCount();
      },
      onListenerError("disposeRequests")
    );
    const unsubDelete = onSnapshot(
      deleteQ,
      (snap) => {
        if (cancelled) return;
        pendingDocsRef.current.del = snap.docs;
        setDeletePendingCount(snap.size);
        recomputePendingRequestsCount();
      },
      onListenerError("deleteRequests")
    );
    const unsubQuarantine = onSnapshot(
      quarantineQ,
      (snap) => {
        if (cancelled) return;
        pendingDocsRef.current.quarantine = snap.docs;
        setQuarantinePendingCount(snap.size);
        recomputePendingRequestsCount();
      },
      onListenerError("quarantineRequests")
    );
    const unsubLabelRefund = onSnapshot(
      labelRefundQ,
      (snap) => {
        if (cancelled) return;
        pendingDocsRef.current.labelRefund = snap.docs;
        setLabelRefundPendingCount(snap.size);
        recomputePendingRequestsCount();
      },
      onListenerError("labelRefundRequests")
    );
    const unsubInboundBatches = onSnapshot(
      inboundBatchesQ,
      (snap) => {
        if (cancelled) return;
        pendingDocsRef.current.inboundBatches = snap.docs;
        recomputePendingRequestsCount();
      },
      onListenerError("inboundBatches")
    );
    const unsubDisposeBatches = onSnapshot(
      disposeBatchesQ,
      (snap) => {
        if (cancelled) return;
        pendingDocsRef.current.disposeBatches = snap.docs;
        recomputePendingRequestsCount();
      },
      onListenerError("disposeBatches")
    );
    const unsubWallet = onSnapshot(
      walletTopupQ,
      (snap) => {
        if (cancelled) return;
        pendingDocsRef.current.wallet = snap.docs;
        recomputePendingRequestsCount();
      },
      onListenerError(LABEL_WALLET_TOPUP_COLLECTION)
    );
    const unsubApiFee = onSnapshot(
      apiFeeQ,
      (snap) => {
        if (cancelled) return;
        pendingDocsRef.current.apiFee = snap.docs;
        recomputePendingRequestsCount();
      },
      onListenerError(LABEL_API_FEE_PAYMENT_COLLECTION)
    );
    const unsub4 = onSnapshot(
      documentsQ,
      (snap) => {
        if (!cancelled) setPendingDocumentRequestsCount(snap.size);
      },
      onListenerError("documentRequests")
    );
    const unsub6 = onSnapshot(
      invoicesQ,
      (snap) => {
        if (!cancelled) setPendingInvoicesCount(snap.size);
      },
      onListenerError("invoices")
    );
    const unsub7 = labelsQ
      ? onSnapshot(
          labelsQ,
          (snap) => {
            if (cancelled) return;
            const pending = snap.docs.filter((docSnap) => {
              const status = docSnap.data().status;
              return !status || status === "pending";
            }).length;
            setPendingLabelsCount(pending);
          },
          onListenerError("uploadedPDFs")
        )
      : () => {
          setPendingLabelsCount(0);
        };
    const unsubShopifyConnections = onSnapshot(
      shopifyConnectionsQ,
      (snap) => {
        if (cancelled) return;
        const connected = new Set<string>();
        for (const doc of snap.docs) {
          const uid = ownerUid(doc);
          if (uid) connected.add(uid);
        }
        marketplaceStateRef.current.shopifyConnectedUids = connected;
        recomputeMarketplaceCounts();
      },
      onListenerError("shopifyConnections")
    );
    const unsubEbayConnections = onSnapshot(
      ebayConnectionsQ,
      (snap) => {
        if (cancelled) return;
        const connected = new Set<string>();
        for (const doc of snap.docs) {
          const uid = ownerUid(doc);
          if (uid) connected.add(uid);
        }
        marketplaceStateRef.current.ebayConnectedUids = connected;
        recomputeMarketplaceCounts();
      },
      onListenerError("ebayConnections")
    );
    const unsub8 = onSnapshot(
      shopifyQ,
      (snap) => {
        if (cancelled) return;
        marketplaceStateRef.current.shopifyDocs = snap.docs;
        recomputeMarketplaceCounts();
      },
      onListenerError("shopifyOrders")
    );
    const unsub9 = onSnapshot(
      ebayQ,
      (snap) => {
        if (cancelled) return;
        marketplaceStateRef.current.ebayDocs = snap.docs;
        recomputeMarketplaceCounts();
      },
      onListenerError("ebayOrders")
    );

    return () => {
      cancelled = true;
      unsub1();
      unsub2();
      unsub3();
      unsub4();
      unsub5();
      unsubDelete();
      unsubQuarantine();
      unsubLabelRefund();
      unsubInboundBatches();
      unsubDisposeBatches();
      unsubWallet();
      unsubApiFee();
      unsub6();
      unsub7();
      unsubShopifyConnections();
      unsubEbayConnections();
      unsub8();
      unsub9();
    };
  }, [enabled, tabVisible, partnerOrgId]);

  useEffect(() => {
    recomputeMarketplaceCountsRef.current();
    recomputePendingRequestsCountRef.current();
  }, [managedUidSet]);

  return {
    shipmentPendingCount,
    inventoryPendingCount,
    productReturnsPendingCount,
    disposePendingCount,
    pendingDocumentRequestsCount,
    pendingInvoicesCount,
    pendingLabelsCount,
    pendingUsersCount,
    pendingCommissionAgentsCount,
    pendingRequestsCount,
    inventoryActionCount,
    unfulfilledShopifyOrdersCount,
    unfulfilledEbayOrdersCount,
    totalAdminAttentionCount,
  };
}
