import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { requireAdmin } from "@/lib/api-admin-auth";
import { getGoogleDriveClient } from "@/lib/google-drive-video-server";
import { TRAINING_VIDEOS_COLLECTION } from "@/lib/training-videos";
import { serializeTrainingVideo } from "@/lib/training-videos-server";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function PUT(request: NextRequest, context: RouteContext) {
  const admin = await requireAdmin(request);
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  const driveFileId = String(body.driveFileId || "").trim();
  if (!driveFileId) {
    return NextResponse.json({ error: "Drive file id is required." }, { status: 400 });
  }

  const ref = adminDb().collection(TRAINING_VIDEOS_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: "Training video not found." }, { status: 404 });
  }

  try {
    const { drive } = await getGoogleDriveClient();
    const file = await drive.files.get({
      fileId: driveFileId,
      fields: "id,name,size,mimeType",
    });
    if (!file.data.id) {
      return NextResponse.json({ error: "Drive file was not found." }, { status: 409 });
    }

    await ref.set(
      {
        status: "ready",
        driveFileId,
        mimeType: String(file.data.mimeType || snap.data()?.mimeType || "video/webm"),
        compressedBytes: Number(file.data.size) || Number(snap.data()?.compressedBytes) || 0,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    const next = await ref.get();
    return NextResponse.json({
      video: serializeTrainingVideo(next.id, (next.data() || {}) as Record<string, unknown>),
    });
  } catch (error) {
    console.error("[admin/training-videos/complete]", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not finish the video upload." },
      { status: 500 }
    );
  }
}
