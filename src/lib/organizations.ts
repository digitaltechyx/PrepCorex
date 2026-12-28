import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  limit,
  type DocumentData,
} from "firebase/firestore";
import { db } from "@/lib/firebase";
import {
  MASTER_ORGANIZATION_ID,
  ORGANIZATIONS_COLLECTION,
} from "@/lib/organization-constants";
import { normalizeAppHost } from "@/lib/organization-host";
import { normalizeBrandingAssetUrl } from "@/lib/organization-branding";
import type {
  Organization,
  OrganizationBranding,
  OrganizationConnectors,
  OrganizationFeaturePack,
  OrganizationGoogleDriveConnector,
  OrganizationModel,
  OrganizationSmtpConnector,
  OrganizationStatus,
  OrganizationStripeApiConnector,
  OrganizationStripeConnect,
  OrganizationStripeConnectStatus,
  OrganizationUsageLimits,
  UserFeature,
  UserProfile,
} from "@/types";
import { defaultPartnerUsageLimits, resolvePartnerUsageLimits } from "@/lib/org-usage-limits";

export { MASTER_ORGANIZATION_ID, ORGANIZATIONS_COLLECTION } from "@/lib/organization-constants";

/** Default client-facing pack for a new Subscription/Agency partner (no Buy Labels / integrations until sold). */
export const DEFAULT_PARTNER_CLIENT_FEATURES: UserFeature[] = [
  "view_dashboard",
  "client_documents",
  "view_inventory",
  "create_shipment",
  "shipped_orders",
  "my_pricing",
  "view_invoices",
  "view_reports",
  "restock_summary",
  "modification_logs",
  "delete_logs",
  "request_product_returns",
  "disposed_inventory",
  "quarantine_inventory",
  "track_shipment",
];

/** Admin pages checked by default on a new partner feature pack. */
export const DEFAULT_PARTNER_ADMIN_FEATURES: UserFeature[] = [
  "admin_dashboard",
  "manage_users",
  "manage_inbound_tracker",
  "manage_outbound_tracker",
  "manage_notifications",
  "manage_inventory_admin",
  "manage_dispose_requests",
  "manage_invoices",
  "manage_pricing",
  "manage_documents",
  "manage_labels",
];

export function defaultPartnerFeaturePack(opts?: {
  warehouseOpsEnabled?: boolean;
  extraFeatures?: UserFeature[];
}): OrganizationFeaturePack {
  const allowed = new Set<UserFeature>([
    ...DEFAULT_PARTNER_CLIENT_FEATURES,
    ...DEFAULT_PARTNER_ADMIN_FEATURES,
  ]);
  for (const f of opts?.extraFeatures || []) allowed.add(f);
  if (opts?.warehouseOpsEnabled) {
    for (const f of [
      "ops_dashboard",
      "ops_receive",
      "ops_putaway",
      "ops_move",
      "ops_pick",
      "ops_pack",
      "ops_count",
      "ops_returns",
      "ops_supervisor",
      "ops_view_expected_inbound",
    ] as UserFeature[]) {
      allowed.add(f);
    }
  }
  return {
    allowedFeatures: Array.from(allowed),
    warehouseOpsEnabled: Boolean(opts?.warehouseOpsEnabled),
  };
}

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function parseModel(v: unknown): OrganizationModel {
  return v === "agency" ? "agency" : "subscription";
}

function parseStatus(v: unknown): OrganizationStatus {
  if (v === "active" || v === "suspended" || v === "draft") return v;
  return "draft";
}

