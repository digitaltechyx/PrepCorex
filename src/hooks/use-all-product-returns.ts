"use client";

import { useEffect, useState } from "react";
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
 * Partner operators are org-scoped (like sub-admins); platform staff see all.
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

  useEffect(() => {
    if (usersLoading) return;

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

    if (partnerScoped) {
      const userIds = managedUsers
        .map((u) => String(u.uid || "").trim())
        .filter(Boolean);
      void loadPerUser(userIds);
      return () => {
        cancelled = true;
      };
    }

    // Platform staff: prefer collectionGroup; fall back per managed user on rule deny.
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
  }, [usersLoading, partnerScoped, partnerOrgId, managedUsers]);

  return { data, loading, error };
}
