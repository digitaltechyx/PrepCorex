import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { withResolvedDocumentMetadata } from "@/lib/platform-document-control";
import { PLATFORM_DOCUMENT_CONTENT_SCHEMA_VERSION } from "@/lib/platform-documents-types";
import type { PlatformDocumentSection } from "@/lib/platform-documents-types";
import { getSeedWhiteLabelPartnerDocument } from "@/lib/white-label-partner-documents-seed";
import {
  WHITE_LABEL_PARTNER_DOCUMENTS_COLLECTION,
  WHITE_LABEL_PARTNER_DOCUMENT_SLUGS,
  type WhiteLabelPartnerDocument,
  type WhiteLabelPartnerDocumentSlug,
} from "@/lib/white-label-partner-types";

function toIso(value: unknown): string | undefined {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === "string" && value.trim()) return value;
  return undefined;
}

function mapDocument(
  slug: WhiteLabelPartnerDocumentSlug,
  data: FirebaseFirestore.DocumentData
): WhiteLabelPartnerDocument {
  return {
    slug,
    audience: "white_label_partner",
    title: String(data.title || ""),
    subtitle: data.subtitle ? String(data.subtitle) : undefined,
    headerLine: data.headerLine ? String(data.headerLine) : undefined,
    footerLine: data.footerLine ? String(data.footerLine) : undefined,
    showDocumentControlHeading:
      typeof data.showDocumentControlHeading === "boolean"
        ? data.showDocumentControlHeading
        : slug === "msa",
    sections: Array.isArray(data.sections)
      ? data.sections.map((s: { title?: string; body?: string }) => ({
          title: String(s.title || ""),
          body: String(s.body || ""),
        }))
      : [],
    version: Number(data.version) || 1,
    effectiveAt: toIso(data.effectiveAt) || toIso(data.updatedAt),
    contentSchemaVersion: Number(data.contentSchemaVersion) || 1,
    updatedAt: toIso(data.updatedAt),
    updatedBy: data.updatedBy ? String(data.updatedBy) : undefined,
    updatedByName: data.updatedByName ? String(data.updatedByName) : undefined,
    organizationName: "PrepCorex",
    documentControl: [
      { field: "Document", value: String(data.title || slug) },
      { field: "Version", value: String(Number(data.version) || 1) },
      { field: "Audience", value: "White-label partner applicants" },
      { field: "Approved By", value: "Prep Services FBA LLC" },
      { field: "Status", value: "Active" },
    ],
  };
}

export async function getWhiteLabelPartnerDocument(
  slug: WhiteLabelPartnerDocumentSlug
): Promise<{ document: WhiteLabelPartnerDocument; configured: boolean }> {
  const ref = adminDb().collection(WHITE_LABEL_PARTNER_DOCUMENTS_COLLECTION).doc(slug);
  const snap = await ref.get();
  if (!snap.exists) {
    return { document: getSeedWhiteLabelPartnerDocument(slug), configured: false };
  }
  return { document: mapDocument(slug, snap.data() || {}), configured: true };
}

export async function listWhiteLabelPartnerDocuments(): Promise<
  Array<{ document: WhiteLabelPartnerDocument; configured: boolean }>
> {
  return Promise.all(WHITE_LABEL_PARTNER_DOCUMENT_SLUGS.map((slug) => getWhiteLabelPartnerDocument(slug)));
}

export async function saveWhiteLabelPartnerDocument(
  slug: WhiteLabelPartnerDocumentSlug,
  input: {
    title: string;
    subtitle?: string;
    version: number;
    sections: PlatformDocumentSection[];
  },
  actor: { uid: string; name: string }
): Promise<WhiteLabelPartnerDocument> {
  const current = await getWhiteLabelPartnerDocument(slug);
  if (current.configured && input.version <= current.document.version) {
    throw new Error("Save a higher version number than the current live document.");
  }

  const payload = withResolvedDocumentMetadata({
    slug,
    title: input.title,
    subtitle: input.subtitle,
    sections: input.sections,
    version: input.version,
    contentSchemaVersion: PLATFORM_DOCUMENT_CONTENT_SCHEMA_VERSION,
    organizationName: "PrepCorex",
    headerLine: current.document.headerLine,
    footerLine: current.document.footerLine,
    showDocumentControlHeading: slug === "msa",
  });

  const ref = adminDb().collection(WHITE_LABEL_PARTNER_DOCUMENTS_COLLECTION).doc(slug);
  if (current.configured) {
    await ref.collection("versions").doc(String(current.document.version)).set({
      ...current.document,
      archivedAt: FieldValue.serverTimestamp(),
    });
  }

  await ref.set({
    ...payload,
    audience: "white_label_partner",
    updatedAt: FieldValue.serverTimestamp(),
    effectiveAt: FieldValue.serverTimestamp(),
    updatedBy: actor.uid,
    updatedByName: actor.name,
  });

  const saved = await getWhiteLabelPartnerDocument(slug);
  return saved.document;
}
