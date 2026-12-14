"use client";

import { usePathname } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { useOrganization } from "@/hooks/use-organization";
import {
  hasFeature,
  hasRole,
  isPartnerOrganizationOperator,
  isPlatformStaff,
} from "@/lib/permissions";
import { getRequiredFeatureForAdminPath } from "@/lib/admin-routes";
import { RestrictedFeatureOverlay } from "@/components/dashboard/client-feature-gate";
import {
  FEATURE_RESTRICTED_DESCRIPTION,
  FEATURE_RESTRICTED_TITLE,
  isFeatureInPartnerOrgPack,
} from "@/lib/feature-restriction";

/**
 * Partner / sub-admin page gate: show Restricted + contact admin when the
 * Super Admin pack (or role features) does not include the page.
 */
export function AdminFeatureGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { userProfile } = useAuth();
  const { organization, isMaster } = useOrganization();

  // Platform PrepCorex staff only — never treat partner org_owner as platform admin.
  if (userProfile && isPlatformStaff(userProfile) && !isPartnerOrganizationOperator(userProfile)) {
    return <>{children}</>;
  }

  const required = getRequiredFeatureForAdminPath(pathname);
  if (!required) {
    return <>{children}</>;
  }

  const isPartner = Boolean(userProfile && isPartnerOrganizationOperator(userProfile));

  // Partners: Super Admin feature pack is the live source of truth.
  if (isPartner && organization && !isMaster && !organization.isMaster) {
    const packAllows = (feature: import("@/types").UserFeature) =>
      isFeatureInPartnerOrgPack(organization.allowedFeatures, feature);
    const allowed = required.anyOf?.length
      ? required.anyOf.some((f) => packAllows(f))
      : packAllows(required.feature);
    if (!allowed) {
      return (
        <RestrictedFeatureOverlay
          title={FEATURE_RESTRICTED_TITLE}
          description={FEATURE_RESTRICTED_DESCRIPTION}
        />
      );
    }
    return <>{children}</>;
  }

  const allowed = required.anyOf?.length
    ? required.anyOf.some((f) => hasFeature(userProfile, f))
    : hasFeature(userProfile, required.feature);

  if (allowed) {
    return <>{children}</>;
  }

  if (
    !userProfile ||
    (!isPartnerOrganizationOperator(userProfile) && !hasRole(userProfile, "sub_admin"))
  ) {
    return <>{children}</>;
  }

  return (
    <RestrictedFeatureOverlay
      title={FEATURE_RESTRICTED_TITLE}
      description={FEATURE_RESTRICTED_DESCRIPTION}
    />
  );
}
