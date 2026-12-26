import type {
  PlatformDocument,
  PlatformDocumentSlug,
  PlatformDocumentSummary,
} from "@/lib/platform-documents-types";

export const WHITE_LABEL_PARTNER_DOCUMENT_SLUGS = ["msa", "terms", "privacy"] as const;
export type WhiteLabelPartnerDocumentSlug = PlatformDocumentSlug;

export const WHITE_LABEL_PARTNER_DOCUMENTS_COLLECTION = "whiteLabelPartnerDocuments";
export const WHITE_LABEL_PARTNER_APPLICATIONS_COLLECTION = "whiteLabelPartnerApplications";

export const WHITE_LABEL_PARTNER_DOCUMENT_LABELS: Record<
  WhiteLabelPartnerDocumentSlug,
  { title: string; shortLabel: string }
> = {
  msa: {
    title: "White-Label Partner Master Service Agreement",
    shortLabel: "Partner MSA",
  },
  terms: {
    title: "White-Label Partner Terms of Service",
    shortLabel: "Partner Terms",
  },
  privacy: {
    title: "White-Label Partner Privacy Policy",
    shortLabel: "Partner Privacy",
  },
};

export type WhiteLabelPartnerDocument = PlatformDocument & {
  audience: "white_label_partner";
};

export type WhiteLabelPartnerDocumentSummary = PlatformDocumentSummary & {
  configured: boolean;
};

export type WhiteLabelApplicationStatus =
  | "submitted"
  | "in_review"
  | "setup_created"
  | "declined";

export type WhiteLabelApplicationPublic = {
  id: string;
  status: WhiteLabelApplicationStatus;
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
  jobTitle: string;
  expectedMonthlyClients: string;
  requestedDomain: string;
  brandName: string;
  loginEmail: string;
  setupNotes: string;
  signatureName: string;
  signedAt: string;
  acceptedDocuments: Array<{
    slug: WhiteLabelPartnerDocumentSlug;
    title: string;
    version: number;
  }>;
  submittedAt: string;
  reminderSentAt: string | null;
  reviewedAt: string | null;
  reviewedByName: string | null;
  adminNotes: string | null;
  organizationId: string | null;
  declineReason: string | null;
};

/** Admin review payload. Password is decrypted only for platform admin review. */
export type WhiteLabelApplicationAdmin = WhiteLabelApplicationPublic & {
  loginPassword: string | null;
  hasLoginPassword: boolean;
};

export function isWhiteLabelPartnerDocumentSlug(
  value: string
): value is WhiteLabelPartnerDocumentSlug {
  return (WHITE_LABEL_PARTNER_DOCUMENT_SLUGS as readonly string[]).includes(value);
}

export const PARTNER_DOMAIN_EXAMPLE = "yourbrand.com";

export function normalizePartnerDomain(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "")
    .replace(/^www\./, "");
}

export function isValidPartnerDomain(raw: string): boolean {
  const host = normalizePartnerDomain(raw);
  if (!host || host.length > 253 || host.includes("..") || host.includes(" ")) return false;
  return /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(host);
}

export function isValidPartnerEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || "").trim());
}

export function partnerPasswordChecks(password: string) {
  return {
    length: password.length >= 10,
    uppercase: /[A-Z]/.test(password),
    lowercase: /[a-z]/.test(password),
    number: /\d/.test(password),
    symbol: /[^A-Za-z0-9]/.test(password),
  };
}

export function isComplexPartnerPassword(password: string): boolean {
  const checks = partnerPasswordChecks(password);
  return checks.length && checks.uppercase && checks.lowercase && checks.number && checks.symbol;
}
