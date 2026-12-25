import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import {
  MASTER_ORGANIZATION_ID,
  ORGANIZATIONS_COLLECTION,
} from "@/lib/organization-constants";
import type { OrganizationFeaturePack, UserFeature } from "@/types";
import {
  clampFeaturesToPack,
  getPartnerOperatorFeaturesForPack,
  packCeilingFieldsForMember,
} from "@/lib/organization-feature-pack";
import { DEFAULT_PRICING_PROFILE_ID } from "@/lib/pricing-profiles";
import { buildUserUniqueFieldKeys } from "@/lib/user-unique-fields";
import { claimUserFieldUniques } from "@/lib/user-uniqueness-server";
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
  type WhiteLabelApplicationPublic,
  type WhiteLabelApplicationStatus,
  type WhiteLabelPartnerDocumentSlug,
} from "@/lib/white-label-partner-types";
import type { Organization } from "@/types";

const DEFAULT_PARTNER_CLIENT_FEATURES: UserFeature[] = [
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

function defaultPartnerFeaturePack(): OrganizationFeaturePack {
  return {
    allowedFeatures: [...DEFAULT_PARTNER_CLIENT_FEATURES],
    warehouseOpsEnabled: false,
  };
}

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

function slugifyOrgId(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || `org-${Date.now().toString(36)}`;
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

async function findDefaultWarehouseIdAdmin(): Promise<string | null> {
  try {
    const snap = await adminDb().collection("locations").limit(200).get();
    const rows = snap.docs.map((d) => {
      const data = d.data() || {};
      return {
        id: d.id,
        name: String(data.name ?? ""),
        active: data.active !== false,
        isDefaultInbound: data.isDefaultInbound === true,
      };
    });
    const active = rows.filter((r) => r.active);
    const flagged = active.find((r) => r.isDefaultInbound);
    if (flagged) return flagged.id;
    const nj02 = active.find((r) => /nj-?0?2/i.test(r.name));
    return nj02?.id || active[0]?.id || null;
  } catch {
    return null;
  }
}

async function generateClientIdAdmin(): Promise<string> {
  const CLIENT_ID_MIN = 10000;
  const CLIENT_ID_MAX = 99999;
  return adminDb().runTransaction(async (tx) => {
    const ref = adminDb().collection("system").doc("clientIdCounter");
    const snap = await tx.get(ref);
    const last = snap.exists ? Number(snap.data()?.lastUsed ?? CLIENT_ID_MIN - 1) : CLIENT_ID_MIN - 1;
    const next = (Number.isFinite(last) ? last : CLIENT_ID_MIN - 1) + 1;
    if (next > CLIENT_ID_MAX) throw new Error("Client ID range exhausted");
    tx.set(ref, { lastUsed: next }, { merge: true });
    return String(next);
  });
}

export async function createSetupFromWhiteLabelApplication(
  id: string,
  actor: { uid: string; name: string }
): Promise<{ application: WhiteLabelApplicationPublic; organizationId: string }> {
  const ref = adminDb().collection(WHITE_LABEL_PARTNER_APPLICATIONS_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Application not found.");
  const data = snap.data() || {};
  const status = asStatus(data.status);
  if (status === "declined") throw new Error("This application was declined.");
  if (status === "setup_created" && data.organizationId) {
    return {
      application: mapApplicationPublic(snap.id, data),
      organizationId: String(data.organizationId),
    };
  }

  const application = mapApplicationPublic(snap.id, data);
  const password = decryptPartnerSecret(String(data.loginPasswordEncrypted || ""));
  let orgId = slugifyOrgId(application.businessName);
  if (orgId === MASTER_ORGANIZATION_ID) orgId = `${orgId}-partner`;
  const existingOrg = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(orgId).get();
  if (existingOrg.exists) orgId = `${orgId}-${Date.now().toString(36).slice(-4)}`;

  const featurePack = defaultPartnerFeaturePack();
  await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(orgId)
    .set({
      name: application.businessName,
      model: "subscription",
      status: "draft",
      primaryDomain: application.requestedDomain || null,
      domainVerified: false,
      isMaster: false,
      branding: {
        appName: application.brandName || application.businessName,
        emailFromName: application.brandName || application.businessName,
        primaryColor: null,
        logoUrl: null,
        faviconUrl: null,
        supportEmail: application.email,
      },
      featurePack,
      ownerEmail: application.loginEmail,
      ownerUserId: null,
      notes: [
        `Created from white-label application ${application.id}.`,
        `Legal name: ${application.legalName}`,
        `Tax ID: ${application.businessTaxId}`,
        `Address: ${[application.businessAddress, application.city, application.state, application.zipCode, application.country].filter(Boolean).join(", ")}`,
        application.setupNotes ? `Applicant notes: ${application.setupNotes}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      whiteLabelApplicationId: application.id,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      createdBy: actor.uid,
    });

  let authUser;
  try {
    authUser = await adminAuth().createUser({
      email: application.loginEmail,
      password,
      displayName: application.legalName,
      emailVerified: true,
    });
  } catch (e: unknown) {
    const code =
      e && typeof e === "object" && "code" in e ? String((e as { code?: string }).code || "") : "";
    if (code === "auth/email-already-exists") {
      throw new Error("The requested login email already has an account. Ask the applicant for a different login email.");
    }
    throw e;
  }

  const orgSnap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(orgId).get();
  const org = { id: orgId, ...(orgSnap.data() || {}), isMaster: false } as Organization;
  const ceiling = packCeilingFieldsForMember(org, "org_owner");
  const operatorFeatures = getPartnerOperatorFeaturesForPack(org.featurePack);
  const packForClamp: OrganizationFeaturePack = {
    ...(org.featurePack || { allowedFeatures: [], warehouseOpsEnabled: false }),
    allowedFeatures: ceiling.organizationAllowedFeatures || org.featurePack?.allowedFeatures || [],
  };
  const features = clampFeaturesToPack(operatorFeatures, packForClamp, { isMaster: false }) as UserFeature[];
  const uniqueKeys = buildUserUniqueFieldKeys({
    companyName: application.businessName,
    ein: application.businessTaxId || "N/A",
    phone: application.contactNumber || "N/A",
  });
  const defaultWarehouseId = await findDefaultWarehouseIdAdmin();
  const clientId = await generateClientIdAdmin();

  const profile: Record<string, unknown> = {
    uid: authUser.uid,
    name: application.legalName,
    email: application.loginEmail,
    phone: application.contactNumber || null,
    companyName: application.businessName,
    ein: application.businessTaxId || "N/A",
    ...uniqueKeys,
    address: application.businessAddress,
    city: application.city || null,
    state: application.state || null,
    zipCode: application.zipCode || null,
    country: application.country || "USA",
    role: "user",
    roles: ["user"],
    features,
    status: "approved",
    emailVerificationRequired: false,
    pricingProfileId: DEFAULT_PRICING_PROFILE_ID,
    organizationId: orgId,
    organizationRole: "org_owner",
    ...ceiling,
    clientId,
    accountActivatedAt: FieldValue.serverTimestamp(),
    onboardingProfileCompletedAt: FieldValue.serverTimestamp(),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    createdBy: actor.uid,
  };
  if (defaultWarehouseId) profile.locations = [defaultWarehouseId];
  await adminDb().collection("users").doc(authUser.uid).set(profile);
  try {
    await claimUserFieldUniques(authUser.uid, {
      companyName: application.businessName,
      ein: application.businessTaxId || null,
      phone: application.contactNumber || null,
    });
  } catch {
    /* non-blocking */
  }

  await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(orgId).set(
    {
      ownerUserId: authUser.uid,
      ownerEmail: application.loginEmail,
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
      setupCreatedAt: FieldValue.serverTimestamp(),
      loginPasswordEncrypted: FieldValue.delete(),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  const updated = await getWhiteLabelApplication(id);
  if (!updated) throw new Error("Application not found after setup.");
  return { application: updated, organizationId: orgId };
}
