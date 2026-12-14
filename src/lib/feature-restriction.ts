import type { UserFeature, UserProfile } from "@/types";
import {
  expandImpliedPackFeatures,
  isFeatureAllowedByUserPack,
} from "@/lib/organization-feature-pack";
import { INTEGRATION_PLATFORMS } from "@/lib/integration-permissions";

/** Shown when a client opens a feature the admin has not granted. */
export const FEATURE_RESTRICTED_TITLE = "Restricted";
export const FEATURE_RESTRICTED_DESCRIPTION =
  "Please contact admin to unlock this feature for your account.";

/**
 * Live Super Admin pack for a white-label org (from /api/organization/current).
 * Prefer this over the partner user's cached organizationAllowedFeatures so
 * unchecked pack items lock immediately after Save (without stale member sync).
 */
export function isFeatureInPartnerOrgPack(
  orgAllowedFeatures: UserFeature[] | null | undefined,
  feature: UserFeature
): boolean {
  if (!Array.isArray(orgAllowedFeatures)) return true;
  const allowed = new Set(expandImpliedPackFeatures(orgAllowedFeatures));
  return allowed.has(feature);
}

/**
 * Whether a client nav item should appear.
 * Pack ceiling: modules Super Admin sold stay visible (locked until partner grants).
 * Modules never in the pack stay hidden.
 */
export function isClientNavFeatureVisible(
  user: Pick<
    UserProfile,
    "organizationId" | "organizationAllowedFeatures" | "organizationWarehouseOpsEnabled"
  > | null | undefined,
  feature: UserFeature
): boolean {
  return isFeatureAllowedByUserPack(user, feature);
}

/** Integrations hub: visible if the pack sold Integrations or any platform. */
export function isIntegrationsNavVisible(
  user: Pick<
    UserProfile,
    "organizationId" | "organizationAllowedFeatures" | "organizationWarehouseOpsEnabled"
  > | null | undefined
): boolean {
  if (isFeatureAllowedByUserPack(user, "integrations")) return true;
  return INTEGRATION_PLATFORMS.some(
    (p) =>
      isFeatureAllowedByUserPack(user, p.integrationFeature) ||
      isFeatureAllowedByUserPack(user, p.ordersFeature)
  );
}
