import type { UserProfile } from "@/types";
import {
  canAccessAdminArea,
  hasRole,
  isAccountActivated,
  isPartnerOrganizationOperator,
} from "@/lib/permissions";
import { hasWarehouseOpsAccess } from "@/lib/warehouse-ops-permissions";

export const CLIENT_ACTIVATE_ACCOUNT_PATH = "/dashboard/activate-account";

export function clientNeedsActivationWizard(
  userProfile: UserProfile | null | undefined
): boolean {
  return !!userProfile && hasRole(userProfile, "user") && !isAccountActivated(userProfile);
}

/** Post-login landing path from profile roles/status. */
export function getPostLoginPath(userProfile: UserProfile | null | undefined): string {
  if (!userProfile) return "/login";
  const userStatus = userProfile.status || "approved";
  if (userStatus === "pending") return "/pending-approval";
  if (userStatus === "deleted") return "/login";

  const isAdmin = hasRole(userProfile, "admin");
  const isSubAdmin = hasRole(userProfile, "sub_admin");
  const isOpsOnly =
    hasRole(userProfile, "warehouse_operator") && !isAdmin && !isSubAdmin;

  if (isAdmin || isSubAdmin) return "/admin/dashboard";
  // Partner owners/admins/staff land in scoped partner admin (not client dashboard).
  if (isPartnerOrganizationOperator(userProfile) && canAccessAdminArea(userProfile)) {
    return "/admin/dashboard";
  }
  if (isOpsOnly && hasWarehouseOpsAccess(userProfile)) return "/warehouse-ops";
  if (clientNeedsActivationWizard(userProfile)) return CLIENT_ACTIVATE_ACCOUNT_PATH;
  if (hasRole(userProfile, "user")) return "/dashboard";
  if (hasRole(userProfile, "commission_agent")) return "/dashboard/agent";
  if (hasWarehouseOpsAccess(userProfile)) return "/warehouse-ops";
  return "/dashboard";
}

/** Keep unactivated clients on the setup wizard, even if login `next` points at the dashboard. */
export function resolvePostLoginPath(
  userProfile: UserProfile | null | undefined,
  nextPath?: string | null
): string {
  const fallback = getPostLoginPath(userProfile);
  const requested = String(nextPath || "").trim();
  if (!requested) return fallback;
  if (
    clientNeedsActivationWizard(userProfile) &&
    requested.startsWith("/dashboard") &&
    !requested.startsWith("/dashboard/agent") &&
    requested !== CLIENT_ACTIVATE_ACCOUNT_PATH
  ) {
    return CLIENT_ACTIVATE_ACCOUNT_PATH;
  }
  return requested;
}
