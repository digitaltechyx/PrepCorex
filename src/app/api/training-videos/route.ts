import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { TRAINING_VIDEOS_COLLECTION } from "@/lib/training-videos";
import { resolveTrainingViewerUid, serializeTrainingVideo } from "@/lib/training-videos-server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const viewerUid = await resolveTrainingViewerUid(request);
  if (!viewerUid) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const snap = await adminDb()
      .collection(TRAINING_VIDEOS_COLLECTION)
      .where("assignedUserId", "==", viewerUid)
      .limit(40)
      .get();
    const videos = snap.docs
      .map((doc: { id: string; data: () => Record<string, unknown> | undefined }) =>
        serializeTrainingVideo(doc.id, (doc.data() || {}) as Record<string, unknown>)
      )
      .filter((video: { status: string }) => video.status === "ready")
      .sort((a: { createdAtMs: number }, b: { createdAtMs: number }) => b.createdAtMs - a.createdAtMs);
    return NextResponse.json({ videos });
  } catch (error) {
    console.error("[training-videos] GET", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load training videos." },
      { status: 500 }
    );
  }
}
