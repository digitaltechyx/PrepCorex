import { adminDb } from "@/lib/firebase-admin";
import {
  MASTER_ORGANIZATION_ID,
  ORGANIZATIONS_COLLECTION,
} from "@/lib/organization-constants";
import { isMasterAppHost, normalizeAppHost } from "@/lib/organization-host";
import type { OrganizationBranding, OrganizationModel, OrganizationStatus } from "@/types";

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
  host: string;
};

const CACHE_TTL_MS = 5 * 60 * 1000;
const hostCache = new Map<string, { at: number; value: ResolvedOrganization }>();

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
    isMaster: Boolean(data.isMaster) || id === MASTER_ORGANIZATION_ID,
    branding: brandingRaw
      ? {
          appName: brandingRaw.appName ? String(brandingRaw.appName) : null,
          logoUrl: brandingRaw.logoUrl ? String(brandingRaw.logoUrl) : null,
          faviconUrl: brandingRaw.faviconUrl ? String(brandingRaw.faviconUrl) : null,
          primaryColor: brandingRaw.primaryColor ? String(brandingRaw.primaryColor) : null,
          emailFromName: brandingRaw.emailFromName ? String(brandingRaw.emailFromName) : null,
          loginTagline: brandingRaw.loginTagline ? String(brandingRaw.loginTagline) : null,
          supportEmail: brandingRaw.supportEmail ? String(brandingRaw.supportEmail) : null,
        }
      : null,
    warehouseOpsEnabled: Boolean(pack?.warehouseOpsEnabled),
    host,
  };
}

/**
 * Resolve organization from request host.
 * Cached 5 minutes per host to avoid Firestore reads on every page/API hit.
 */
export async function resolveOrganizationForHost(
  rawHost: string | null | undefined
): Promise<ResolvedOrganization> {
  const host = normalizeAppHost(rawHost);
  if (!host || isMasterAppHost(host)) {
    return masterResolved(host || "prepcorex.com");
  }

  const cached = hostCache.get(host);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.value;
  }

  try {
    const snap = await adminDb()
      .collection(ORGANIZATIONS_COLLECTION)
      .where("primaryDomain", "==", host)
      .limit(1)
      .get();

    if (!snap.empty) {
      const doc = snap.docs[0]!;
      const value = mapDoc(doc.id, doc.data(), host);
      hostCache.set(host, { at: Date.now(), value });
      return value;
    }

    // Also try with www. stored form
    const wwwSnap = await adminDb()
      .collection(ORGANIZATIONS_COLLECTION)
      .where("primaryDomain", "==", `www.${host}`)
      .limit(1)
      .get();
    if (!wwwSnap.empty) {
      const doc = wwwSnap.docs[0]!;
      const value = mapDoc(doc.id, doc.data(), host);
      hostCache.set(host, { at: Date.now(), value });
      return value;
    }
  } catch (e) {
    console.error("[organization-resolve] host lookup failed", host, e);
  }

  // Unknown partner host → still return master so the app boots; Phase 2.1 can hard-block.
  const fallback = masterResolved(host);
  hostCache.set(host, { at: Date.now(), value: fallback });
  return fallback;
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
  const org = await resolveOrganizationForHost(rawHost);
  const fromBranding = String(org.branding?.emailFromName || "").trim();
  if (fromBranding) return fromBranding;
  const app = String(org.branding?.appName || org.name || "").trim();
  return app || "PrepCorex";
}
