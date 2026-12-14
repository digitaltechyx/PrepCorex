import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { ORGANIZATIONS_COLLECTION } from "@/lib/organization-constants";
import { resolveUploadedOrgLegalPdf } from "@/lib/organization-assets-server";
import { withResolvedDocumentMetadata } from "@/lib/platform-document-control";
import type {
  PlatformDocument,
  PlatformDocumentSlug,
  PlatformDocumentSummary,
  PlatformDocumentVersionEntry,
} from "@/lib/platform-documents-types";
import {
  PLATFORM_DOCUMENT_CONTENT_SCHEMA_VERSION,
  PLATFORM_DOCUMENT_LABELS,
  PLATFORM_DOCUMENT_SLUGS,
} from "@/lib/platform-documents-types";

/**
 * White-label partner legal documents (MSA / Terms / Privacy).
 * Stored at organizations/{orgId}/legalDocuments/{slug} (+ /versions/{n}).
 * Never falls back to the PrepCorex master `platformDocuments` collection.
 */
const SUBCOLLECTION = "legalDocuments";

function orgRef(organizationId: string) {
  return adminDb().collection(ORGANIZATIONS_COLLECTION).doc(organizationId);
}

function docsCol(organizationId: string) {
  return orgRef(organizationId).collection(SUBCOLLECTION);
}

function toIso(value: unknown): string | undefined {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (typeof value === "string") return value;
  return undefined;
}

export async function getOrgDisplayName(organizationId: string): Promise<string> {
  const snap = await orgRef(organizationId).get();
  const data = snap.data() || {};
  return String(data.name || data.branding?.appName || organizationId).trim();
}

function defaultTitle(slug: PlatformDocumentSlug, orgName: string): string {
  const label = PLATFORM_DOCUMENT_LABELS[slug].shortLabel;
  return `${orgName} — ${label}`;
}

/** Empty (unpublished) starting point shown in the editor for a partner. */
export function blankOrgLegalDocument(
  organizationId: string,
  orgName: string,
  slug: PlatformDocumentSlug
): PlatformDocument {
  const label = PLATFORM_DOCUMENT_LABELS[slug].shortLabel;
  const now = new Date().toISOString();
  return withResolvedDocumentMetadata({
    slug,
    title: defaultTitle(slug, orgName),
    headerLine: `${orgName} | ${label}`,
    footerLine: orgName,
    sections: [{ title: "Section 1", body: "" }],
    version: 1,
    effectiveAt: now,
    contentSchemaVersion: PLATFORM_DOCUMENT_CONTENT_SCHEMA_VERSION,
    updatedAt: now,
    organizationId,
    organizationName: orgName,
    source: "editor",
  });
}

function mapOrgDoc(
  organizationId: string,
  orgName: string,
  slug: PlatformDocumentSlug,
  data: FirebaseFirestore.DocumentData
): PlatformDocument {
  const updatedAt = toIso(data.updatedAt);
  const effectiveAt = toIso(data.effectiveAt) || updatedAt;
  const label = PLATFORM_DOCUMENT_LABELS[slug].shortLabel;
  return withResolvedDocumentMetadata({
    slug,
    title: String(data.title || defaultTitle(slug, orgName)),
    subtitle: data.subtitle ? String(data.subtitle) : undefined,
    headerLine: data.headerLine ? String(data.headerLine) : `${orgName} | ${label}`,
    footerLine: data.footerLine ? String(data.footerLine) : orgName,
    sections: Array.isArray(data.sections)
      ? data.sections.map((s: { title?: string; body?: string }) => ({
          title: String(s.title || ""),
          body: String(s.body || ""),
        }))
      : [],
    version: Number(data.version) || 1,
    effectiveAt,
    contentSchemaVersion: Number(data.contentSchemaVersion) || PLATFORM_DOCUMENT_CONTENT_SCHEMA_VERSION,
    updatedAt,
    updatedBy: data.updatedBy ? String(data.updatedBy) : undefined,
    updatedByName: data.updatedByName ? String(data.updatedByName) : undefined,
    organizationId,
    organizationName: orgName,
    source: data.source === "pdf" ? "pdf" : "editor",
    pdfUrl: data.pdfUrl ? String(data.pdfUrl) : undefined,
    pdfStoragePath: data.pdfStoragePath ? String(data.pdfStoragePath) : undefined,
    pdfFileName: data.pdfFileName ? String(data.pdfFileName) : undefined,
  });
}

