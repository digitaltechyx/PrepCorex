import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireAdmin } from "@/lib/api-admin-auth";
import { getGoogleDriveClient } from "@/lib/google-drive-video-server";
import { TRAINING_VIDEOS_COLLECTION } from "@/lib/training-videos";
import { resolveTrainingViewerUid, serializeTrainingVideo } from "@/lib/training-videos-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const admin = await requireAdmin(request);
  const viewerUid = admin.ok ? null : await resolveTrainingViewerUid(request);
  if (!admin.ok && !viewerUid) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const snap = await adminDb().collection(TRAINING_VIDEOS_COLLECTION).doc(id).get();
  if (!snap.exists) {
    return NextResponse.json({ error: "Training video not found." }, { status: 404 });
  }
  const video = serializeTrainingVideo(snap.id, (snap.data() || {}) as Record<string, unknown>);
  if (!admin.ok && video.assignedUserId !== viewerUid) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (video.status !== "ready" || !video.driveFileId) {
    return NextResponse.json({ error: "Training video is not ready." }, { status: 409 });
  }

  try {
    const { accessToken } = await getGoogleDriveClient();
    const range = request.headers.get("range");
    const driveResponse = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(video.driveFileId)}?alt=media`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(range ? { Range: range } : {}),
        },
      }
    );
    if (!driveResponse.ok || !driveResponse.body) {
      return NextResponse.json({ error: "Could not load training video." }, { status: 502 });
    }

    const headers = new Headers();
    headers.set("Content-Type", driveResponse.headers.get("content-type") || video.mimeType || "video/webm");
    headers.set("Accept-Ranges", "bytes");
    headers.set("Cache-Control", "private, max-age=60");
    headers.set("Content-Disposition", "inline");
    const contentLength = driveResponse.headers.get("content-length");
    const contentRange = driveResponse.headers.get("content-range");
    if (contentLength) headers.set("Content-Length", contentLength);
    if (contentRange) headers.set("Content-Range", contentRange);
    return new NextResponse(driveResponse.body, {
      status: driveResponse.status,
      headers,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load training video." },
      { status: 500 }
    );
  }
}
