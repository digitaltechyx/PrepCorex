import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { requireAdmin } from "@/lib/api-admin-auth";
import { getGoogleDriveClient } from "@/lib/google-drive-video-server";
import { formatUserDisplayName } from "@/lib/format-user-display";
import { TRAINING_VIDEOS_COLLECTION } from "@/lib/training-videos";
import { serializeTrainingVideo, syncTrainingVideoFlag } from "@/lib/training-videos-server";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: NextRequest, context: RouteContext) {
  const admin = await requireAdmin(request);
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  const assignedUserId = String(body.assignedUserId || "").trim();
  const ref = adminDb().collection(TRAINING_VIDEOS_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: "Training video not found." }, { status: 404 });
  }
  if (String(snap.data()?.status || "") !== "ready") {
    return NextResponse.json({ error: "Wait until the upload finishes." }, { status: 409 });
  }

  const previousUserId = String(snap.data()?.assignedUserId || "").trim() || null;
  let assignedUserName: string | null = null;
  if (assignedUserId) {
    const userSnap = await adminDb().collection("users").doc(assignedUserId).get();
    if (!userSnap.exists) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }
    const data = userSnap.data() || {};
    assignedUserName = formatUserDisplayName(
      {
        uid: assignedUserId,
        clientId: data.clientId != null ? String(data.clientId) : null,
        name: data.name != null ? String(data.name) : null,
        email: data.email != null ? String(data.email) : null,
      },
      { showEmail: false }
    );
  }

  await ref.set(
    {
      assignedUserId: assignedUserId || null,
      assignedUserName,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );
  await syncTrainingVideoFlag(previousUserId);
  await syncTrainingVideoFlag(assignedUserId || null);

  const next = await ref.get();
  return NextResponse.json({
    video: serializeTrainingVideo(next.id, (next.data() || {}) as Record<string, unknown>),
  });
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const admin = await requireAdmin(request);
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  const { id } = await context.params;
  const ref = adminDb().collection(TRAINING_VIDEOS_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: "Training video not found." }, { status: 404 });
  }

  const assignedUserId = String(snap.data()?.assignedUserId || "").trim() || null;
  const driveFileId = String(snap.data()?.driveFileId || "").trim();
  if (driveFileId) {
    try {
      const { drive } = await getGoogleDriveClient();
      await drive.files.delete({ fileId: driveFileId });
    } catch (error) {
      console.warn("[admin/training-videos] Drive delete failed", error);
    }
  }
  await ref.delete();
  await syncTrainingVideoFlag(assignedUserId);
  return NextResponse.json({ ok: true });
}
