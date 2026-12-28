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
  FEATURE_RESTRICTED_TITLE,
  featureRestrictedDescription,
  isFeatureInPartnerOrgPack,
  isPartnerFullOperationsPath,
  partnerFullOperationsAllowed,
} from "@/lib/feature-restriction";

/**
 * Partner / sub-admin page gate: crystal overlay when Super Admin pack
 * (or role features) does not include the page — UI stays visible underneath.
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

  const restricted = (
    <RestrictedFeatureOverlay
      title={FEATURE_RESTRICTED_TITLE}
      description={featureRestrictedDescription(userProfile?.organizationId)}
    >
      {children}
    </RestrictedFeatureOverlay>
  );

  // Partners: Super Admin feature pack is the live source of truth.
  if (isPartner && !isMaster) {
    if (
      isPartnerFullOperationsPath(pathname) &&
      !partnerFullOperationsAllowed(organization?.warehouseOpsEnabled)
    ) {
      return restricted;
    }
  }
  if (isPartner && organization && !isMaster && !organization.isMaster) {
    const packAllows = (feature: import("@/types").UserFeature) =>
      isFeatureInPartnerOrgPack(organization.allowedFeatures, feature);
    const path = (pathname || "").replace(/\/$/, "");
    const partnerOnlyFeature =
      path === "/admin/dashboard/inbound-tracker"
        ? "manage_inbound_tracker"
        : path === "/admin/dashboard/outbound-tracker"
          ? "manage_outbound_tracker"
          : path === "/admin/dashboard/affiliate-management"
            ? "manage_affiliate"
            : null;
    const allowed = partnerOnlyFeature
      ? packAllows(partnerOnlyFeature)
      : required.anyOf?.length
        ? required.anyOf.some((f) => packAllows(f))
        : packAllows(required.feature);
    if (!allowed) return restricted;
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

  return restricted;
}
