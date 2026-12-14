import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { MASTER_ORGANIZATION_ID, ORGANIZATIONS_COLLECTION } from "@/lib/organization-constants";
import { getOrgLegalConfiguredSlugs } from "@/lib/org-legal-documents-server";
import type { PlatformDocumentSlug } from "@/lib/platform-documents-types";

export type PartnerSetupStatus = {
  completed: boolean;
  completedAt: string | null;
  organizationName: string;
  requirements: {
    /** App name saved on the organization. */
    branding: boolean;
    /** SMTP enabled with host + password (optional — wizard allows skipping). */
    smtp: boolean;
    documents: Record<PlatformDocumentSlug, boolean>;
    documentsComplete: boolean;
  };
  /** Branding + all three legal documents are required to finish. */
  canComplete: boolean;
};

function toIso(value: unknown): string | null {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "seconds" in value) {
    return new Date(Number((value as { seconds: number }).seconds) * 1000).toISOString();
  }
  return null;
}

export async function getPartnerSetupStatus(organizationId: string): Promise<PartnerSetupStatus> {
  if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
    throw new Error("Invalid organization.");
  }
  const snap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(organizationId).get();
  if (!snap.exists) throw new Error("Organization not found.");
  const data = snap.data() || {};

  const smtp = data.connectors?.smtp;
  const smtpReady = Boolean(
    smtp?.enabled &&
      String(smtp?.host || "").trim() &&
      (smtp?.passwordEnc || smtp?.passwordEncrypted || smtp?.password)
  );
  const brandingReady = Boolean(String(data.branding?.appName || "").trim());
  const completedAt = toIso(data.partnerSetupCompletedAt);
  // Once setup is completed the three documents were required — skip the extra reads.
  const documents: Record<PlatformDocumentSlug, boolean> = completedAt
    ? { msa: true, terms: true, privacy: true }
    : await getOrgLegalConfiguredSlugs(organizationId);
  const documentsComplete = documents.msa && documents.terms && documents.privacy;

  return {
    completed: Boolean(completedAt),
    completedAt,
    organizationName: String(data.name || organizationId),
    requirements: {
      branding: brandingReady,
      smtp: smtpReady,
      documents,
      documentsComplete,
    },
    canComplete: brandingReady && documentsComplete,
  };
}

export async function completePartnerSetup(
  organizationId: string,
  actorUserId: string
): Promise<PartnerSetupStatus> {
  const status = await getPartnerSetupStatus(organizationId);
  if (!status.requirements.branding) {
    throw new Error("Save your branding (at least the app name) before finishing setup.");
  }
  if (!status.requirements.documentsComplete) {
    throw new Error(
      "Publish your Terms of Service, Privacy Policy, and Master Service Agreement before finishing setup."
    );
  }
  if (status.completed) return status;

  await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(organizationId)
    .set(
      {
        partnerSetupCompletedAt: FieldValue.serverTimestamp(),
        partnerSetupCompletedBy: actorUserId,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  return getPartnerSetupStatus(organizationId);
}
