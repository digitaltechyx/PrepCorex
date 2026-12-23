import type { UserProfile, UserRole, UserFeature } from "@/types";
import { canAccessIntegrationPath } from "@/lib/integration-permissions";
import { getRequiredFeatureForPath } from "@/lib/dashboard-routes";
import { isFeatureAllowedByUserPack } from "@/lib/organization-feature-pack";
import { isClientDelegateProfile } from "@/lib/client-delegate";

/**
 * Default features for client users after MSA activation (and for legacy users with features).
 * Includes Dashboard and Documents. New users get no features until they accept MSA.
 */
const DEFAULT_CLIENT_FEATURES_FOR_NEW_USERS: UserFeature[] = [
  "view_dashboard",     // Dashboard
  "client_documents",   // Documents tab
  "view_inventory",
  "create_shipment",
  "shipped_orders",
  "my_pricing",
  "view_invoices",
  "view_reports",
  "restock_summary",
  "modification_logs",
  "delete_logs",
];

export function getDefaultFeaturesForRole(role: UserRole): UserFeature[] {
  if (role === "user") {
    return [...DEFAULT_CLIENT_FEATURES_FOR_NEW_USERS];
  } else if (role === "commission_agent") {
    // Commission agents get affiliate dashboard by default
    return ["affiliate_dashboard"];
  } else if (role === "sub_admin") {
    // Sub admin default: Dashboard, Inventory, Notifications, Users, Invoices, Product Returns, Dispose, Shopify, eBay (data scoped to assigned users)
    return [
      "admin_dashboard",
      "manage_inventory_admin",
      "manage_notifications",
      "manage_users",
      "manage_invoices",
      "manage_product_returns",
      "manage_dispose_requests",
      "manage_shopify_orders",
      "manage_ebay_orders",
      "manage_shipstation_orders",
      "manage_veeqo_orders",
      "manage_woocommerce_orders",
      "manage_tiktok_orders",
      "manage_etsy_orders",
      "manage_amazon_orders",
    ];
  } else if (role === "warehouse_operator") {
    return ["ops_dashboard", "ops_receive", "ops_view_expected_inbound"];
  }
  // Admin has all features (handled in hasFeature function)
  return [];
}

/**
 * Get all roles for a user (supports both legacy single role and new multiple roles)
 */
export function getUserRoles(userProfile: UserProfile | null | undefined): UserRole[] {
  if (!userProfile) return [];
  
  const normalizeRole = (r: any): UserRole | null => {
    const s = String(r || "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");

    if (s === "admin") return "admin";
    if (s === "sub_admin" || s === "subadmin") return "sub_admin";
    if (s === "commission_agent" || s === "commissionagent") return "commission_agent";
    if (s === "user") return "user";
    if (s === "warehouse_operator" || s === "warehouseoperator") return "warehouse_operator";
    return null;
  };

  // Prefer roles array when it has at least one valid role; empty [] must fall back to legacy `role`
  // (older client docs often have roles: [] with role: "user").
  if (userProfile.roles && Array.isArray(userProfile.roles)) {
    const fromArray = userProfile.roles.map(normalizeRole).filter(Boolean) as UserRole[];
    if (fromArray.length > 0) return fromArray;
  }

  // Fallback to legacy single role
  if (userProfile.role) {
    const n = normalizeRole(userProfile.role);
    return n ? [n] : [];
  }

  return [];
}

/**
 * Check if user has a specific role
 */
export function hasRole(userProfile: UserProfile | null | undefined, role: UserRole): boolean {
  const roles = getUserRoles(userProfile);
  return roles.includes(role);
}

/**
 * Check if user has any of the specified roles
 */
export function hasAnyRole(userProfile: UserProfile | null | undefined, ...roles: UserRole[]): boolean {
  const userRoles = getUserRoles(userProfile);
  return roles.some(role => userRoles.includes(role));
}

/**
 * Check if user has all of the specified roles
 */
export function hasAllRoles(userProfile: UserProfile | null | undefined, ...roles: UserRole[]): boolean {
  const userRoles = getUserRoles(userProfile);
  return roles.every(role => userRoles.includes(role));
}