/** Published doc, or a blank placeholder with `configured: false`. */
export async function getOrgLegalDocument(
  organizationId: string,
  slug: PlatformDocumentSlug
): Promise<{ document: PlatformDocument; configured: boolean }> {
  const orgName = await getOrgDisplayName(organizationId);
  const snap = await docsCol(organizationId).doc(slug).get();
  if (!snap.exists) {
    return { document: blankOrgLegalDocument(organizationId, orgName, slug), configured: false };
  }
  return { document: mapOrgDoc(organizationId, orgName, slug, snap.data()!), configured: true };
}

/** Published docs only (one collection read, max 3 docs). */
export async function listOrgLegalDocumentSummaries(
  organizationId: string
): Promise<PlatformDocumentSummary[]> {
  const orgName = await getOrgDisplayName(organizationId);
  const snap = await docsCol(organizationId).get();
  const out: PlatformDocumentSummary[] = [];
  for (const slug of PLATFORM_DOCUMENT_SLUGS) {
    const d = snap.docs.find((x: { id: string }) => x.id === slug);
    if (!d) continue;
    const doc = mapOrgDoc(organizationId, orgName, slug, d.data());
    out.push({
      slug,
      title: doc.title,
      subtitle: doc.subtitle,
      version: doc.version,
      updatedAt: doc.updatedAt,
      source: doc.source,
      pdfUrl: doc.pdfUrl,
      pdfFileName: doc.pdfFileName,
    });
  }
  return out;
}

export async function getOrgLegalConfiguredSlugs(
  organizationId: string
): Promise<Record<PlatformDocumentSlug, boolean>> {
  const snap = await docsCol(organizationId).get();
  const ids = new Set<string>(snap.docs.map((d: { id: string }) => d.id));
  return {
    msa: ids.has("msa"),
    terms: ids.has("terms"),
    privacy: ids.has("privacy"),
  };
}

export async function listOrgLegalDocumentVersions(
  organizationId: string,
  slug: PlatformDocumentSlug
): Promise<PlatformDocumentVersionEntry[]> {
  const { document: current, configured } = await getOrgLegalDocument(organizationId, slug);
  if (!configured) return [];
  const snap = await docsCol(organizationId).doc(slug).collection("versions").get();
  const archived = snap.docs
    .map((d: { id: string; data: () => Record<string, any> }) => {
      const data = d.data();
      return {
        version: Number(data.version) || Number(d.id) || 1,
        effectiveAt: toIso(data.effectiveAt) || toIso(data.updatedAt),
        updatedAt: toIso(data.updatedAt),
        updatedByName: data.updatedByName ? String(data.updatedByName) : undefined,
        isCurrent: false,
      };
    })
    .filter((e: { version: number }) => e.version !== current.version);
  return [
    {
      version: current.version,
      effectiveAt: current.effectiveAt || current.updatedAt,
      updatedAt: current.updatedAt,
      updatedByName: current.updatedByName,
      isCurrent: true,
    },
    ...archived,
  ].sort((a, b) => b.version - a.version);
}

