import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { requireAdmin } from "@/lib/api-admin-auth";
import {
  ensureTrainingVideosFolder,
  getGoogleDriveClient,
  startGoogleDriveResumableVideoUpload,
} from "@/lib/google-drive-video-server";
import {
  TRAINING_VIDEO_MAX_BYTES,
  TRAINING_VIDEOS_COLLECTION,
  isTrainingVideoFile,
  safeTrainingVideoTitle,
} from "@/lib/training-videos";
import { serializeTrainingVideo } from "@/lib/training-videos-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const body = await request.json().catch(() => ({}));
  const title = safeTrainingVideoTitle(String(body.title || ""));
  const fileName = String(body.fileName || "video.webm").trim().slice(0, 180) || "video.webm";
  const mimeType = String(body.mimeType || "video/webm").slice(0, 120);
  const sizeBytes = Math.max(0, Math.floor(Number(body.sizeBytes) || 0));
  const originalBytes = Math.max(0, Math.floor(Number(body.originalBytes) || sizeBytes));

  if (!title) {
    return NextResponse.json({ error: "Title is required." }, { status: 400 });
  }
  if (!isTrainingVideoFile({ name: fileName, type: mimeType })) {
    return NextResponse.json({ error: "Upload a video file." }, { status: 400 });
  }
  if (sizeBytes <= 0 || sizeBytes > TRAINING_VIDEO_MAX_BYTES) {
    return NextResponse.json({ error: "Video is empty or larger than 800 MB." }, { status: 400 });
  }

  try {
    const { drive, accessToken } = await getGoogleDriveClient();
    const folder = await ensureTrainingVideosFolder(drive);
    const ref = adminDb().collection(TRAINING_VIDEOS_COLLECTION).doc();
    const driveFileName = `${title} - ${ref.id.slice(0, 6)}.${fileName.split(".").pop() || "webm"}`;
    const uploadUrl = await startGoogleDriveResumableVideoUpload({
      accessToken,
      folderId: folder.folderId,
      fileName: driveFileName,
      mimeType,
      sizeBytes,
      origin: request.headers.get("origin") || request.nextUrl.origin,
      description: `PrepCorex training video: ${title}`,
    });

    const payload = {
      title,
      status: "uploading",
      driveFileId: null,
      driveFileName,
      storagePath: `${folder.storagePath}/${driveFileName}`,
      mimeType,
      originalBytes,
      compressedBytes: sizeBytes,
      assignedUserId: null,
      assignedUserName: null,
      uploadedBy: admin.uid,
      uploadedByName: admin.name || null,
      createdAt: FieldValue.serverTimestamp(),
      createdAtMs: Date.now(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    await ref.set(payload);
    return NextResponse.json({
      uploadUrl,
      video: serializeTrainingVideo(ref.id, payload),
    });
  } catch (error) {
    console.error("[admin/training-videos/upload-start]", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not start the video upload." },
      { status: 500 }
    );
  }
}
