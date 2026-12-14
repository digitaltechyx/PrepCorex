import { Readable } from "node:stream";
import { resolveOrganizationIdForUser } from "@/lib/organization-connectors-server";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { isMasterOrganizationId } from "@/lib/organizations";
import { adminStorageBucket } from "@/lib/firebase-admin";

export type OrgMediaStorageBackend = "google_drive" | "firebase_storage";

export type ResolvedOrgMediaStorage = {
  backend: OrgMediaStorageBackend;
  /** Partner org id, or null for PrepCorex/master. */
  organizationId: string | null;
};

/**
 * PrepCorex / master → Google Drive (existing).
 * White-label partner orgs → Firebase Storage (no partner Drive connect).
 *
 * Prefer explicit organizationId, then the client's org, then the partner
 * actor's org (clients missing organizationId must not fall back to Drive).
 */
export async function resolveOrgMediaStorage(options?: {
  organizationId?: string | null;
  clientUserId?: string | null;
  /** Partner operator org when the client doc has no organizationId yet. */
  actorOrganizationId?: string | null;
}): Promise<ResolvedOrgMediaStorage> {
  let organizationId = String(options?.organizationId || "").trim() || null;
  if ((!organizationId || isMasterOrganizationId(organizationId)) && options?.clientUserId) {
    const fromClient = await resolveOrganizationIdForUser(options.clientUserId);
    if (fromClient && !isMasterOrganizationId(fromClient)) {
      organizationId = fromClient;
    }
  }
  if ((!organizationId || isMasterOrganizationId(organizationId)) && options?.actorOrganizationId) {
    const actorOrg = String(options.actorOrganizationId || "").trim() || null;
    if (actorOrg && !isMasterOrganizationId(actorOrg)) {
      organizationId = actorOrg;
    }
  }
  if (!organizationId || isMasterOrganizationId(organizationId)) {
    return { backend: "google_drive", organizationId: null };
  }
  return { backend: "firebase_storage", organizationId };
}

function safePathSegment(value: string, fallback = "Unknown"): string {
  const cleaned = String(value || "")
    .trim()
    .replace(/[\\/]+/g, "-")
    .replace(/[^\w.\-()+ ]+/g, "_")
    .replace(/\s+/g, " ")
    .slice(0, 80);
  return cleaned || fallback;
}

/** Warehouse camera clip path under Firebase Storage (partner orgs only). */
export function buildPartnerWarehouseCameraStoragePath(input: {
  organizationId: string;
  warehouseLabel: string;
  year: string;
  month: string;
  day: string;
  clientLabel: string;
  requestFolderName: string;
  stageFolder: string;
  fileName: string;
}): string {
  const orgId = safePathSegment(input.organizationId, "org");
  return [
    "warehouse-camera",
    orgId,
    safePathSegment(input.warehouseLabel, "Warehouse"),
    input.year,
    input.month,
    input.day,
    safePathSegment(input.clientLabel, "Client"),
    safePathSegment(input.requestFolderName, "Request"),
    safePathSegment(input.stageFolder, "Stage"),
    safePathSegment(input.fileName, "clip.webm"),
  ].join("/");
}

/** Proof of delivery / inbound evidence path (partner orgs only). */
export function buildPartnerProofOfDeliveryStoragePath(input: {
  organizationId: string;
  purpose: "dispatch" | "inbound";
  clientLabel: string;
  year: string;
  month: string;
  day: string;
  orderLabel: string;
  fileName: string;
}): string {
  const root = input.purpose === "inbound" ? "inbound-evidence" : "proof-of-delivery";
  return [
    root,
    safePathSegment(input.organizationId, "org"),
    safePathSegment(input.clientLabel, "Client"),
    input.year,
    input.month,
    input.day,
    safePathSegment(input.orderLabel, "order"),
    safePathSegment(input.fileName, "file"),
  ].join("/");
}

/** File name safe for Storage object paths; keeps a short extension (unlike safePathSegment). */
function safeStorageFileName(value: string, fallback = "label"): string {
  const raw = String(value || "").trim();
  const dot = raw.lastIndexOf(".");
  const ext =
    dot > 0 ? raw.slice(dot + 1).replace(/[^a-z0-9]/gi, "").slice(0, 8).toLowerCase() : "";
  const base = safePathSegment(dot > 0 ? raw.slice(0, dot) : raw, fallback).slice(0, 60);
  return ext ? `${base}.${ext}` : base;
}

/**
 * Outbound shipping label path (partner orgs only; PrepCorex master keeps OneDrive).
 * `shipping-labels/{orgId}/{client}/{yyyy}/{mm}/{dd}/{fileName}`
 */
export function buildPartnerShippingLabelStoragePath(input: {
  organizationId: string;
  clientLabel: string;
  year: string;
  month: string;
  day: string;
  fileName: string;
}): string {
  return [
    "shipping-labels",
    safePathSegment(input.organizationId, "org"),
    safePathSegment(input.clientLabel, "Client"),
    input.year,
    input.month,
    input.day,
    safeStorageFileName(input.fileName, "label"),
  ].join("/");
}

export async function createFirebaseStorageReadStream(
  storagePath: string,
  rangeHeader?: string | null
): Promise<{
  stream: ReadableStream<Uint8Array>;
  contentType: string | null;
  contentLength: string | null;
  contentRange: string | null;
  status: number;
}> {
  const path = String(storagePath || "").trim();
  if (!path) throw new Error("Storage path is required");
  const bucket = adminStorageBucket();
  const file = bucket.file(path);
  const [exists] = await file.exists();
  if (!exists) throw new Error("Stored file not found");
  const [metadata] = await file.getMetadata();
  const total = Number(metadata.size || 0);
  const contentType = metadata.contentType ? String(metadata.contentType) : null;

  let start = 0;
  let end = Math.max(0, total - 1);
  let status = 200;
  const range = String(rangeHeader || "").trim();
  if (range.toLowerCase().startsWith("bytes=") && total > 0) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
    if (match) {
      if (match[1]) start = Math.min(Number(match[1]), end);
      if (match[2]) end = Math.min(Number(match[2]), end);
      if (start <= end) status = 206;
    }
  }

  const nodeStream = file.createReadStream(
    status === 206 ? { start, end } : undefined
  );
  return {
    stream: Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>,
    contentType,
    contentLength: total ? String(status === 206 ? end - start + 1 : total) : null,
    contentRange: status === 206 && total ? `bytes ${start}-${end}/${total}` : null,
    status,
  };
}

export function isPartnerFirebaseStoragePath(path: string | null | undefined): boolean {
  const p = String(path || "").trim();
  return (
    p.startsWith("warehouse-camera/") ||
    p.startsWith("proof-of-delivery/") ||
    p.startsWith("inbound-evidence/") ||
    p.startsWith("shipping-labels/")
  );
}

export { MASTER_ORGANIZATION_ID };
