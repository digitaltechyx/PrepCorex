import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { ORGANIZATIONS_COLLECTION } from "@/lib/organization-constants";
import { decryptPartnerSecret, encryptPartnerSecret, hashApplyIp } from "@/lib/white-label-partner-crypto";
import { listWhiteLabelPartnerDocuments } from "@/lib/white-label-partner-documents-server";
import {
  sendWhiteLabelApplicationAdminEmail,
  sendWhiteLabelSetupReminderEmail,
  sendWhiteLabelWelcomeEmail,
} from "@/lib/white-label-partner-email";
import {
  WHITE_LABEL_PARTNER_APPLICATIONS_COLLECTION,
  isComplexPartnerPassword,
  isValidPartnerDomain,
  normalizePartnerDomain,
  PARTNER_DOMAIN_EXAMPLE,
  type WhiteLabelApplicationAdmin,
  type WhiteLabelApplicationPublic,
  type WhiteLabelApplicationStatus,
  type WhiteLabelPartnerDocumentSlug,
} from "@/lib/white-label-partner-types";

const RATE_COLLECTION = "whiteLabelPartnerApplyRate";
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX = 5;
const REMINDER_AFTER_MS = 24 * 60 * 60 * 1000;

function toIso(value: unknown): string | null {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === "string" && value.trim()) return value;
  return null;
}

function asStatus(value: unknown): WhiteLabelApplicationStatus {
  const v = String(value || "");
  if (v === "in_review" || v === "setup_created" || v === "declined") return v;
  return "submitted";
}

export function mapApplicationPublic(
  id: string,
  data: FirebaseFirestore.DocumentData
): WhiteLabelApplicationPublic {
  return {
    id,
    status: asStatus(data.status),
    legalName: String(data.legalName || ""),
    email: String(data.email || ""),
    contactNumber: String(data.contactNumber || ""),
    businessName: String(data.businessName || ""),
    businessAddress: String(data.businessAddress || ""),
    city: String(data.city || ""),
    state: String(data.state || ""),
    zipCode: String(data.zipCode || ""),
    businessTaxId: String(data.businessTaxId || ""),
    country: String(data.country || ""),
    website: String(data.website || ""),
    jobTitle: String(data.jobTitle || ""),
    expectedMonthlyClients: String(data.expectedMonthlyClients || ""),
    requestedDomain: String(data.requestedDomain || ""),
    brandName: String(data.brandName || ""),
    loginEmail: String(data.loginEmail || ""),
    setupNotes: String(data.setupNotes || ""),
    signatureName: String(data.signatureName || ""),
    signedAt: toIso(data.signedAt) || toIso(data.submittedAt) || "",
    acceptedDocuments: Array.isArray(data.acceptedDocuments)
      ? data.acceptedDocuments.map((row: { slug?: string; title?: string; version?: number }) => ({
          slug: (row.slug === "terms" || row.slug === "privacy" ? row.slug : "msa") as WhiteLabelPartnerDocumentSlug,
          title: String(row.title || ""),
          version: Number(row.version) || 1,
        }))
      : [],
    submittedAt: toIso(data.submittedAt) || "",
    reminderSentAt: toIso(data.reminderSentAt),
    reviewedAt: toIso(data.reviewedAt),
    reviewedByName: data.reviewedByName ? String(data.reviewedByName) : null,
    adminNotes: data.adminNotes ? String(data.adminNotes) : null,
    organizationId: data.organizationId ? String(data.organizationId) : null,
    declineReason: data.declineReason ? String(data.declineReason) : null,
  };
}

function readStoredLoginPassword(data: FirebaseFirestore.DocumentData): string | null {
  const encrypted = String(data.loginPasswordEncrypted || "").trim();
  if (!encrypted) return null;
  try {
    return decryptPartnerSecret(encrypted);
  } catch {
    return null;
  }
}

export function mapApplicationAdmin(
  id: string,
  data: FirebaseFirestore.DocumentData
): WhiteLabelApplicationAdmin {
  const loginPassword = readStoredLoginPassword(data);
  return {
    ...mapApplicationPublic(id, data),
    loginPassword,
    hasLoginPassword: Boolean(loginPassword),
  };
}

