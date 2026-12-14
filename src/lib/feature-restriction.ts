import type { UserFeature, UserProfile } from "@/types";
import { isFeatureAllowedByUserPack } from "@/lib/organization-feature-pack";
import { INTEGRATION_PLATFORMS } from "@/lib/integration-permissions";

/** Shown when a client opens a feature the admin has not granted. */
export const FEATURE_RESTRICTED_TITLE = "Restricted";
export const FEATURE_RESTRICTED_DESCRIPTION =
  "Please contact admin to unlock this feature for your account.";

/**
 * Whether a client nav item should appear.
 * Partner pack ceiling still hides modules that were never sold;
 * ungranted-but-pack-allowed modules stay visible (locked on use).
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
