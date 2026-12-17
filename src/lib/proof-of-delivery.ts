export const PROOF_OF_DELIVERY_COLLECTION = "proofOfDeliveryFiles";

export type ProofOfDeliveryKind = "image" | "video" | "pdf" | "other";
export type ProofOfDeliveryStatus = "uploading" | "ready" | "failed";

/** Outbound = proof of fulfilment; inbound = inbound evidence on inventory. */
export type ProofOfDeliveryPurpose = "dispatch" | "inbound";

export type ProofOfDeliveryFile = {
  id: string;
  clientUserId: string;
  purpose?: ProofOfDeliveryPurpose;
  shipmentRequestId?: string | null;
  shippedId?: string | null;
  inventoryRequestId?: string | null;
  inventoryItemId?: string | null;
  /** Multi-SKU inbound batch — one evidence bucket for the whole shipment. */
  inboundBatchId?: string | null;
  orderLabel: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: ProofOfDeliveryKind;
  status: ProofOfDeliveryStatus;
  driveFileId?: string | null;
  driveStoragePath?: string | null;
  /** google_drive = PrepCorex; firebase_storage = white-label partners. */
  storageBackend?: "google_drive" | "firebase_storage" | null;
  uploadError?: string | null;
  uploadedBy: string;
  uploadedByName?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

/** Soft cap for browser→Drive resumable uploads. */
export const PROOF_OF_DELIVERY_MAX_BYTES = 250 * 1024 * 1024;

const ALLOWED_EXT = new Set([
  "jpg",
  "jpeg",
  "png",
  "webp",
  "gif",
  "heic",
  "mp4",
  "webm",
  "mov",
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "csv",
  "txt",
]);

export function proofOfDeliveryKindFromMime(
  mimeType: string,
  fileName?: string
): ProofOfDeliveryKind {
  const mime = String(mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime === "application/pdf" || mime.includes("pdf")) return "pdf";
  const ext = String(fileName || "")
    .split(".")
    .pop()
    ?.toLowerCase();
  if (ext === "pdf") return "pdf";
  if (ext && ["jpg", "jpeg", "png", "webp", "gif", "heic"].includes(ext)) return "image";
  if (ext && ["mp4", "webm", "mov"].includes(ext)) return "video";
  return "other";
}

export function validateProofOfDeliveryFile(file: {
  name?: string;
  type?: string;
  size?: number;
}): string | null {
  const name = String(file.name || "file").trim() || "file";
  const mime = String(file.type || "").trim().toLowerCase();
  const size = Math.max(0, Math.floor(Number(file.size) || 0));
  if (!size) return "File is empty.";
  if (size > PROOF_OF_DELIVERY_MAX_BYTES) {
    return "File is larger than 250 MB.";
  }
  const ext = name.split(".").pop()?.toLowerCase() || "";
  const allowedMime =
    mime.startsWith("image/") ||
    mime.startsWith("video/") ||
    mime === "application/pdf" ||
    mime === "text/plain" ||
    mime === "text/csv" ||
    mime.includes("msword") ||
    mime.includes("officedocument") ||
    mime.includes("spreadsheet") ||
    mime.includes("excel");
  if (!allowedMime && !ALLOWED_EXT.has(ext)) {
    return "Allowed: photos, videos, PDF, and common Office/CSV/TXT files.";
  }
  return null;
}

export function proofOfDeliveryFileUrl(fileId: string, idToken: string): string {
  const params = new URLSearchParams({ token: idToken });
  return `/api/proof-of-delivery/${encodeURIComponent(fileId)}/file?${params.toString()}`;
}

/** Sanitize a display / Drive base name (same rules as upload-start). */
export function sanitizeProofOfDeliveryDisplayName(raw: string): string {
  const trimmed = String(raw || "").trim().slice(0, 180) || "file";
  return trimmed.replace(/[^\w.\-()+ ]+/g, "_").slice(0, 100) || "file";
}

export function proofOfDeliveryKindLabel(kind: ProofOfDeliveryKind): string {
  if (kind === "image") return "Photo";
  if (kind === "video") return "Video";
  if (kind === "pdf") return "PDF";
  return "File";
}