export async function getOrgLegalDocumentByVersion(
  organizationId: string,
  slug: PlatformDocumentSlug,
  version?: number | null
): Promise<{ document: PlatformDocument; configured: boolean }> {
  const current = await getOrgLegalDocument(organizationId, slug);
  if (!current.configured || !version || version === current.document.version) return current;
  const orgName = await getOrgDisplayName(organizationId);
  const snap = await docsCol(organizationId)
    .doc(slug)
    .collection("versions")
    .doc(String(version))
    .get();
  if (!snap.exists) throw new Error(`Document version ${version} not found.`);
  return { document: mapOrgDoc(organizationId, orgName, slug, snap.data()!), configured: true };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export type SaveOrgLegalDocumentInput = {
  title?: string;
  subtitle?: string;
  sections?: { title: string; body: string }[];
  /** Optional — defaults to current + 1 (or 1 for the first publish). */
  version?: number;
  /** Publish from a PDF already uploaded to Firebase Storage by the browser. */
  pdf?: { storagePath: string; fileName?: string };
};

/**
 * Publish a new live version (editor sections or uploaded PDF).
 * The previous live version is archived under `versions/{n}`.
 */
export async function saveOrgLegalDocument(
  organizationId: string,
  slug: PlatformDocumentSlug,
  input: SaveOrgLegalDocumentInput,
  actor: { uid: string; name?: string }
): Promise<PlatformDocument> {
  const orgName = await getOrgDisplayName(organizationId);
  const ref = docsCol(organizationId).doc(slug);
  const existingSnap = await ref.get();
  const existing = existingSnap.exists
    ? mapOrgDoc(organizationId, orgName, slug, existingSnap.data()!)
    : null;

  const nextVersion =
    input.version != null && Number.isFinite(input.version) && input.version > 0
      ? input.version
      : (existing?.version ?? 0) + 1;

  if (existing) {
    if (nextVersion === existing.version) {
      throw new Error(
        `Version ${nextVersion} is already the current live version. Enter a different version number.`
      );
    }
    const archiveSnap = await ref.collection("versions").doc(String(nextVersion)).get();
    if (archiveSnap.exists) {
      throw new Error(
        `Version ${nextVersion} already exists in the archive. Choose a different version number.`
      );
    }
  }

  const label = PLATFORM_DOCUMENT_LABELS[slug].shortLabel;
  const title = String(input.title || "").trim() || existing?.title || defaultTitle(slug, orgName);
  let sections = (input.sections || [])
    .map((s) => ({ title: String(s.title || "").trim(), body: String(s.body || "").trim() }))
    .filter((s) => s.title || s.body);

  const payload: Record<string, unknown> = {
    slug,
    organizationId,
    title,
    subtitle: input.subtitle?.trim() || null,
    headerLine: `${orgName} | ${label}`,
    footerLine: orgName,
    version: nextVersion,
    contentSchemaVersion: PLATFORM_DOCUMENT_CONTENT_SCHEMA_VERSION,
    updatedAt: FieldValue.serverTimestamp(),
    effectiveAt: FieldValue.serverTimestamp(),
    updatedBy: actor.uid,
    updatedByName: actor.name || "Partner admin",
  };

  if (input.pdf) {
    const resolved = await resolveUploadedOrgLegalPdf({
      organizationId,
      slug,
      storagePath: input.pdf.storagePath,
    });
    const fileName = String(input.pdf.fileName || "").trim() || `${label}.pdf`;
    // Editable stub record so the partner can replace it with rich text later.
    sections = [
      {
        title: label,
        body: `<p>This ${escapeHtml(label)} is published as a PDF: <a href="${escapeHtml(
          resolved.url
        )}" target="_blank" rel="noopener noreferrer">${escapeHtml(fileName)}</a></p>`,
      },
    ];
    payload.source = "pdf";
    payload.pdfUrl = resolved.url;
    payload.pdfStoragePath = resolved.storagePath;
    payload.pdfFileName = fileName;
    payload.pdfSizeBytes = resolved.sizeBytes;
  } else {
    if (sections.length === 0) {
      throw new Error("At least one section is required.");
    }
    payload.source = "editor";
    payload.pdfUrl = FieldValue.delete();
    payload.pdfStoragePath = FieldValue.delete();
    payload.pdfFileName = FieldValue.delete();
    payload.pdfSizeBytes = FieldValue.delete();
  }
  payload.sections = sections;

  if (existing) {
    await ref.collection("versions").doc(String(existing.version)).set({
      ...JSON.parse(JSON.stringify(existing)),
      archivedAt: FieldValue.serverTimestamp(),
      archivedBy: actor.uid,
    });
  }
  await ref.set(payload, { merge: true });

  const updated = await ref.get();
  return mapOrgDoc(organizationId, orgName, slug, updated.data()!);
}

export async function deleteOrgLegalDocumentVersion(
  organizationId: string,
  slug: PlatformDocumentSlug,
  version: number
): Promise<void> {
  const { document: current } = await getOrgLegalDocument(organizationId, slug);
  if (version === current.version) {
    throw new Error("Cannot delete the current live version.");
  }
  const ref = docsCol(organizationId).doc(slug).collection("versions").doc(String(version));
  const snap = await ref.get();
  if (!snap.exists) throw new Error(`Archived version ${version} not found.`);
  await ref.delete();
}
