import {
  collection,
  doc,
  getDocs,
  query,
  updateDoc,
  where,
  limit,
  writeBatch,
  serverTimestamp,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  MASTER_ORGANIZATION_ID,
  defaultPartnerFeaturePack,
  getOrganization,
} from "@/lib/organizations";
import {
  ADMIN_FEATURES_CONFIG,
  CLIENT_FEATURES_CONFIG,
} from "@/lib/roles-permissions-config";
import { OPS_FEATURES_CONFIG } from "@/lib/warehouse-ops-permissions";
import { CSV_IMPORT_FEATURES_CONFIG } from "@/lib/csv-import-permissions";
import {
  INTEGRATION_FEATURES_CONFIG,
  INTEGRATION_PLATFORMS,
} from "@/lib/integration-permissions";
import type {
  Organization,
  OrganizationFeaturePack,
  OrganizationMemberRole,
  UserFeature,
  UserProfile,
} from "@/types";

/**
 * Minimal shell features for partner operators when the sold pack is empty.
 * Super Admin pack checkboxes still control Dashboard / Notifications / Inventory etc.;
 * these are only a last-resort seed so owners can open Organization settings + Users.
 * Prefer pack-granted features when the pack is non-empty.
 */
export const PARTNER_OPERATOR_CORE_FEATURES: UserFeature[] = [
  "manage_users",
];

const ADMIN_FEATURE_SET = new Set<UserFeature>(
  ADMIN_FEATURES_CONFIG.map((f) => f.value)
);

const INTEGRATION_TO_MANAGE_ORDERS: Partial<Record<UserFeature, UserFeature>> = {
  integration_shopify: "manage_shopify_orders",
  integration_ebay: "manage_ebay_orders",
  integration_amazon: "manage_amazon_orders",
  integration_tiktok: "manage_tiktok_orders",
  integration_etsy: "manage_etsy_orders",
  integration_woocommerce: "manage_woocommerce_orders",
  integration_shipstation: "manage_shipstation_orders",
  integration_veeqo: "manage_veeqo_orders",
};

function uniqueFeatures(list: UserFeature[]): UserFeature[] {
  return Array.from(new Set(list));
}

/**
 * Expand pack keys so Integrations / Labels checkboxes also unlock matching pages.
 * Selecting integration_shopify implies view_shopify_orders + manage_shopify_orders.
 */
export function expandImpliedPackFeatures(
  features: UserFeature[] | null | undefined
): UserFeature[] {
  const out = new Set<UserFeature>(Array.isArray(features) ? features : []);
  let hasAnyIntegration = false;
  for (const platform of INTEGRATION_PLATFORMS) {
    const manageFeature = INTEGRATION_TO_MANAGE_ORDERS[platform.integrationFeature];
    if (
      out.has(platform.integrationFeature) ||
      out.has(platform.ordersFeature) ||
      (manageFeature && out.has(manageFeature))
    ) {
      hasAnyIntegration = true;
      out.add(platform.integrationFeature);
      out.add(platform.ordersFeature);
      if (manageFeature) out.add(manageFeature);
    }
  }
  if (hasAnyIntegration || out.has("integrations")) {
    out.add("integrations");
  }
  if (out.has("buy_labels") || out.has("upload_labels") || out.has("track_shipment")) {
    out.add("manage_labels");
  }
  if (out.has("view_inventory") || out.has("create_shipment") || out.has("shipped_orders")) {
    out.add("manage_inventory_admin");
  }
  if (out.has("view_invoices") || out.has("my_pricing")) {
    out.add("manage_invoices");
    out.add("manage_pricing");
  }
  if (out.has("client_documents")) out.add("manage_documents");
  if (out.has("request_product_returns")) out.add("manage_product_returns");
  if (out.has("disposed_inventory")) out.add("manage_dispose_requests");
  return uniqueFeatures(Array.from(out));
}

/**
 * Partner-admin feature set derived from the sold pack.
 * Never grants platform-only tooling; clamp stays within pack + core operator set.
 */