export function parseOrganization(id: string, data: DocumentData | undefined | null): Organization | null {
  if (!data) return null;
  const name = asString(data.name) || id;
  const brandingRaw = data.branding && typeof data.branding === "object" ? data.branding : null;
  const branding: OrganizationBranding | null = brandingRaw
    ? {
        appName: asString((brandingRaw as OrganizationBranding).appName) || null,
        logoUrl: normalizeBrandingAssetUrl(asString((brandingRaw as OrganizationBranding).logoUrl)),
        faviconUrl: normalizeBrandingAssetUrl(asString((brandingRaw as OrganizationBranding).faviconUrl)),
        primaryColor: asString((brandingRaw as OrganizationBranding).primaryColor) || null,
        emailFromName: asString((brandingRaw as OrganizationBranding).emailFromName) || null,
        loginTagline: asString((brandingRaw as OrganizationBranding).loginTagline) || null,
        supportEmail: asString((brandingRaw as OrganizationBranding).supportEmail) || null,
      }
    : null;

  const packRaw =
    data.featurePack && typeof data.featurePack === "object" ? data.featurePack : null;
  const allowed = Array.isArray((packRaw as OrganizationFeaturePack | null)?.allowedFeatures)
    ? ((packRaw as OrganizationFeaturePack).allowedFeatures as UserFeature[]).filter(Boolean)
    : [];
  const featurePack: OrganizationFeaturePack | null = packRaw
    ? {
        allowedFeatures: allowed,
        warehouseOpsEnabled: Boolean((packRaw as OrganizationFeaturePack).warehouseOpsEnabled),
      }
    : null;

  const stripeRaw =
    data.stripeConnect && typeof data.stripeConnect === "object" ? data.stripeConnect : null;
  const stripeConnect: OrganizationStripeConnect | null = stripeRaw
    ? {
        accountId: asString((stripeRaw as OrganizationStripeConnect).accountId) || null,
        status: ([
          "not_connected",
          "pending",
          "active",
          "restricted",
          "disabled",
        ].includes(String((stripeRaw as OrganizationStripeConnect).status))
          ? (stripeRaw as OrganizationStripeConnect).status
          : "not_connected") as OrganizationStripeConnectStatus,
        chargesEnabled: Boolean((stripeRaw as OrganizationStripeConnect).chargesEnabled),
        payoutsEnabled: Boolean((stripeRaw as OrganizationStripeConnect).payoutsEnabled),
        detailsSubmitted: Boolean((stripeRaw as OrganizationStripeConnect).detailsSubmitted),
        connectedAt: (stripeRaw as OrganizationStripeConnect).connectedAt ?? null,
        lastSyncedAt: (stripeRaw as OrganizationStripeConnect).lastSyncedAt ?? null,
        connectedBy: asString((stripeRaw as OrganizationStripeConnect).connectedBy) || null,
      }
    : null;

  // Client-safe connector summary (never expose passwordEnc / refreshTokenEnc).
  const connectorsRaw =
    data.connectors && typeof data.connectors === "object"
      ? (data.connectors as Record<string, unknown>)
      : null;
  let connectors: OrganizationConnectors | null = null;
  if (connectorsRaw) {
    const smtpRaw =
      connectorsRaw.smtp && typeof connectorsRaw.smtp === "object"
        ? (connectorsRaw.smtp as Record<string, unknown>)
        : null;
    const driveRaw =
      connectorsRaw.googleDrive && typeof connectorsRaw.googleDrive === "object"
        ? (connectorsRaw.googleDrive as Record<string, unknown>)
        : null;
    const stripeRawKeys =
      connectorsRaw.stripe && typeof connectorsRaw.stripe === "object"
        ? (connectorsRaw.stripe as Record<string, unknown>)
        : null;
    const smtp: OrganizationSmtpConnector | null = smtpRaw
      ? {
          enabled: Boolean(smtpRaw.enabled),
          host: asString(smtpRaw.host) || null,
          port: Number(smtpRaw.port) || 587,
          secure: Boolean(smtpRaw.secure),
          user: asString(smtpRaw.user) || null,
          fromEmail: asString(smtpRaw.fromEmail) || null,
          fromName: asString(smtpRaw.fromName) || null,
          hasPassword: Boolean(asString(smtpRaw.passwordEnc)),
          updatedAt: (smtpRaw.updatedAt as OrganizationSmtpConnector["updatedAt"]) ?? null,
          updatedBy: asString(smtpRaw.updatedBy) || null,
        }
      : null;
    const googleDrive: OrganizationGoogleDriveConnector | null = driveRaw
      ? {
          connected: Boolean(driveRaw.connected) && !driveRaw.disabled,
          email: asString(driveRaw.email) || null,
          rootFolderName: asString(driveRaw.rootFolderName) || null,
          hasRefreshToken: Boolean(
            asString(driveRaw.refreshTokenEnc) || asString(driveRaw.refreshToken)
          ),
          connectedAt: (driveRaw.connectedAt as OrganizationGoogleDriveConnector["connectedAt"]) ?? null,
          connectedBy: asString(driveRaw.connectedBy) || null,
          disabled: Boolean(driveRaw.disabled),
        }
      : null;
    const stripe: OrganizationStripeApiConnector | null = stripeRawKeys
      ? {
          connected: Boolean(asString(stripeRawKeys.publishableKey) && asString(stripeRawKeys.secretKeyEnc)),
          publishableKey: asString(stripeRawKeys.publishableKey) || null,
          hasSecretKey: Boolean(asString(stripeRawKeys.secretKeyEnc)),
          mode:
            stripeRawKeys.mode === "live" || stripeRawKeys.mode === "test"
              ? stripeRawKeys.mode
              : null,
          accountName: asString(stripeRawKeys.accountName) || null,
          connectedAt: (stripeRawKeys.connectedAt as OrganizationStripeApiConnector["connectedAt"]) ?? null,
          connectedBy: asString(stripeRawKeys.connectedBy) || null,
          lastVerifiedAt:
            (stripeRawKeys.lastVerifiedAt as OrganizationStripeApiConnector["lastVerifiedAt"]) ?? null,
        }
      : null;
    connectors = { smtp, googleDrive, stripe };
  }

  return {
    id,
    name,
    model: parseModel(data.model),
    status: parseStatus(data.status),
    primaryDomain: asString(data.primaryDomain) || null,
    domainVerified: Boolean(data.domainVerified),
    branding,
    featurePack,
    usageLimits:
      Boolean(data.isMaster) || id === MASTER_ORGANIZATION_ID
        ? null
        : resolvePartnerUsageLimits(
            (data.usageLimits as OrganizationUsageLimits | null | undefined) || null
          ),
    stripeConnect,
    connectors,
    ownerEmail: asString(data.ownerEmail) || null,
    ownerUserId: asString(data.ownerUserId) || null,
    isMaster: Boolean(data.isMaster) || id === MASTER_ORGANIZATION_ID,
    createdAt: (data.createdAt as Organization["createdAt"]) ?? null,
    updatedAt: (data.updatedAt as Organization["updatedAt"]) ?? null,
    createdBy: asString(data.createdBy) || null,
    notes: asString(data.notes) || null,
  };
}

