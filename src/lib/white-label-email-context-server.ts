import { adminDb } from "@/lib/firebase-admin";
import { resolveAppDisplayName } from "@/lib/organization-branding";
import {
  isWhiteLabelOrganizationId,
  ORGANIZATIONS_COLLECTION,
} from "@/lib/organization-constants";

export type WhiteLabelEmailContext = {
  organizationId: string;
  brandName: string;
  loginUrl: string;
};

export async function resolveWhiteLabelEmailContext(
  organizationId: string | null | undefined
): Promise<WhiteLabelEmailContext | null> {
  const id = String(organizationId || "").trim();
  if (!isWhiteLabelOrganizationId(id)) return null;

  const snap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(id).get();
  if (!snap.exists) {
    return {
      organizationId: id,
      brandName: "Support",
      loginUrl: "/login",
    };
  }

  const org = snap.data() || {};
  const branding = (org.branding || null) as { appName?: string; emailFromName?: string } | null;
  const brandName =
    String(branding?.emailFromName || "").trim() ||
    resolveAppDisplayName(branding, String(org.name || id));
  const domain = String(org.primaryDomain || "")
    .trim()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  const loginUrl = domain ? `https://${domain}/login` : "/login";

  return { organizationId: id, brandName: brandName || "Support", loginUrl };
}

export async function resolveWhiteLabelOrganizationIdForEmail(
  email: string | null | undefined
): Promise<string | null> {
  const to = String(email || "")
    .trim()
    .toLowerCase();
  if (!to) return null;

  const snap = await adminDb().collection("users").where("email", "==", to).limit(1).get();
  const doc = snap.docs[0];
  if (!doc) {
    if (to !== String(email || "").trim()) return null;
    const raw = String(email || "").trim();
    if (!raw || raw === to) return null;
    const retry = await adminDb().collection("users").where("email", "==", raw).limit(1).get();
    const retryDoc = retry.docs[0];
    if (!retryDoc) return null;
    const orgId = String(retryDoc.data()?.organizationId || "").trim();
    return isWhiteLabelOrganizationId(orgId) ? orgId : null;
  }

  const orgId = String(doc.data()?.organizationId || "").trim();
  return isWhiteLabelOrganizationId(orgId) ? orgId : null;
}