/**
 * White-label partner operators (not end clients of that org).
 * They are provisioned by PrepCorex admin and should not be forced through client MSA.
 * Never platform admin/sub_admin — scoped by organizationId in rules + queries.
 */
export function isPartnerOrganizationOperator(
  userProfile: UserProfile | null | undefined
): boolean {
  const role = userProfile?.organizationRole;
  return role === "org_owner" || role === "org_admin" || role === "org_staff";
}

/** Platform PrepCorex staff (global admin / sub_admin roles). */
export function isPlatformStaff(userProfile: UserProfile | null | undefined): boolean {
  return hasRole(userProfile, "admin") || hasRole(userProfile, "sub_admin");
}

/**
 * Access to /admin/dashboard shell.
 * Partner operators use feature grants + org role — never elevated to platform admin.
 */
export function canAccessAdminArea(userProfile: UserProfile | null | undefined): boolean {
  if (!userProfile) return false;
  if (isPlatformStaff(userProfile)) return true;
  // Partner operators enter the admin shell by org role; pack features gate pages inside.
  if (isPartnerOrganizationOperator(userProfile)) return true;
  return hasFeature(userProfile, "admin_dashboard");
}

/**
 * White-label partner operators act like sub-admins for their organization clients.
 * Platform sub_admin/admin keep existing global (or assigned) scope.
 */
export function canManageClientsLikeSubAdmin(
  userProfile: UserProfile | null | undefined
): boolean {
  if (!userProfile) return false;
  if (isPlatformStaff(userProfile)) return true;
  return (
    isPartnerOrganizationOperator(userProfile) && canAccessAdminArea(userProfile)
  );
}

/**
 * Host tenancy check after login.
 * Master hosts: platform staff + PrepCorex/legacy users only.
 * Partner hosts: matching organizationId (platform staff may sign in for support).
 */
export function userMatchesHostOrganization(
  userProfile: UserProfile | null | undefined,
  hostOrganizationId: string | null | undefined,
  opts?: { hostIsMaster?: boolean }
): boolean {
  if (!userProfile) return false;
  const userOrg = String(userProfile.organizationId || "").trim();
  if (opts?.hostIsMaster) {
    if (isPlatformStaff(userProfile)) return true;
    return !userOrg || userOrg === "prepcorex";
  }
  if (isPlatformStaff(userProfile)) return true;
  const hostOrg = String(hostOrganizationId || "").trim();
  if (!hostOrg) return false;
  if (userOrg === hostOrg) return true;
  // Agency co-manage: PrepCorex staff assigned to this partner org.
  const agencyOrgs = Array.isArray(userProfile.agencyOrgIds)
    ? userProfile.agencyOrgIds.map((id) => String(id || "").trim()).filter(Boolean)
    : [];
  return agencyOrgs.includes(hostOrg);
}

/**
 * True if client (user role) has accepted MSA and account is activated.
 * Both new and existing users must have accountActivatedAt set (i.e. complete the MSA flow).
 * Partner org owners/admins/staff skip the client MSA gate.
 */
export function isAccountActivated(userProfile: UserProfile | null | undefined): boolean {
  if (!userProfile) return false;
  if (!hasRole(userProfile, "user")) return true; // non-clients not gated by MSA
  if (hasRole(userProfile, "warehouse_operator")) return true;
  if (isPartnerOrganizationOperator(userProfile)) return true;
  return !!(userProfile.accountActivatedAt != null);
}

/**
 * Check if user has a specific feature.
 * For clients (role "user"): must be activated (MSA accepted) or have explicit features; then grant from features array or default list.
 */
/** Commission-agent capabilities (e.g. affiliate dashboard) — not gated by client MSA. */
function hasCommissionAgentFeature(
  userProfile: UserProfile,
  feature: UserFeature
): boolean {
  if (!hasRole(userProfile, "commission_agent")) return false;
  const features = userProfile.features;
  const hasExplicitFeatures = Array.isArray(features) && features.length > 0;
  if (hasExplicitFeatures && features.includes(feature)) return true;
  return getDefaultFeaturesForRole("commission_agent").includes(feature);
}