/** Resolve org id for a user — missing field means master until backfill. */
export function resolveUserOrganizationId(
  user: Pick<UserProfile, "organizationId"> | null | undefined
): string {
  const id = asString(user?.organizationId);
  return id || MASTER_ORGANIZATION_ID;
}

export function isMasterOrganizationId(organizationId: string | null | undefined): boolean {
  return !organizationId || organizationId === MASTER_ORGANIZATION_ID;
}

/** Features a partner may grant — intersect user grant with org pack (master = no ceiling). */
export function filterFeaturesByOrganizationPack(
  features: UserFeature[] | null | undefined,
  org: Organization | null | undefined
): UserFeature[] {
  const list = Array.isArray(features) ? features : [];
  if (!org || org.isMaster || org.id === MASTER_ORGANIZATION_ID) return list;
  const allowed = new Set(org.featurePack?.allowedFeatures || []);
  if (allowed.size === 0) return list;
  return list.filter((f) => allowed.has(f));
}

export async function getOrganization(organizationId: string): Promise<Organization | null> {
  const id = asString(organizationId);
  if (!id) return null;
  const snap = await getDoc(doc(db, ORGANIZATIONS_COLLECTION, id));
  if (!snap.exists()) return null;
  return parseOrganization(snap.id, snap.data());
}

/** One-shot list (admin UI). Avoid listeners — keeps Firestore cost predictable. */
export async function listOrganizations(): Promise<Organization[]> {
  const snap = await getDocs(collection(db, ORGANIZATIONS_COLLECTION));
  const rows = snap.docs
    .map((d) => parseOrganization(d.id, d.data()))
    .filter((o): o is Organization => Boolean(o));
  rows.sort((a, b) => {
    if (a.isMaster && !b.isMaster) return -1;
    if (!a.isMaster && b.isMaster) return 1;
    return a.name.localeCompare(b.name);
  });
  return rows;
}

export async function ensureMasterOrganization(createdBy?: string | null): Promise<Organization> {
  const existing = await getOrganization(MASTER_ORGANIZATION_ID);
  if (existing) return existing;

  const payload: Record<string, unknown> = {
    name: "PrepCorex",
    model: "subscription",
    status: "active",
    primaryDomain: "prepcorex.com",
    domainVerified: true,
    isMaster: true,
    branding: {
      appName: "PrepCorex",
      emailFromName: "PrepCorex",
      primaryColor: "#0f2744",
    },
    featurePack: null,
    ownerEmail: null,
    ownerUserId: null,
    notes: "Platform master organization. Partners always use their own domain.",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    createdBy: createdBy || null,
  };
  await setDoc(doc(db, ORGANIZATIONS_COLLECTION, MASTER_ORGANIZATION_ID), payload, { merge: true });
  return (await getOrganization(MASTER_ORGANIZATION_ID))!;
}

function slugifyOrgId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || `org-${Date.now().toString(36)}`;
}

