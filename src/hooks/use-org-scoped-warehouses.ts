"use client";

import { useMemo } from "react";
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
