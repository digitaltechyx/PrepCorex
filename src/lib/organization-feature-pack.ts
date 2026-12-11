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
import { INTEGRATION_FEATURES_CONFIG } from "@/lib/integration-permissions";
import type { Organization, OrganizationFeaturePack, UserFeature, UserProfile } from "@/types";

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
  const allowed = new Set(pack.allowedFeatures || []);
  if (pack.warehouseOpsEnabled === false) {
    for (const f of OPS_FEATURE_SET) allowed.delete(f);
  }
  if (allowed.size === 0) return [];
  return list.filter((f) => allowed.has(f));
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
  let allowed = [...(pack.allowedFeatures || [])];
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

  const ceiling = packCeilingFieldsFromOrganization(org);
  const snap = await getDocs(
    query(collection(db, "users"), where("organizationId", "==", id), limit(500))
  );

  let updated = 0;
  let batch = writeBatch(db);
  let ops = 0;

  for (const d of snap.docs) {
    const data = d.data() as UserProfile;
    const nextFeatures = clampFeaturesToPack(data.features, org.featurePack, {
      isMaster: Boolean(org.isMaster),
    });
    batch.update(d.ref, {
      ...ceiling,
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
