export const PLATFORM_DOCUMENT_SLUGS = ["msa", "terms", "privacy"] as const;
export type PlatformDocumentSlug = (typeof PLATFORM_DOCUMENT_SLUGS)[number];

export const PLATFORM_DOCUMENT_CONTENT_SCHEMA_VERSION = 3;

/** Max size for a partner-uploaded legal PDF (browser → Firebase Storage). */
export const ORG_LEGAL_PDF_MAX_BYTES = 25 * 1024 * 1024;

export type PlatformDocumentSection = {
  title: string;
  body: string;
};

export type PlatformDocumentControlRow = {
  field: string;
  value: string;
};

export type PlatformDocumentRevisionRow = {
  version: string;
  date: string;
  changes: string;
};

export type PlatformDocument = {
  slug: PlatformDocumentSlug;
  title: string;
  subtitle?: string;
  headerLine?: string;
  footerLine?: string;
  showDocumentControlHeading?: boolean;
  coverTitle?: string;
  coverSubtitle?: string;
  documentControl?: PlatformDocumentControlRow[];
  revisionHistory?: PlatformDocumentRevisionRow[];
  preamble?: string;
  intro?: string;
  tableOfContents?: string;
  sections: PlatformDocumentSection[];
  version: number;
  effectiveAt?: string;
  contentSchemaVersion?: number;
  updatedAt?: string;
  updatedBy?: string;
  updatedByName?: string;
  /** White-label partner org that owns this document (absent = PrepCorex master). */
  organizationId?: string;
  /** Legal / display name of the owning partner org (PDF headers, onboarding copy). */
  organizationName?: string;
  /** `pdf` = published from an uploaded PDF; `editor` = rich-text sections. */
  source?: "editor" | "pdf";
  pdfUrl?: string;
  pdfStoragePath?: string;
  pdfFileName?: string;
};

export type PlatformDocumentSummary = Pick<
  PlatformDocument,
  "slug" | "title" | "subtitle" | "version" | "updatedAt" | "source" | "pdfUrl" | "pdfFileName"
>;

export type PlatformDocumentVersionEntry = {
  version: number;
  effectiveAt?: string;
  updatedAt?: string;
  updatedByName?: string;
  isCurrent: boolean;
};

export const PLATFORM_DOCUMENT_LABELS: Record<
  PlatformDocumentSlug,
  { title: string; shortLabel: string }
> = {
  msa: {
    title: "Master Service Agreement (MSA)",
    shortLabel: "Master Service Agreement (MSA)",
  },
  terms: {
    title: "Terms of Service (Schedule A — Pricing & Commercial Terms)",
    shortLabel: "Terms of Service",
  },
  privacy: {
    title: "Privacy Policy (Schedule D — Privacy, Data Processing & Information Security)",
    shortLabel: "Privacy Policy",
  },
};

export function isPlatformDocumentSlug(value: string): value is PlatformDocumentSlug {
  return (PLATFORM_DOCUMENT_SLUGS as readonly string[]).includes(value);
}
