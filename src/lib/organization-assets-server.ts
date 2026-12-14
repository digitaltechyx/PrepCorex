import { randomUUID } from "node:crypto";
import { adminStorageBucket } from "@/lib/firebase-admin";
import {
  type OrgBrandingAssetKind,
  validateBrandingAssetFile,
} from "@/lib/organization-branding";
import {
  ORG_LEGAL_PDF_MAX_BYTES,
  type PlatformDocumentSlug,
} from "@/lib/platform-documents-types";

function safeSegment(value: string, fallback: string): string {
  const cleaned = String(value || "")
    .trim()
    .replace(/[\\/]+/g, "-")
    .replace(/[^\w.\-()+ ]+/g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 80);
  return cleaned || fallback;
}

export function orgBrandingStoragePrefix(organizationId: string): string {
  return `organizations/${safeSegment(organizationId, "org")}/branding/`;
}

export function orgLegalStoragePrefix(
  organizationId: string,
  slug?: PlatformDocumentSlug
): string {
  const base = `organizations/${safeSegment(organizationId, "org")}/legal/`;
  return slug ? `${base}${slug}/` : base;
}

function extensionFor(contentType: string, fileName: string): string {
  const t = contentType.toLowerCase();
  if (t === "image/png") return "png";
  if (t === "image/jpeg") return "jpg";
  if (t === "image/webp") return "webp";
  if (t === "image/svg+xml") return "svg";
  if (t === "image/x-icon" || t === "image/vnd.microsoft.icon") return "ico";
  const m = /\.([a-z0-9]{2,5})$/i.exec(fileName);
  return m ? m[1]!.toLowerCase() : "bin";
}

export function firebaseDownloadUrl(bucketName: string, path: string, token: string): string {
  return `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encodeURIComponent(
    path
  )}?alt=media&token=${token}`;
}

/**
 * Upload logo / favicon to Firebase Storage under organizations/{orgId}/branding/.
 * Returns a long-lived tokenized download URL (readable on login pages).
 */
export async function uploadOrganizationBrandingAsset(input: {
  organizationId: string;
  kind: OrgBrandingAssetKind;
  buffer: Buffer;
  contentType: string;
  fileName: string;
}): Promise<{ url: string; storagePath: string; sizeBytes: number }> {
  const error = validateBrandingAssetFile(input.kind, {
    size: input.buffer.length,
    type: input.contentType,
    name: input.fileName,
  });
  if (error) throw new Error(error);

  const bucket = adminStorageBucket();
  const ext = extensionFor(input.contentType, input.fileName);
  const storagePath = `${orgBrandingStoragePrefix(input.organizationId)}${input.kind}-${Date.now()}.${ext}`;
  const token = randomUUID();
  const contentType =
    input.contentType === "application/octet-stream" && ext === "ico"
      ? "image/x-icon"
      : input.contentType;

  await bucket.file(storagePath).save(input.buffer, {
    resumable: false,
    metadata: {
      contentType,
      cacheControl: "public, max-age=3600",
      metadata: { firebaseStorageDownloadTokens: token },
    },
  });

  return {
    url: firebaseDownloadUrl(bucket.name, storagePath, token),
    storagePath,
    sizeBytes: input.buffer.length,
  };
}

/**
 * Validate a PDF the browser already uploaded to Firebase Storage and return a trusted URL.
 * Never trust a client-supplied URL — path must live under this org's legal folder.
 */
export async function resolveUploadedOrgLegalPdf(input: {
  organizationId: string;
  slug: PlatformDocumentSlug;
  storagePath: string;
}): Promise<{ url: string; storagePath: string; sizeBytes: number }> {
  const storagePath = String(input.storagePath || "").trim();
  const prefix = orgLegalStoragePrefix(input.organizationId, input.slug);
  if (!storagePath.startsWith(prefix) || storagePath.includes("..")) {
    throw new Error("Invalid upload path for this organization.");
  }

  const bucket = adminStorageBucket();
  const file = bucket.file(storagePath);
  const [exists] = await file.exists();
  if (!exists) throw new Error("Uploaded PDF not found. Please upload again.");

  const [metadata] = await file.getMetadata();
  const contentType = String(metadata.contentType || "").toLowerCase();
  const sizeBytes = Number(metadata.size || 0);
  if (contentType !== "application/pdf") {
    throw new Error("Only PDF files are allowed for legal documents.");
  }
  if (!sizeBytes || sizeBytes > ORG_LEGAL_PDF_MAX_BYTES) {
    throw new Error("PDF must be 25 MB or smaller.");
  }

  const existingTokens = String(
    (metadata.metadata as Record<string, unknown> | undefined)?.firebaseStorageDownloadTokens || ""
  )
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  let token = existingTokens[0];
  if (!token) {
    token = randomUUID();
    await file.setMetadata({ metadata: { firebaseStorageDownloadTokens: token } });
  }

  return {
    url: firebaseDownloadUrl(bucket.name, storagePath, token),
    storagePath,
    sizeBytes,
  };
}
