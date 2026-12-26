"use client";

import { useCallback, useEffect, useState } from "react";
import {
  collection,
  collectionGroup,
  getDocs,
  onSnapshot,
  query,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import type { ProductReturn } from "@/types";
import { useAuth } from "@/hooks/use-auth";
import { useManagedUsers } from "@/hooks/use-managed-users";
import { isPartnerOrganizationOperator } from "@/lib/permissions";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { fetchOrgCollectionViaApi } from "@/lib/partner-client-data";

export type AdminProductReturn = ProductReturn & {
  /** Firestore path: users/{ownerUserId}/productReturns/{id} */
  ownerUserId: string;
};

export function getReturnOwnerId(
  item: { ownerUserId?: string; userId?: string } | null | undefined
): string {
  if (!item) return "";
  return item.ownerUserId || item.userId || "";
}

/**
 * All product returns visible to this admin.
 * Partner operators are org-scoped (like sub-admins) and load through the Admin SDK
 * (`/api/admin/client-collection`), the same way Notifications does — a browser
 * per-user read used to be denied and swallowed, leaving the page at "Total 0".
 * Platform staff see all via collectionGroup (per-user fallback on rule deny).
 *
 * `refetch()` re-reads the partner list once (no polling); platform listeners are live.
 */
export function useAllProductReturns() {
  const { userProfile } = useAuth();
  const { managedUsers, isPartnerOperator, loading: usersLoading } = useManagedUsers();
  const partnerOrgId = String(userProfile?.organizationId || "").trim();
  const partnerScoped =
    Boolean(userProfile && isPartnerOrganizationOperator(userProfile)) &&
    partnerOrgId.length > 0 &&
    partnerOrgId !== MASTER_ORGANIZATION_ID &&
    isPartnerOperator;

  const [data, setData] = useState<AdminProductReturn[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const refetch = useCallback(() => setReloadTick((n) => n + 1), []);

  const patchReturn = useCallback(
    (ownerUserId: string, returnId: string, patch: Partial<ProductReturn>) => {
      setData((prev) =>
        prev.map((row) =>
          row.id === returnId && row.ownerUserId === ownerUserId ? { ...row, ...patch } : row
        )
      );
    },
    []
  );

  // White-label partners: org-scoped Admin SDK read (one request, no per-user fan-out).
  useEffect(() => {
    if (!partnerScoped) return;

    let cancelled = false;
    void (async () => {
      try {
        const { rows } = await fetchOrgCollectionViaApi<
          ProductReturn & { ownerUserId?: string }
        >({ collection: "productReturns" });
        if (cancelled) return;
        setData(
          rows.map((row) => ({
            ...row,
            ownerUserId: row.ownerUserId || row.userId || "",
          })) as AdminProductReturn[]
        );
        setError(null);
      } catch (err) {
        if (cancelled) return;
        console.warn("[useAllProductReturns] partner load failed", err);
        setError(err instanceof Error ? err : new Error("Failed to load product returns."));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [partnerScoped, reloadTick]);

  // Platform staff: prefer collectionGroup; fall back per managed user on rule deny.
  useEffect(() => {
    if (partnerScoped || usersLoading) return;

    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    const loadPerUser = async (userIds: string[]) => {
      const chunks = await Promise.all(
        userIds.map(async (uid) => {
          try {
            const snap = await getDocs(collection(db, `users/${uid}/productReturns`));
            return snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as ProductReturn),
              ownerUserId: uid,
            }));
          } catch {
            return [] as AdminProductReturn[];
          }
        })
      );
      if (!cancelled) {
        setData(chunks.flat());
        setLoading(false);
        setError(null);
      }
    };

    try {
      const q = query(collectionGroup(db, "productReturns"));
      unsubscribe = onSnapshot(
        q,
        (snap) => {
          if (cancelled) return;
          setData(
            snap.docs.map((docSnap) => {
              const pathParts = docSnap.ref.path.split("/");
              return {
                id: docSnap.id,
                ...(docSnap.data() as ProductReturn),
                ownerUserId: pathParts[1] || "",
              };
            })
          );
          setLoading(false);
          setError(null);
        },
        (err: { code?: string; message?: string }) => {
          console.warn("[useAllProductReturns]", err?.code || err?.message || err);
          const userIds = managedUsers
            .map((u) => String(u.uid || "").trim())
            .filter(Boolean);
          void loadPerUser(userIds);
        }
      );
    } catch (err) {
      console.warn("[useAllProductReturns] setup failed", err);
      const userIds = managedUsers
        .map((u) => String(u.uid || "").trim())
        .filter(Boolean);
      void loadPerUser(userIds);
    }

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [usersLoading, partnerScoped, managedUsers, reloadTick]);

  return { data, loading, error, refetch, patchReturn };
}
