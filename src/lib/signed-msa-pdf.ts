import { PDFDocument } from "pdf-lib";
import type { PlatformDocument } from "@/lib/platform-documents-types";
import {
  generatePlatformDocumentPDF,
  generateSignedMsaAcceptancePagePDF,
  type SignedMsaAcceptanceData,
} from "@/lib/platform-document-pdf";
import type { MSAExportData } from "@/lib/msa-pdf-generator";
import type { UserProfile } from "@/types";

export function createMsaDocumentSnapshot(doc: PlatformDocument): PlatformDocument {
  return JSON.parse(JSON.stringify(doc)) as PlatformDocument;
}

export function toSignedMsaAcceptance(data: MSAExportData): SignedMsaAcceptanceData {
  return {
    effectiveDate: data.effectiveDate,
    clientDetails: data.clientDetails,
    acceptedAt: data.acceptedAt,
  };
}

function isUploadedMsaPdf(doc: PlatformDocument): boolean {
  return Boolean(String(doc.pdfUrl || "").trim());
}

async function authHeaders(): Promise<Record<string, string> | undefined> {
  try {
    const { auth } = await import("@/lib/firebase");
    const token = await auth.currentUser?.getIdToken();
    if (token) return { Authorization: `Bearer ${token}` };
  } catch {
    // anonymous fallback
  }
  return undefined;
}

async function fetchUploadedMsaPdfBytes(doc: PlatformDocument): Promise<ArrayBuffer> {
  const pdfUrl = String(doc.pdfUrl || "").trim();
  if (pdfUrl) {
    try {
      const direct = await fetch(pdfUrl);
      if (direct.ok) return await direct.arrayBuffer();
    } catch {
      // Storage CORS can block a direct browser fetch; use the same-origin PDF route.
    }
  }

  const params = new URLSearchParams({ mode: "bytes" });
  if (doc.version) params.set("version", String(doc.version));
  if (doc.organizationId) params.set("organizationId", doc.organizationId);
  const res = await fetch(`/api/platform-documents/msa/pdf?${params.toString()}`, {
    headers: await authHeaders(),
  });
  if (!res.ok) {
    throw new Error("Could not load the uploaded MSA PDF for signing.");
  }
  return await res.arrayBuffer();
}

async function appendAcceptanceToUploadedMsaPdf(
  originalBytes: ArrayBuffer,
  doc: PlatformDocument,
  acceptance: SignedMsaAcceptanceData
): Promise<Blob> {
  const acceptanceBlob = await generateSignedMsaAcceptancePagePDF(doc, acceptance);
  const merged = await PDFDocument.create();
  const original = await PDFDocument.load(originalBytes, { ignoreEncryption: true });
  const acceptancePdf = await PDFDocument.load(await acceptanceBlob.arrayBuffer());

  const originalPages = await merged.copyPages(original, original.getPageIndices());
  originalPages.forEach((page) => merged.addPage(page));
  const acceptancePages = await merged.copyPages(acceptancePdf, acceptancePdf.getPageIndices());
  acceptancePages.forEach((page) => merged.addPage(page));

  const bytes = await merged.save();
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type: "application/pdf" });
}

export async function generateSignedMsaPdf(
  platformDoc: PlatformDocument,
  exportData: MSAExportData
): Promise<Blob> {
  const acceptance = toSignedMsaAcceptance(exportData);
  if (isUploadedMsaPdf(platformDoc)) {
    const originalBytes = await fetchUploadedMsaPdfBytes(platformDoc);
    return appendAcceptanceToUploadedMsaPdf(originalBytes, platformDoc, acceptance);
  }
  return generatePlatformDocumentPDF(platformDoc, {
    signedMsaAcceptance: acceptance,
  });
}

/** Use frozen snapshot from activation, or fetch current platform MSA as fallback. */
export async function resolveSignedMsaDocument(
  profile: Pick<UserProfile, "msaDocumentSnapshot" | "msaAcceptance">
): Promise<PlatformDocument> {
  if (profile.msaDocumentSnapshot) {
    return profile.msaDocumentSnapshot;
  }

  // Bearer token (when signed in) makes the server pick the user's own partner org's MSA
  // on localhost / preview hosts; partner domains resolve by host.
  const res = await fetch("/api/platform-documents/msa", { headers: await authHeaders() });
  const data = await res.json();
  if (!res.ok || !data.document || data.configured === false) {
    throw new Error("Could not load MSA document for PDF export.");
  }
  return data.document as PlatformDocument;
}

export async function generateSignedMsaPdfForUser(
  profile: UserProfile,
  exportData: MSAExportData
): Promise<Blob> {
  const platformDoc = await resolveSignedMsaDocument(profile);
  return generateSignedMsaPdf(platformDoc, exportData);
}
