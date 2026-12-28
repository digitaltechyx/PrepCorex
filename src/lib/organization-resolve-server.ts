import { adminDb } from "@/lib/firebase-admin";
import {
  MASTER_ORGANIZATION_ID,
  ORGANIZATIONS_COLLECTION,
} from "@/lib/organization-constants";
import { isMasterAppHost, normalizeAppHost } from "@/lib/organization-host";
import {
  isPrepcorexBrandAssetUrl,
  normalizeBrandingAssetUrl,
} from "@/lib/organization-branding";
import type { OrganizationBranding, OrganizationModel, OrganizationStatus, UserFeature } from "@/types";

/** Safe org snapshot for public / client branding (no secrets). */
export type ResolvedOrganization = {
  id: string;
  name: string;
  model: OrganizationModel;
  status: OrganizationStatus;
  primaryDomain: string | null;
  domainVerified: boolean;
  isMaster: boolean;
  branding: OrganizationBranding | null;
  warehouseOpsEnabled: boolean;
  /** Pack ceiling for registration / client UI (null on master). */
  allowedFeatures: UserFeature[] | null;
  host: string;
};

export type OrganizationResolveFailureReason =
  | "unknown_host"
  | "suspended"
  | "unavailable";

export type OrganizationResolveResult =
  | { ok: true; organization: ResolvedOrganization }
  | { ok: false; host: string; reason: OrganizationResolveFailureReason };

/** Short TTL so Activate / Inactive takes effect without a long stale host cache. */
const CACHE_TTL_MS = 60 * 1000;
const hostCache = new Map<string, { at: number; value: OrganizationResolveResult }>();

function masterResolved(host: string): ResolvedOrganization {
  return {
    id: MASTER_ORGANIZATION_ID,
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
      logoUrl: null,
      faviconUrl: null,
    },
    warehouseOpsEnabled: true,
    allowedFeatures: null,
    host,
  };
}

function mapDoc(
  id: string,
  data: FirebaseFirestore.DocumentData,
  host: string
): ResolvedOrganization {
  const brandingRaw = data.branding && typeof data.branding === "object" ? data.branding : null;
  const pack = data.featurePack && typeof data.featurePack === "object" ? data.featurePack : null;
  const allowedRaw = Array.isArray(pack?.allowedFeatures) ? pack.allowedFeatures : [];
  const isMaster = Boolean(data.isMaster) || id === MASTER_ORGANIZATION_ID;
  const logoUrl = normalizeBrandingAssetUrl(brandingRaw?.logoUrl ? String(brandingRaw.logoUrl) : null);
  const faviconUrl = normalizeBrandingAssetUrl(
    brandingRaw?.faviconUrl ? String(brandingRaw.faviconUrl) : null
  );
  return {
    id,
    name: String(data.name || id),
    model: data.model === "agency" ? "agency" : "subscription",
    status:
      data.status === "active" || data.status === "suspended" || data.status === "draft"
        ? data.status
        : "draft",
    primaryDomain: data.primaryDomain ? String(data.primaryDomain) : null,
    domainVerified: Boolean(data.domainVerified),
    isMaster,
    branding: brandingRaw
      ? {
          appName: brandingRaw.appName ? String(brandingRaw.appName) : null,
          logoUrl: isMaster || !isPrepcorexBrandAssetUrl(logoUrl) ? logoUrl : null,
          faviconUrl: isMaster || !isPrepcorexBrandAssetUrl(faviconUrl) ? faviconUrl : null,
          primaryColor: brandingRaw.primaryColor ? String(brandingRaw.primaryColor) : null,
          emailFromName: brandingRaw.emailFromName ? String(brandingRaw.emailFromName) : null,
          loginTagline: brandingRaw.loginTagline ? String(brandingRaw.loginTagline) : null,
          supportEmail: brandingRaw.supportEmail ? String(brandingRaw.supportEmail) : null,
        }
      : null,
    warehouseOpsEnabled: Boolean(pack?.warehouseOpsEnabled),
    allowedFeatures: allowedRaw.map((f: unknown) => String(f) as UserFeature).filter(Boolean),
    host,
  };
}

function cacheGet(host: string): OrganizationResolveResult | null {
  const cached = hostCache.get(host);
  if (!cached) return null;
  if (Date.now() - cached.at >= CACHE_TTL_MS) {
    hostCache.delete(host);
    return null;
  }
  return cached.value;
}

function cacheSet(host: string, value: OrganizationResolveResult) {
  hostCache.set(host, { at: Date.now(), value });
}

/**
 * Resolve organization from request host.
 * Fail-closed for unknown / draft / suspended / unverified partner domains (no PrepCorex fallback).
 * Draft (inactive) and suspended orgs cannot serve member accounts.
 * Cached 60 seconds per host so Activate / Inactive applies without a long stale cache.
 */
export async function resolveOrganizationForHost(
  rawHost: string | null | undefined
): Promise<OrganizationResolveResult> {
  const host = normalizeAppHost(rawHost);
  if (!host || isMasterAppHost(host)) {
    const organization = masterResolved(host || "prepcorex.com");
    return { ok: true, organization };
  }

  const cached = cacheGet(host);
  if (cached) return cached;

  try {
    const snap = await adminDb()
      .collection(ORGANIZATIONS_COLLECTION)
      .where("primaryDomain", "==", host)
      .limit(1)
      .get();

    let doc = snap.empty ? null : snap.docs[0]!;

    if (!doc) {
      const wwwSnap = await adminDb()
        .collection(ORGANIZATIONS_COLLECTION)
        .where("primaryDomain", "==", `www.${host}`)
        .limit(1)
        .get();
      if (!wwwSnap.empty) doc = wwwSnap.docs[0]!;
    }

    if (!doc) {
      const failure: OrganizationResolveResult = {
        ok: false,
        host,
        reason: "unknown_host",
      };
      cacheSet(host, failure);
      return failure;
    }

    const organization = mapDoc(doc.id, doc.data(), host);

    if (organization.status === "suspended" || organization.status === "draft") {
      const failure: OrganizationResolveResult = {
        ok: false,
        host,
        reason: "suspended",
      };
      cacheSet(host, failure);
      return failure;
    }

    // Active partners must verify DNS before the partner domain serves the app.
    if (organization.status === "active" && !organization.domainVerified) {
      const failure: OrganizationResolveResult = {
        ok: false,
        host,
        reason: "unavailable",
      };
      cacheSet(host, failure);
      return failure;
    }

    const success: OrganizationResolveResult = { ok: true, organization };
    cacheSet(host, success);
    return success;
  } catch (e) {
    console.error("[organization-resolve] host lookup failed", host, e);
    return { ok: false, host, reason: "unavailable" };
  }
}

export function readAppHostFromHeaders(headers: Headers | { get(name: string): string | null }): string {
  return normalizeAppHost(
    headers.get("x-app-host") || headers.get("x-forwarded-host") || headers.get("host")
  );
}

/** SMTP / notification display name for the current request host. */
export async function resolveEmailFromNameForHost(
  rawHost: string | null | undefined
): Promise<string> {
  const result = await resolveOrganizationForHost(rawHost);
  if (!result.ok) return "PrepCorex";
  const org = result.organization;
  const fromBranding = String(org.branding?.emailFromName || "").trim();
  if (fromBranding) return fromBranding;
  const app = String(org.branding?.appName || org.name || "").trim();
  return app || "PrepCorex";
}