export function getPartnerOperatorFeaturesForPack(
  pack: OrganizationFeaturePack | null | undefined
): UserFeature[] {
  const allowed = new Set<UserFeature>(
    expandImpliedPackFeatures(pack?.allowedFeatures || [])
  );
  // Respect Super Admin pack toggles — do not force Dashboard/Notifications/etc.
  const out = new Set<UserFeature>();
  if (allowed.size === 0) {
    for (const f of PARTNER_OPERATOR_CORE_FEATURES) out.add(f);
  }

  for (const f of ADMIN_FEATURE_SET) {
    if (allowed.has(f)) out.add(f);
  }

  if (allowed.has("view_inventory") || allowed.has("create_shipment") || allowed.has("shipped_orders")) {
    out.add("manage_inventory_admin");
  }
  if (allowed.has("view_invoices") || allowed.has("my_pricing")) {
    out.add("manage_invoices");
    out.add("manage_pricing");
  }
  if (allowed.has("client_documents")) {
    out.add("manage_documents");
  }
  if (allowed.has("request_product_returns")) {
    out.add("manage_product_returns");
  }
  if (allowed.has("disposed_inventory")) {
    out.add("manage_dispose_requests");
  }
  if (allowed.has("buy_labels") || allowed.has("upload_labels") || allowed.has("track_shipment")) {
    out.add("manage_labels");
  }
  if (allowed.has("buy_labels")) out.add("buy_labels");
  if (allowed.has("upload_labels")) out.add("upload_labels");
  if (allowed.has("track_shipment")) out.add("track_shipment");
  if (allowed.has("view_reports")) {
    // Reports UI is client-facing; partner admins inherit via manage_users / inventory.
  }
  if (allowed.has("manage_quotes")) out.add("manage_quotes");
  if (allowed.has("integrations")) out.add("integrations");
  if (allowed.has("lexi_assistant")) out.add("lexi_assistant");
  if (allowed.has("team_access")) out.add("team_access");
  if (allowed.has("affiliate_dashboard")) out.add("affiliate_dashboard");
  if (allowed.has("manage_affiliate")) out.add("manage_affiliate");
  if (allowed.has("manage_inbound_tracker")) out.add("manage_inbound_tracker");
  if (allowed.has("manage_outbound_tracker")) out.add("manage_outbound_tracker");

  // Warehouse Ops floor features must land on partner `features` (role=user checks the array).
  if (pack?.warehouseOpsEnabled !== false) {
    for (const f of OPS_FEATURES_CONFIG) {
      if (allowed.has(f.value)) out.add(f.value);
    }
  }

  for (const [integrationFeature, manageFeature] of Object.entries(INTEGRATION_TO_MANAGE_ORDERS)) {
    if (allowed.has(integrationFeature as UserFeature) || allowed.has(manageFeature)) {
      out.add(integrationFeature as UserFeature);
      out.add(manageFeature);
    }
  }
  if (allowed.has("manage_shopify_orders")) out.add("manage_shopify_orders");
  if (allowed.has("manage_ebay_orders")) out.add("manage_ebay_orders");
  if (allowed.has("manage_shipstation_orders")) out.add("manage_shipstation_orders");
  if (allowed.has("manage_veeqo_orders")) out.add("manage_veeqo_orders");
  if (allowed.has("manage_woocommerce_orders")) out.add("manage_woocommerce_orders");
  if (allowed.has("manage_tiktok_orders")) out.add("manage_tiktok_orders");
  if (allowed.has("manage_etsy_orders")) out.add("manage_etsy_orders");
  if (allowed.has("manage_amazon_orders")) out.add("manage_amazon_orders");
  if (allowed.has("manage_labels")) out.add("manage_labels");

  for (const f of CSV_IMPORT_FEATURES_CONFIG) {
    if (allowed.has(f.value)) out.add(f.value);
  }

  return uniqueFeatures(Array.from(out));
}

export function isOrganizationOperatorRole(
  role: OrganizationMemberRole | null | undefined
): boolean {
  return role === "org_owner" || role === "org_admin" || role === "org_staff";
}

/** Pack ceiling for a member — operators also get their admin feature allowlist. */
export function packCeilingFieldsForMember(
  org: Organization,
  organizationRole: OrganizationMemberRole | null | undefined
): {
  organizationAllowedFeatures: UserFeature[] | null;
  organizationWarehouseOpsEnabled: boolean | null;
} {
  const base = packCeilingFieldsFromOrganization(org);
  if (!isOrganizationOperatorRole(organizationRole)) return base;
  if (base.organizationAllowedFeatures == null) return base;
  const operator = getPartnerOperatorFeaturesForPack(org.featurePack);
  return {
    ...base,
    organizationAllowedFeatures: uniqueFeatures([
      ...base.organizationAllowedFeatures,
      ...operator,
    ]),
  };
}

export const PACK_FEATURE_OPTIONS: {
  value: UserFeature;
  label: string;
  group: "client" | "admin" | "ops" | "csv" | "integrations";
}[] = [
  ...CLIENT_FEATURES_CONFIG.map((f) => ({
    value: f.value,
    label: f.label,
    group: "client" as const,
  })),
  {
    value: "lexi_assistant",
    label: "LEXI™ Assistant",
    group: "client",
  },
  ...ADMIN_FEATURES_CONFIG.map((f) => ({
    value: f.value,
    label: f.label,
    group: "admin" as const,
  })),
  ...OPS_FEATURES_CONFIG.map((f) => ({
    value: f.value,
    label: f.label,
    group: "ops" as const,
  })),
  ...CSV_IMPORT_FEATURES_CONFIG.map((f) => ({
    value: f.value,
    label: f.label,
    group: "csv" as const,
  })),
  ...INTEGRATION_FEATURES_CONFIG.map((f) => ({
    value: f.value,
    label: f.label,
    group: "integrations" as const,
  })),
];

const OPS_FEATURE_SET = new Set<UserFeature>(
  OPS_FEATURES_CONFIG.map((f) => f.value)
);

/** True when this user profile carries a partner pack ceiling. */
export function userHasOrganizationPackCeiling(
  user: Pick<UserProfile, "organizationId" | "organizationAllowedFeatures"> | null | undefined
): boolean {
  if (!user) return false;
  const orgId = String(user.organizationId || "").trim();
  if (!orgId || orgId === MASTER_ORGANIZATION_ID) return false;
  return Array.isArray(user.organizationAllowedFeatures);
}

