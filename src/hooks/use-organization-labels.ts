"use client";

import { useMemo } from "react";
import { useCollection } from "@/hooks/use-collection";
import { useAuth } from "@/hooks/use-auth";
import { isPlatformStaff } from "@/lib/permissions";
import { MASTER_ORGANIZATION_ID, ORGANIZATIONS_COLLECTION } from "@/lib/organization-constants";
import type { Organization, UserProfile } from "@/types";

/** Platform Super Admin only — partners do not need cross-org labels. */
export function useOrganizationLabels() {
  const { userProfile } = useAuth();
  const showOrgBadges = Boolean(userProfile && isPlatformStaff(userProfile));
  const { data: organizations } = useCollection<Organization>(
    showOrgBadges ? ORGANIZATIONS_COLLECTION : ""
  );

  const orgLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const org of organizations || []) {
      const id = String(org.id || "").trim();
      if (!id) continue;
      const label =
        String(org.branding?.appName || "").trim() ||
        String(org.name || "").trim() ||
        id;
      map.set(id, label);
    }
    return map;
  }, [organizations]);

  const labelForOrganizationId = (organizationId: string | null | undefined): string | null => {
    if (!showOrgBadges) return null;
    const orgId = String(organizationId || "").trim();
    if (!orgId || orgId === MASTER_ORGANIZATION_ID) return "PrepCorex";
    return orgLabelById.get(orgId) || orgId;
  };

  const labelForUser = (user: Pick<UserProfile, "organizationId"> | null | undefined): string | null => {
    if (!showOrgBadges) return null;
    return labelForOrganizationId(user?.organizationId);
  };

  const isPartnerOrg = (organizationId: string | null | undefined): boolean => {
    const orgId = String(organizationId || "").trim();
    return Boolean(orgId && orgId !== MASTER_ORGANIZATION_ID);
  };

  return {
    showOrgBadges,
    orgLabelById,
    labelForOrganizationId,
    labelForUser,
    isPartnerOrg,
  };
}