export async function createOrganization(input: {
  name: string;
  model: OrganizationModel;
  ownerEmail?: string | null;
  primaryDomain?: string | null;
  warehouseOpsEnabled?: boolean;
  notes?: string | null;
  createdBy?: string | null;
  organizationId?: string | null;
}): Promise<Organization> {
  const name = asString(input.name);
  if (!name) throw new Error("Organization name is required.");

  let id = asString(input.organizationId) || slugifyOrgId(name);
  if (id === MASTER_ORGANIZATION_ID) {
    throw new Error("Cannot create another organization with the master id.");
  }

  const ref = doc(db, ORGANIZATIONS_COLLECTION, id);
  const existing = await getDoc(ref);
  if (existing.exists()) {
    id = `${id}-${Date.now().toString(36).slice(-4)}`;
  }

  const domain = normalizeAppHost(
    asString(input.primaryDomain).replace(/^https?:\/\//, "").replace(/\/.*$/, "")
  );

  await setDoc(doc(db, ORGANIZATIONS_COLLECTION, id), {
    name,
    model: input.model === "agency" ? "agency" : "subscription",
    status: "draft",
    primaryDomain: domain || null,
    domainVerified: false,
    isMaster: false,
    branding: {
      appName: name,
      emailFromName: name,
      primaryColor: null,
      logoUrl: null,
      faviconUrl: null,
    },
    featurePack: defaultPartnerFeaturePack({
      warehouseOpsEnabled: Boolean(input.warehouseOpsEnabled),
    }),
    usageLimits: defaultPartnerUsageLimits(),
    ownerEmail: asString(input.ownerEmail).toLowerCase() || null,
    ownerUserId: null,
    notes: asString(input.notes) || null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    createdBy: input.createdBy || null,
  });

  return (await getOrganization(id))!;
}

export async function updateOrganization(
  organizationId: string,
  patch: Partial<{
    name: string;
    model: OrganizationModel;
    status: OrganizationStatus;
    primaryDomain: string | null;
    domainVerified: boolean;
    ownerEmail: string | null;
    ownerUserId: string | null;
    notes: string | null;
    branding: OrganizationBranding | null;
    featurePack: OrganizationFeaturePack | null;
    usageLimits: OrganizationUsageLimits | null;
  }>
): Promise<void> {
  const id = asString(organizationId);
  if (!id) throw new Error("organizationId is required.");
  if (id === MASTER_ORGANIZATION_ID && patch.status === "suspended") {
    throw new Error("Cannot suspend the PrepCorex master organization.");
  }

  const updates: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (patch.name !== undefined) updates.name = asString(patch.name) || undefined;
  if (patch.model !== undefined) updates.model = patch.model;
  if (patch.status !== undefined) updates.status = patch.status;
  if (patch.primaryDomain !== undefined) {
    const domain = normalizeAppHost(
      asString(patch.primaryDomain).replace(/^https?:\/\//, "").replace(/\/.*$/, "")
    );
    updates.primaryDomain = domain || null;
  }
  if (patch.domainVerified !== undefined) updates.domainVerified = Boolean(patch.domainVerified);
  if (patch.ownerEmail !== undefined) {
    updates.ownerEmail = asString(patch.ownerEmail).toLowerCase() || null;
  }
  if (patch.ownerUserId !== undefined) updates.ownerUserId = asString(patch.ownerUserId) || null;
  if (patch.notes !== undefined) updates.notes = asString(patch.notes) || null;
  if (patch.branding !== undefined) {
    const branding = patch.branding;
    updates.branding = branding
      ? {
          ...branding,
          logoUrl: normalizeBrandingAssetUrl(branding.logoUrl),
          faviconUrl: normalizeBrandingAssetUrl(branding.faviconUrl),
        }
      : null;
  }
  if (patch.featurePack !== undefined) updates.featurePack = patch.featurePack;
  if (patch.usageLimits !== undefined) {
    updates.usageLimits = resolvePartnerUsageLimits(patch.usageLimits);
  }

  await updateDoc(doc(db, ORGANIZATIONS_COLLECTION, id), updates);
}

/** Link a user profile to an organization (admin action). */
export async function assignUserToOrganization(input: {
  userId: string;
  organizationId: string;
  organizationRole?: UserProfile["organizationRole"];
}): Promise<void> {
  const userId = asString(input.userId);
  const organizationId = asString(input.organizationId);
  if (!userId || !organizationId) throw new Error("userId and organizationId are required.");

  const org = await getOrganization(organizationId);
  if (!org) throw new Error("Organization not found.");

  const { packCeilingFieldsFromOrganization, clampFeaturesToPack } = await import(
    "@/lib/organization-feature-pack"
  );
  const ceiling = packCeilingFieldsFromOrganization(org);
  const userSnap = await getDoc(doc(db, "users", userId));
  const prevFeatures = userSnap.exists()
    ? ((userSnap.data() as UserProfile).features as UserFeature[] | undefined)
    : [];
  const features = clampFeaturesToPack(prevFeatures, org.featurePack, {
    isMaster: Boolean(org.isMaster),
  });

  await updateDoc(doc(db, "users", userId), {
    organizationId,
    organizationRole: input.organizationRole || "org_client",
    ...ceiling,
    features,
    updatedAt: serverTimestamp(),
  });
}

/** Count users already linked to an org (bounded query — admin UI only). */
export async function countUsersInOrganization(organizationId: string): Promise<number> {
  const id = asString(organizationId);
  if (!id) return 0;
  const snap = await getDocs(
    query(collection(db, "users"), where("organizationId", "==", id), limit(500))
  );
  return snap.size;
}