export function isFeatureAllowedByUserPack(
  user: Pick<
    UserProfile,
    "organizationId" | "organizationAllowedFeatures" | "organizationWarehouseOpsEnabled"
  > | null | undefined,
  feature: UserFeature
): boolean {
  if (!userHasOrganizationPackCeiling(user)) return true;
  const allowed = user!.organizationAllowedFeatures || [];
  if (OPS_FEATURE_SET.has(feature) && user!.organizationWarehouseOpsEnabled === false) {
    return false;
  }
  // Empty array = partner with no modules sold yet.
  if (allowed.length === 0) return false;
  return allowed.includes(feature);
}

export function clampFeaturesToPack(
  features: UserFeature[] | null | undefined,
  pack: OrganizationFeaturePack | null | undefined,
  opts?: { isMaster?: boolean }
): UserFeature[] {
  const list = Array.isArray(features) ? features : [];
  if (opts?.isMaster || !pack) return list;
  const allowed = new Set(expandImpliedPackFeatures(pack.allowedFeatures || []));
  if (pack.warehouseOpsEnabled === false) {
    for (const f of OPS_FEATURE_SET) allowed.delete(f);
  }
  // Empty pack: keep minimal Users access so partners are not locked out of the shell.
  if (allowed.size === 0) {
    const core = new Set<UserFeature>(PARTNER_OPERATOR_CORE_FEATURES);
    return uniqueFeatures(list.filter((f) => core.has(f)));
  }
  return uniqueFeatures(list.filter((f) => allowed.has(f)));
}

export function packCeilingFieldsFromOrganization(org: Organization): {
  organizationAllowedFeatures: UserFeature[] | null;
  organizationWarehouseOpsEnabled: boolean | null;
} {
  if (org.isMaster || org.id === MASTER_ORGANIZATION_ID) {
    return {
      organizationAllowedFeatures: null,
      organizationWarehouseOpsEnabled: null,
    };
  }
  const pack = org.featurePack || defaultPartnerFeaturePack();
  let allowed = expandImpliedPackFeatures(pack.allowedFeatures || []);
  if (pack.warehouseOpsEnabled === false) {
    allowed = allowed.filter((f) => !OPS_FEATURE_SET.has(f));
  }
  return {
    organizationAllowedFeatures: allowed,
    organizationWarehouseOpsEnabled: Boolean(pack.warehouseOpsEnabled),
  };
}

/**
 * Push pack ceiling onto org members (max 500). Call after pack edits.
 * Does not use a listener — one query + batched writes.
 */
export async function syncOrganizationPackToMembers(
  organizationId: string
): Promise<{ updated: number }> {
  const id = String(organizationId || "").trim();
  if (!id) throw new Error("organizationId is required.");
  const org = await getOrganization(id);
  if (!org) throw new Error("Organization not found.");

  const snap = await getDocs(
    query(collection(db, "users"), where("organizationId", "==", id), limit(500))
  );

  let updated = 0;
  let batch = writeBatch(db);
  let ops = 0;

  for (const d of snap.docs) {
    const data = d.data() as UserProfile;
    const memberCeiling = packCeilingFieldsForMember(org, data.organizationRole);
    const packForClamp: OrganizationFeaturePack = {
      ...(org.featurePack || defaultPartnerFeaturePack()),
      allowedFeatures: memberCeiling.organizationAllowedFeatures || [],
    };
    // Partner operators must receive admin menu features on `features`, not only on the ceiling —
    // hasFeature() checks the features array for role=user.
    const seedFeatures = isOrganizationOperatorRole(data.organizationRole)
      ? uniqueFeatures([
          ...(Array.isArray(data.features) ? data.features : []),
          ...getPartnerOperatorFeaturesForPack(org.featurePack),
        ])
      : data.features;
    const nextFeatures = clampFeaturesToPack(seedFeatures, packForClamp, {
      isMaster: Boolean(org.isMaster),
    });
    batch.update(d.ref, {
      ...memberCeiling,
      features: nextFeatures,
      updatedAt: serverTimestamp(),
    });
    ops += 1;
    updated += 1;
    if (ops >= 400) {
      await batch.commit();
      batch = writeBatch(db);
      ops = 0;
    }
  }
  if (ops > 0) await batch.commit();
  return { updated };
}

export async function applyPackCeilingToUser(userId: string, organizationId: string): Promise<void> {
  const org = await getOrganization(organizationId);
  if (!org) throw new Error("Organization not found.");
  const ceiling = packCeilingFieldsFromOrganization(org);
  const ref = doc(db, "users", userId);
  const { getDoc } = await import("firebase/firestore");
  const snap = await getDoc(ref);
  const features = snap.exists()
    ? clampFeaturesToPack((snap.data() as UserProfile).features, org.featurePack, {
        isMaster: Boolean(org.isMaster),
      })
    : [];
  await updateDoc(ref, {
    ...ceiling,
    features,
    updatedAt: serverTimestamp(),
  });
}
