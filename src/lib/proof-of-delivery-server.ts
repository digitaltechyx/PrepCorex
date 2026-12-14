import { adminAuth, adminDb, adminFieldValue } from "@/lib/firebase-admin";
import { verifyBearerToken, isAdminLikeUserDoc, isAdminLikeToken } from "@/lib/api-admin-auth";
import { hasRole } from "@/lib/permissions";
import type { UserProfile } from "@/types";
import {
  PROOF_OF_DELIVERY_COLLECTION,
  proofOfDeliveryKindFromMime,
  type ProofOfDeliveryFile,
  type ProofOfDeliveryKind,
  type ProofOfDeliveryStatus,
} from "@/lib/proof-of-delivery";
import type { NextRequest } from "next/server";

export type ProofOfDeliveryAuth = {
  uid: string;
  name: string;
  isAdmin: boolean;
};

function iso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof value === "object" && value !== null && "toDate" in value) {
    try {
      const d = (value as { toDate: () => Date }).toDate();
      return d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
    } catch {
      return null;
    }
  }
  if (typeof value === "object" && value !== null && "seconds" in value) {
    const sec = Number((value as { seconds?: number }).seconds || 0);
    return sec > 0 ? new Date(sec * 1000).toISOString() : null;
  }
  return null;
}

export function proofOfDeliveryRef(id: string) {
  return adminDb().collection(PROOF_OF_DELIVERY_COLLECTION).doc(id);
}

export function serializeProofOfDeliveryFile(
  id: string,
  data: Record<string, unknown>
): ProofOfDeliveryFile {
  const kind = (String(data.kind || "") as ProofOfDeliveryKind) || "other";
  const status = (String(data.status || "") as ProofOfDeliveryStatus) || "uploading";
  const purposeRaw = String(data.purpose || "").trim();
  const purpose =
    purposeRaw === "inbound" || purposeRaw === "dispatch"
      ? purposeRaw
      : data.inventoryRequestId || data.inventoryItemId
        ? "inbound"
        : "dispatch";
  return {
    id,
    clientUserId: String(data.clientUserId || ""),
    purpose,
    shipmentRequestId: data.shipmentRequestId != null ? String(data.shipmentRequestId) : null,
    shippedId: data.shippedId != null ? String(data.shippedId) : null,
    inventoryRequestId:
      data.inventoryRequestId != null ? String(data.inventoryRequestId) : null,
    inventoryItemId: data.inventoryItemId != null ? String(data.inventoryItemId) : null,
    orderLabel: String(data.orderLabel || "Order"),
    fileName: String(data.fileName || "file"),
    mimeType: String(data.mimeType || "application/octet-stream"),
    sizeBytes: Math.max(0, Math.floor(Number(data.sizeBytes) || 0)),
    kind:
      kind === "image" || kind === "video" || kind === "pdf" || kind === "other"
        ? kind
        : proofOfDeliveryKindFromMime(String(data.mimeType || ""), String(data.fileName || "")),
    status:
      status === "ready" || status === "failed" || status === "uploading" ? status : "uploading",
    driveFileId: data.driveFileId != null ? String(data.driveFileId) : null,
    driveStoragePath: data.driveStoragePath != null ? String(data.driveStoragePath) : null,
    storageBackend:
      String(data.storageBackend || "") === "firebase_storage"
        ? "firebase_storage"
        : String(data.storageBackend || "") === "google_drive"
          ? "google_drive"
          : String(data.driveStoragePath || "").startsWith("proof-of-delivery/") ||
              String(data.driveStoragePath || "").startsWith("inbound-evidence/") ||
              String(data.driveFileId || "").startsWith("firebase:")
            ? "firebase_storage"
            : "google_drive",
    uploadError: data.uploadError != null ? String(data.uploadError) : null,
    uploadedBy: String(data.uploadedBy || ""),
    uploadedByName: data.uploadedByName != null ? String(data.uploadedByName) : null,
    createdAt: iso(data.createdAt),
    updatedAt: iso(data.updatedAt),
  };
}

export async function requireProofOfDeliveryAuth(
  request: NextRequest
): Promise<
  | { ok: true; auth: ProofOfDeliveryAuth }
  | { ok: false; status: number; error: string }