async function assertApplyRateLimit(ip: string): Promise<void> {
  const id = hashApplyIp(ip || "unknown");
  const ref = adminDb().collection(RATE_COLLECTION).doc(id);
  const now = Date.now();
  await adminDb().runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.data() || {};
    const windowStart = Number(data.windowStartMs || 0);
    const count = Number(data.count || 0);
    if (!snap.exists || now - windowStart > RATE_WINDOW_MS) {
      tx.set(ref, { windowStartMs: now, count: 1, updatedAt: FieldValue.serverTimestamp() });
      return;
    }
    if (count >= RATE_MAX) {
      throw new Error("Too many applications from this network. Please try again later.");
    }
    tx.set(ref, { count: count + 1, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
}

export type WhiteLabelApplyInput = {
  legalName: string;
  email: string;
  contactNumber: string;
  businessName: string;
  businessAddress: string;
  city: string;
  state: string;
  zipCode: string;
  businessTaxId: string;
  country: string;
  website: string;
  jobTitle?: string;
  expectedMonthlyClients: string;
  requestedDomain: string;
  brandName: string;
  loginEmail: string;
  loginPassword: string;
  setupNotes: string;
  signatureName: string;
  acceptMsa: boolean;
  acceptTerms: boolean;
  acceptPrivacy: boolean;
  authorityConfirmed: boolean;
  honeypot?: string;
};

function requireText(value: string, label: string, min = 2): string {
  const text = String(value || "").trim();
  if (text.length < min) throw new Error(`${label} is required.`);
  return text;
}

function requireEmail(value: string, label: string): string {
  const email = String(value || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error(`${label} must be a valid email.`);
  return email;
}

export async function submitWhiteLabelApplication(
  input: WhiteLabelApplyInput,
  meta: { ip: string }
): Promise<WhiteLabelApplicationPublic> {
  if (String(input.honeypot || "").trim()) {
    throw new Error("Unable to submit this application.");
  }
  await assertApplyRateLimit(meta.ip);

  const legalName = requireText(input.legalName, "Full legal name");
  const email = requireEmail(input.email, "Email address");
  const contactNumber = requireText(input.contactNumber, "Contact number", 8);
  if (!contactNumber.startsWith("+") || contactNumber.replace(/\D/g, "").length < 8) {
    throw new Error("Enter a contact number with country code.");
  }
  const businessName = requireText(input.businessName, "Business name");
  const businessAddress = requireText(input.businessAddress, "Business address", 4);
  const city = requireText(input.city, "City");
  const state = requireText(input.state, "State or province");
  const zipCode = requireText(input.zipCode, "ZIP / postal code", 2);
  const country = requireText(input.country, "Country");
  const businessTaxId = requireText(input.businessTaxId, "Business tax ID (EIN Number)", 3);
  const requestedDomain = normalizePartnerDomain(String(input.requestedDomain || ""));
  if (!isValidPartnerDomain(requestedDomain)) {
    throw new Error(`Enter a valid requested domain, such as ${PARTNER_DOMAIN_EXAMPLE}.`);
  }
  const loginEmail = requireEmail(input.loginEmail, "Login email");
  const loginPassword = String(input.loginPassword || "");
  if (!isComplexPartnerPassword(loginPassword)) {
    throw new Error(
      "Login password must be at least 10 characters and include uppercase, lowercase, a number, and a symbol."
    );
  }
  const signatureName = requireText(input.signatureName, "Signature");
  if (!input.acceptMsa || !input.acceptTerms || !input.acceptPrivacy || !input.authorityConfirmed) {
    throw new Error("Please review and accept all partner agreements before submitting.");
  }

  const existing = await adminDb()
    .collection(WHITE_LABEL_PARTNER_APPLICATIONS_COLLECTION)
    .where("email", "==", email)
    .limit(8)
    .get();
  const blocking = existing.docs.find((doc) => {
    const status = asStatus(doc.data().status);
    return status === "submitted" || status === "in_review";
  });
  if (blocking) {
    throw new Error("An application from this email is already under review.");
  }

  const docs = await listWhiteLabelPartnerDocuments();
  const acceptedDocuments = docs.map(({ document }) => ({
    slug: document.slug,
    title: document.title,
    version: document.version,
  }));

  const ref = adminDb().collection(WHITE_LABEL_PARTNER_APPLICATIONS_COLLECTION).doc();
  const payload = {
    status: "submitted",
    legalName,
    email,
    contactNumber,
    businessName,
    businessAddress,
    city,
    state,
    zipCode,
    businessTaxId,
    country,
    website: String(input.website || "").trim(),
    jobTitle: "",
    expectedMonthlyClients: String(input.expectedMonthlyClients || "").trim(),
    requestedDomain,
    brandName: String(input.brandName || "").trim() || businessName,
    loginEmail,
    loginPasswordEncrypted: encryptPartnerSecret(loginPassword),
    setupNotes: String(input.setupNotes || "").trim(),
    signatureName,
    signedAt: FieldValue.serverTimestamp(),
    acceptedDocuments,
    submittedAt: FieldValue.serverTimestamp(),
    reminderDueAt: Timestamp.fromMillis(Date.now() + REMINDER_AFTER_MS),
    reminderSentAt: null,
    createdIpHash: hashApplyIp(meta.ip || "unknown"),
  };
  await ref.set(payload);

  const publicRow = mapApplicationPublic(ref.id, {
    ...payload,
    submittedAt: new Date().toISOString(),
    signedAt: new Date().toISOString(),
  });

  await Promise.allSettled([
    sendWhiteLabelApplicationAdminEmail(publicRow),
    sendWhiteLabelWelcomeEmail(publicRow),
  ]);

  return publicRow;
}

export async function listWhiteLabelApplications(): Promise<WhiteLabelApplicationPublic[]> {
  const snap = await adminDb()
    .collection(WHITE_LABEL_PARTNER_APPLICATIONS_COLLECTION)
    .orderBy("submittedAt", "desc")
    .limit(100)
    .get();
  return snap.docs.map((doc) => mapApplicationPublic(doc.id, doc.data() || {}));
}

export async function getWhiteLabelApplication(
  id: string
): Promise<WhiteLabelApplicationPublic | null> {
  const snap = await adminDb().collection(WHITE_LABEL_PARTNER_APPLICATIONS_COLLECTION).doc(id).get();
  if (!snap.exists) return null;
  return mapApplicationPublic(snap.id, snap.data() || {});
}

export async function getWhiteLabelApplicationAdmin(
  id: string
): Promise<WhiteLabelApplicationAdmin | null> {
  const snap = await adminDb().collection(WHITE_LABEL_PARTNER_APPLICATIONS_COLLECTION).doc(id).get();
  if (!snap.exists) return null;
  return mapApplicationAdmin(snap.id, snap.data() || {});
}

export async function updateWhiteLabelApplication(
  id: string,
  patch: {
    status?: WhiteLabelApplicationStatus;
    adminNotes?: string;
    declineReason?: string;
  },
  actor: { uid: string; name: string }
): Promise<WhiteLabelApplicationPublic> {
  const ref = adminDb().collection(WHITE_LABEL_PARTNER_APPLICATIONS_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Application not found.");
  const next: Record<string, unknown> = {
    updatedAt: FieldValue.serverTimestamp(),
    reviewedAt: FieldValue.serverTimestamp(),
    reviewedBy: actor.uid,
    reviewedByName: actor.name,
  };
  if (patch.status) next.status = patch.status;
  if (patch.adminNotes != null) next.adminNotes = String(patch.adminNotes).trim();
  if (patch.declineReason != null) next.declineReason = String(patch.declineReason).trim();
  await ref.set(next, { merge: true });
  const updated = await getWhiteLabelApplication(id);
  if (!updated) throw new Error("Application not found.");
  return updated;
}

export async function processWhiteLabelSetupReminders(): Promise<{ sent: number; skipped: number }> {
  const snap = await adminDb()
    .collection(WHITE_LABEL_PARTNER_APPLICATIONS_COLLECTION)
    .orderBy("submittedAt", "desc")
    .limit(100)
    .get();
  const now = Date.now();
  let sent = 0;
  let skipped = 0;
  for (const doc of snap.docs) {
    const data = doc.data() || {};
    const status = asStatus(data.status);
    if (status === "setup_created" || status === "declined" || data.reminderSentAt) {
      skipped += 1;
      continue;
    }
    const submittedMs =
      data.submittedAt instanceof Timestamp
        ? data.submittedAt.toMillis()
        : Date.parse(String(data.submittedAt || "")) || 0;
    if (!submittedMs || now - submittedMs < REMINDER_AFTER_MS) {
      skipped += 1;
      continue;
    }
    const application = mapApplicationPublic(doc.id, data);
    try {
      await sendWhiteLabelSetupReminderEmail(application);
      await doc.ref.set(
        { reminderSentAt: FieldValue.serverTimestamp() },
        { merge: true }
      );
      sent += 1;
    } catch (error) {
      console.error("[white-label reminder]", doc.id, error);
      skipped += 1;
    }
  }
  return { sent, skipped };
}

/** Link an application to an organization after admin creates it. Does not create a user. */
export async function linkWhiteLabelApplicationToOrganization(
  id: string,
  organizationId: string,
  actor: { uid: string; name: string }
): Promise<WhiteLabelApplicationPublic> {
  const orgId = String(organizationId || "").trim();
  if (!orgId) throw new Error("Organization is required.");

  const ref = adminDb().collection(WHITE_LABEL_PARTNER_APPLICATIONS_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Application not found.");
  const data = snap.data() || {};
  const status = asStatus(data.status);
  if (status === "declined") throw new Error("This application was declined.");
  if (status === "setup_created" && data.organizationId && String(data.organizationId) !== orgId) {
    throw new Error("This application is already linked to another organization.");
  }

  const orgSnap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(orgId).get();
  if (!orgSnap.exists) throw new Error("Organization not found.");

  await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(orgId).set(
    {
      whiteLabelApplicationId: id,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  await ref.set(
    {
      status: "setup_created",
      organizationId: orgId,
      reviewedAt: FieldValue.serverTimestamp(),
      reviewedBy: actor.uid,
      reviewedByName: actor.name,
      setupCreatedAt: data.setupCreatedAt || FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  const updated = await getWhiteLabelApplication(id);
  if (!updated) throw new Error("Application not found after linking.");
  return updated;
}
