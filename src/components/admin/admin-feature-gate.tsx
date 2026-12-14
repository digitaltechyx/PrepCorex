"use client";

import { usePathname } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { hasFeature, hasRole, isPartnerOrganizationOperator } from "@/lib/permissions";
import { getRequiredFeatureForAdminPath } from "@/lib/admin-routes";
import { RestrictedFeatureOverlay } from "@/components/dashboard/client-feature-gate";
import {
  FEATURE_RESTRICTED_DESCRIPTION,
  FEATURE_RESTRICTED_TITLE,
} from "@/lib/feature-restriction";

/**
 * Partner / sub-admin page gate: show Restricted + contact admin when the
 * Super Admin pack (or role features) does not include the page.
 */
export function AdminFeatureGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { userProfile } = useAuth();

  if (userProfile && hasRole(userProfile, "admin")) {
    return <>{children}</>;
  }

  const required = getRequiredFeatureForAdminPath(pathname);
  if (!required) {
    return <>{children}</>;
  }

  const allowed = required.anyOf?.length
    ? required.anyOf.some((f) => hasFeature(userProfile, f))
    : hasFeature(userProfile, required.feature);

  if (allowed) {
    return <>{children}</>;
  }

  // Only overlay for partner operators and feature-gated staff — not blank shells.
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
