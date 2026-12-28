import type { UserFeature, UserProfile } from "@/types";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";
import {
  expandImpliedPackFeatures,
  isFeatureAllowedByUserPack,
} from "@/lib/organization-feature-pack";
import { INTEGRATION_PLATFORMS } from "@/lib/integration-permissions";

/** Shown when a client opens a feature the admin has not granted. */
export const FEATURE_RESTRICTED_TITLE = "Restricted";
export const FEATURE_RESTRICTED_DESCRIPTION =
  "Please contact admin to unlock this feature for your account.";

export function featureRestrictedDescription(organizationId?: string | null): string {
  return isWhiteLabelOrganizationId(organizationId)
    ? "Please contact the sales team to unlock this feature for your account."
    : FEATURE_RESTRICTED_DESCRIPTION;
}

export function integrationRestrictedDescription(organizationId?: string | null): string {
  return isWhiteLabelOrganizationId(organizationId)
    ? "This integration is outside your current plan limits. Contact the sales team."
    : FEATURE_RESTRICTED_DESCRIPTION;
}

export function whiteLabelTeamAccessDescription(organizationId?: string | null): string {
  return isWhiteLabelOrganizationId(organizationId)
    ? "Ask the sales team to enable Team access for this account."
    : "Ask PrepCorex admin to enable Team access for this account.";
}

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

/** Admin Operations pages that belong to the full Warehouse Ops / WMS pack. */
export const PARTNER_FULL_OPERATIONS_PATHS = [
  "/admin/dashboard/warehouses",
  "/admin/dashboard/internal-move",
  "/admin/dashboard/cycle-count-reports",
  "/admin/dashboard/warehouse-allocate",
] as const;

export function isPartnerFullOperationsPath(pathname: string | null | undefined): boolean {
  const path = String(pathname || "").replace(/\/$/, "");
  if (!path) return false;
  if (path === "/warehouse-ops" || path.startsWith("/warehouse-ops/")) return true;
  return PARTNER_FULL_OPERATIONS_PATHS.some(
    (opsPath) => path === opsPath || path.startsWith(`${opsPath}/`)
  );
}

/**
 * Warehouse Ops off in the partner pack means full Operations is not sold.
 * Inventory oversight stays available; floor/WMS Operations stay restricted.
 */
export function partnerFullOperationsAllowed(
  warehouseOpsEnabled: boolean | null | undefined
): boolean {
  return warehouseOpsEnabled === true;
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
