import type { NextRequest } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireAdmin, verifyBearerToken } from "@/lib/api-admin-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { assertCanManageOrganization } from "@/lib/organization-access-server";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";

export type PlatformDocumentScope =
  | { ok: true; organizationId: string | null }
  | { ok: false; status: number; error: string };

/**
 * Which legal-document set applies to this request?
 *
 * 1. `?organizationId=` (editor) — only if the caller may manage that org.
 * 2. Partner host (their own domain) — that org's documents. No PrepCorex fallback.
 * 3. Master host (prepcorex.com, localhost, *.vercel.app) — signed-in partner users
 *    still get their own org's documents; everyone else gets PrepCorex master docs.
 *
 * `organizationId: null` means PrepCorex master (`platformDocuments`).
 */
export async function resolvePlatformDocumentScope(
  request: NextRequest,
  explicitOrganizationId?: string | null
): Promise<PlatformDocumentScope> {
  const explicit = String(
    explicitOrganizationId ?? request.nextUrl.searchParams.get("organizationId") ?? ""
  ).trim();

  if (explicit && explicit !== MASTER_ORGANIZATION_ID) {
    const decoded = await verifyBearerToken(request);
    const access = await assertCanManageOrganization(decoded?.uid, explicit);
    if (!access.ok) return { ok: false, status: access.status, error: access.error };
    return { ok: true, organizationId: explicit };
  }

  const hostResult = await resolveOrganizationForHost(readAppHostFromHeaders(request.headers));
  if (!hostResult.ok) {
    return {
      ok: false,
      status: 404,
      error: "Organization unavailable for this domain.",
    };
  }
  if (!hostResult.organization.isMaster) {
    return { ok: true, organizationId: hostResult.organization.id };
  }

  // Master / preview host: partner users still see their own org's documents.
  const decoded = await verifyBearerToken(request);
  if (decoded?.uid) {
    const snap = await adminDb().collection("users").doc(decoded.uid).get();
    const userOrg = String(snap.data()?.organizationId || "").trim();
    if (userOrg && userOrg !== MASTER_ORGANIZATION_ID) {
      return { ok: true, organizationId: userOrg };
    }
  }
  return { ok: true, organizationId: null };
}

export type PlatformDocumentWriteAuth =
  | { ok: true; uid: string; name: string }
  | { ok: false; status: number; error: string };

/** Master docs: PrepCorex admin. Partner docs: org owner/admin/staff or platform admin. */
export async function authorizePlatformDocumentWrite(
  request: NextRequest,
  organizationId: string | null
): Promise<PlatformDocumentWriteAuth> {
  if (!organizationId) {
    const auth = await requireAdmin(request);
    if (!auth.ok) return { ok: false, status: auth.status, error: auth.error };
    return { ok: true, uid: auth.uid, name: auth.name };
  }

  const decoded = await verifyBearerToken(request);
  const access = await assertCanManageOrganization(decoded?.uid, organizationId);
  if (!access.ok) return { ok: false, status: access.status, error: access.error };
  const snap = await adminDb().collection("users").doc(access.uid).get();
  const data = snap.data() || {};
  return {
    ok: true,
    uid: access.uid,
    name: String(data.name || data.email || decoded?.email || "Partner admin"),
  };
}