export function hasFeature(userProfile: UserProfile | null | undefined, feature: UserFeature): boolean {
  if (!userProfile) return false;

  // Platform PrepCorex admin bypasses partner packs.
  if (hasRole(userProfile, "admin")) return true;

  if (!isFeatureAllowedByUserPack(userProfile, feature)) return false;

  if (hasCommissionAgentFeature(userProfile, feature)) return true;

  const features = userProfile.features;
  const hasExplicitFeatures = Array.isArray(features) && features.length > 0;

  // Partner operators: pack / features[] only — no silent always-on admin menus.
  if (isPartnerOrganizationOperator(userProfile)) {
    if (hasExplicitFeatures && features.includes(feature)) return true;
    const ceiling = userProfile.organizationAllowedFeatures;
    if (Array.isArray(ceiling) && ceiling.includes(feature)) return true;
    return false;
  }

  if (hasRole(userProfile, "user")) {
    if (!isAccountActivated(userProfile)) return false;
    if (isClientDelegateProfile(userProfile)) {
      return Array.isArray(features) && features.includes(feature);
    }
    if (hasExplicitFeatures) {
      if (features.includes(feature)) return true;
      // Existing clients: Reports ships with Dashboard until admin saves an explicit grant.
      if (feature === "view_reports" && features.includes("view_dashboard")) return true;
      return false;
    }
    return DEFAULT_CLIENT_FEATURES_FOR_NEW_USERS.includes(feature);
  }

  // admin_dashboard is only for admin/sub_admin; don't grant to others unless in their list
  if (feature === "admin_dashboard") {
    return hasExplicitFeatures && features.includes("admin_dashboard");
  }

  if (hasRole(userProfile, "warehouse_operator")) {
    if (hasExplicitFeatures) return features.includes(feature);
    return getDefaultFeaturesForRole("warehouse_operator").includes(feature);
  }

  // Sub admins and others: only if explicitly in features array
  if (hasExplicitFeatures) {
    return features.includes(feature);
  }

  return false;
}

/**
 * Check if user has any of the specified features
 */
export function hasAnyFeature(userProfile: UserProfile | null | undefined, ...requestedFeatures: UserFeature[]): boolean {
  if (!userProfile) return false;
  if (hasRole(userProfile, "admin")) return true;
  return requestedFeatures.some((f) => hasFeature(userProfile, f));
}

/**
 * Get primary role for display purposes (first role in array, or legacy role)
 */
export function getPrimaryRole(userProfile: UserProfile | null | undefined): UserRole | null {
  const roles = getUserRoles(userProfile);
  return roles.length > 0 ? roles[0] : null;
}

/**
 * For a sub admin, returns the list of user UIDs they can manage.
 * Combines: explicitly assignedUserIds + any user whose locations intersect managedLocationIds.
 * For non–sub admin (e.g. super admin), returns null (meaning no filter / all users).
 */
export function getSubAdminManagedUserIds(
  profile: UserProfile | null | undefined,
  allUsers: UserProfile[]
): string[] | null {
  if (!profile) return null;
  if (hasRole(profile, "admin")) return null;

  if (!hasRole(profile, "sub_admin")) return null;

  const managedIds = new Set<string>();
  const locIds = profile.managedLocationIds ?? [];
  const assignedIds = profile.assignedUserIds ?? [];

  assignedIds.forEach((uid) => managedIds.add(uid));

  allUsers.forEach((u) => {
    if (!u.uid || u.uid === profile.uid) return;
    const userLocs = u.locations ?? [];
    if (userLocs.some((lid) => locIds.includes(lid))) managedIds.add(u.uid);
  });

  return Array.from(managedIds);
}

/**
 * Returns true if the user is allowed to access the given dashboard path (client dashboard).
 * Used by layout to redirect when the user lacks the required feature.
 */
export function canAccessDashboardPath(
  userProfile: UserProfile | null | undefined,
  pathname: string | null
): boolean {
  if (!userProfile) return false;
  const path = (pathname ?? "").replace(/\/$/, "") || "/";
  if (hasRole(userProfile, "admin")) return true;

  const integrationAccess = canAccessIntegrationPath(userProfile, path);
  if (integrationAccess !== null) {
    return integrationAccess;
  }

  const required = getRequiredFeatureForPath(path);
  if (!required) return true;
  if (required === "affiliate_dashboard") return hasFeature(userProfile, "affiliate_dashboard");
  return hasFeature(userProfile, required);
}