> {
  const header = request.headers.get("authorization") || "";
  const bearer = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  const queryToken = request.nextUrl.searchParams.get("token")?.trim() || "";
  const decoded = bearer
    ? await verifyBearerToken(request)
    : queryToken
      ? await adminAuth()
          .verifyIdToken(queryToken)
          .catch(() => null)
      : null;
  if (!decoded?.uid) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  const snap = await adminDb().collection("users").doc(decoded.uid).get();
  if (!snap.exists) {
    return { ok: false, status: 403, error: "User profile not found" };
  }
  const data = snap.data() ?? {};
  const profile = { uid: decoded.uid, ...data } as UserProfile;
  const isAdmin =
    isAdminLikeToken(decoded as Record<string, unknown>) ||
    isAdminLikeUserDoc(data) ||
    hasRole(profile, "admin") ||
    hasRole(profile, "sub_admin");
  return {
    ok: true,
    auth: {
      uid: decoded.uid,
      name: String(data.name || decoded.name || data.email || decoded.email || decoded.uid),
      isAdmin,
    },
  };
}

export function canAccessProofOfDeliveryFile(
  auth: ProofOfDeliveryAuth,
  file: Pick<ProofOfDeliveryFile, "clientUserId">
): boolean {
  if (auth.isAdmin) return true;
  return auth.uid === file.clientUserId;
}

export async function listProofOfDeliveryFiles(input: {
  clientUserId: string;
  shipmentRequestId?: string | null;
  shippedId?: string | null;
  inventoryRequestId?: string | null;
  inventoryItemId?: string | null;
}): Promise<ProofOfDeliveryFile[]> {
  const clientUserId = String(input.clientUserId || "").trim();
  if (!clientUserId) return [];
  const shipmentRequestId = String(input.shipmentRequestId || "").trim();
  const shippedId = String(input.shippedId || "").trim();
  const inventoryRequestId = String(input.inventoryRequestId || "").trim();
  const inventoryItemId = String(input.inventoryItemId || "").trim();
  const col = adminDb().collection(PROOF_OF_DELIVERY_COLLECTION);
  const byId = new Map<string, ProofOfDeliveryFile>();

  if (shipmentRequestId) {
    const snap = await col.where("shipmentRequestId", "==", shipmentRequestId).limit(100).get();
    for (const doc of snap.docs) {
      const row = serializeProofOfDeliveryFile(doc.id, doc.data());
      if (row.clientUserId === clientUserId) byId.set(row.id, row);
    }
  }
  if (shippedId) {
    const snap = await col.where("shippedId", "==", shippedId).limit(100).get();
    for (const doc of snap.docs) {
      const row = serializeProofOfDeliveryFile(doc.id, doc.data());
      if (row.clientUserId === clientUserId) byId.set(row.id, row);
    }
  }
  if (inventoryRequestId) {
    const snap = await col.where("inventoryRequestId", "==", inventoryRequestId).limit(100).get();
    for (const doc of snap.docs) {
      const row = serializeProofOfDeliveryFile(doc.id, doc.data());
      if (row.clientUserId === clientUserId) byId.set(row.id, row);
    }
  }
  if (inventoryItemId) {
    const snap = await col.where("inventoryItemId", "==", inventoryItemId).limit(100).get();
    for (const doc of snap.docs) {
      const row = serializeProofOfDeliveryFile(doc.id, doc.data());
      if (row.clientUserId === clientUserId) byId.set(row.id, row);
    }
  }
  if (!shipmentRequestId && !shippedId && !inventoryRequestId && !inventoryItemId) {
    const snap = await col.where("clientUserId", "==", clientUserId).limit(100).get();
    for (const doc of snap.docs) {
      byId.set(doc.id, serializeProofOfDeliveryFile(doc.id, doc.data()));
    }
  }

  return Array.from(byId.values()).sort((a, b) =>
    String(b.createdAt || "").localeCompare(String(a.createdAt || ""))
  );
}

export function proofOfDeliveryCalendarParts(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return { year: String(y), month: m, day: d };
}

export { adminFieldValue };
