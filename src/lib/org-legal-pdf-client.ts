import {
  ORG_LEGAL_PDF_MAX_BYTES,
  type PlatformDocument,
  type PlatformDocumentSlug,
} from "@/lib/platform-documents-types";

export function validateLegalPdfFile(file: { size: number; type: string; name: string }): string | null {
  const isPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
  if (!isPdf) return "Only PDF files are allowed.";
  if (file.size <= 0) return "The selected file is empty.";
  if (file.size > ORG_LEGAL_PDF_MAX_BYTES) {
    return `PDF is too large (${(file.size / 1024 / 1024).toFixed(1)} MB). Max is 25 MB.`;
  }
  return null;
}

/**
 * Upload a PDF straight to Firebase Storage (organizations/{orgId}/legal/{slug}/…),
 * then ask the server to publish it as the org's live document (creates an editable record).
 */
export async function uploadOrgLegalPdf(input: {
  organizationId: string;
  slug: PlatformDocumentSlug;
  file: File;
  getToken: () => Promise<string>;
  onProgress?: (percent: number) => void;
}): Promise<PlatformDocument> {
  const problem = validateLegalPdfFile(input.file);
  if (problem) throw new Error(problem);

  const { ref, uploadBytesResumable } = await import("firebase/storage");
  const { storage } = await import("@/lib/firebase");

  const safeName = input.file.name.replace(/[^\w.\-()+ ]+/g, "_").replace(/\s+/g, "_").slice(0, 100);
  const storagePath = `organizations/${input.organizationId}/legal/${input.slug}/${Date.now()}_${safeName || "document.pdf"}`;
  const storageRef = ref(storage, storagePath);

  await new Promise<void>((resolve, reject) => {
    const task = uploadBytesResumable(storageRef, input.file, { contentType: "application/pdf" });
    task.on(
      "state_changed",
      (snap) => {
        if (snap.totalBytes > 0) {
          input.onProgress?.(Math.round((snap.bytesTransferred / snap.totalBytes) * 90));
        }
      },
      (err) => reject(err),
      () => resolve()
    );
  });
  input.onProgress?.(92);

  const token = await input.getToken();
  const res = await fetch(`/api/platform-documents/${input.slug}`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      organizationId: input.organizationId,
      pdf: { storagePath, fileName: input.file.name },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Could not publish the uploaded PDF");
  input.onProgress?.(100);
  return data.document as PlatformDocument;
}
