import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import {
  TRAINING_VIDEOS_COLLECTION,
  type TrainingVideo,
  type TrainingVideoStatus,
} from "@/lib/training-videos";
import type { NextRequest } from "next/server";

function toMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const ms = new Date(value).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  }
  if (typeof value === "object" && value !== null) {
    const rec = value as { toMillis?: () => number; seconds?: number };
    if (typeof rec.toMillis === "function") return rec.toMillis();
    if (typeof rec.seconds === "number") return rec.seconds * 1000;
  }
  return 0;
}

export function serializeTrainingVideo(id: string, data: Record<string, unknown>): TrainingVideo {
  const status = String(data.status || "") === "ready" ? "ready" : "uploading";
  return {
    id,
    title: String(data.title || "Training video"),
    status: status as TrainingVideoStatus,
    driveFileId: data.driveFileId ? String(data.driveFileId) : null,
    driveFileName: String(data.driveFileName || ""),
    storagePath: String(data.storagePath || ""),
    mimeType: String(data.mimeType || "video/webm"),
    originalBytes: Number(data.originalBytes) || 0,
    compressedBytes: Number(data.compressedBytes) || 0,
    assignedUserId: data.assignedUserId ? String(data.assignedUserId) : null,
    assignedUserName: data.assignedUserName ? String(data.assignedUserName) : null,
    uploadedBy: String(data.uploadedBy || ""),
    uploadedByName: data.uploadedByName ? String(data.uploadedByName) : null,
    createdAtMs: toMs(data.createdAt) || Number(data.createdAtMs) || 0,
  };
}

export async function resolveTrainingViewerUid(request: NextRequest): Promise<string | null> {
  const decoded = await verifyBearerToken(request);
  const uid = String(decoded?.uid || "").trim();
  if (!uid) return null;
  const snap = await adminDb().collection("users").doc(uid).get();
  const ownerUid = String(snap.data()?.clientAccountOwnerUid || "").trim();
  return ownerUid || uid;
}

export async function syncTrainingVideoFlag(userId: string | null | undefined): Promise<void> {
  const uid = String(userId || "").trim();
  if (!uid) return;
  const snap = await adminDb()
    .collection(TRAINING_VIDEOS_COLLECTION)
    .where("assignedUserId", "==", uid)
    .limit(8)
    .get();
  const hasReady = snap.docs.some(
    (doc: { data: () => Record<string, unknown> | undefined }) => String(doc.data()?.status || "") === "ready"
  );
  await adminDb().collection("users").doc(uid).set({ hasTrainingVideos: hasReady }, { merge: true });
}

export function trainingVideoWriteStamp() {
  return {
    updatedAt: FieldValue.serverTimestamp(),
  };
}
