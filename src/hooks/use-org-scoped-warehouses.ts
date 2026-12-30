"use client";

import { useEffect, useMemo, useState } from "react";
import { collection, query, where, type Query } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { useAuth } from "@/hooks/use-auth";
import { useCollection } from "@/hooks/use-collection";
import { useOrganization } from "@/hooks/use-organization";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";
import {
  filterRecordsForViewerOrg,
  viewerOrganizationId,
  type OrgScopedRecord,
} from "@/lib/org-warehouse-scope";

function useViewerOrgId(): { orgId: string; ready: boolean } {
  const { userProfile } = useAuth();
  const { organization, isMaster, loading } = useOrganization();
  const orgId = viewerOrganizationId(userProfile, organization?.id);
  return {
    orgId,
    ready: !loading || Boolean(userProfile) || isMaster,
  };
}

function useOrgScopedCollection<T extends { id: string }>(path: "locations" | "warehouses") {
  const { orgId, ready } = useViewerOrgId();
  const partnerScoped = isWhiteLabelOrganizationId(orgId);
  const firestoreQuery = useMemo<Query | undefined>(() => {
    if (!ready) return undefined;
    if (!partnerScoped) return undefined;
    return query(collection(db, path), where("organizationId", "==", orgId));
  }, [orgId, partnerScoped, path, ready]);

  const result = useCollection<T>(ready ? path : "", firestoreQuery);
  const data = useMemo(
    () =>
      partnerScoped
        ? result.data
        : filterRecordsForViewerOrg(result.data as Array<T & OrgScopedRecord>, orgId),
    [orgId, partnerScoped, result.data]
  );

  return {
    ...result,
    data,
    loading: !ready || result.loading,
    organizationId: orgId,
  };
}

export function useOrgScopedLocations<T extends { id: string } = OrgScopedRecord & { id: string }>() {
  return useOrgScopedCollection<T>("locations");
}

export function useOrgScopedWarehouses<T extends { id: string } = OrgScopedRecord & { id: string }>() {
  return useOrgScopedCollection<T>("warehouses");
}

/**
 * Buy Labels From address:
 * - PrepCorex clients use PrepCorex warehouses
 * - Partner Warehouse Ops on: partner warehouses only
 * - Partner Warehouse Ops off: PrepCorex warehouses, same as before ops scoping
 *
 * Loaded through the Admin API so partner browsers are not blocked by
 * locations collection rules.
 */
export function useBuyLabelFromLocations<T extends { id: string } = OrgScopedRecord & { id: string }>() {
  const { user } = useAuth();
  const [data, setData] = useState<T[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      if (!user?.uid) {
        setData([]);
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const token = await user.getIdToken();
        const response = await fetch("/api/buy-labels/from-locations", {
          headers: { Authorization: `Bearer ${token}` },
        });
        const result = await response.json().catch(() => ({}));
        if (cancelled) return;
        setData(Array.isArray(result.locations) ? (result.locations as T[]) : []);
      } catch {
        if (!cancelled) setData([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [user?.uid]);

  return {
    data,
    loading,
    error: null,
  };
}
