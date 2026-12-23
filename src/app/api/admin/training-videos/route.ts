import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireAdmin } from "@/lib/api-admin-auth";
import { TRAINING_VIDEOS_COLLECTION } from "@/lib/training-videos";
import { serializeTrainingVideo } from "@/lib/training-videos-server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const admin = await requireAdmin(request);
  if (!admin.ok) {
    return NextResponse.json({ error: admin.error }, { status: admin.status });
  }

  try {
    const snap = await adminDb()
      .collection(TRAINING_VIDEOS_COLLECTION)
      .orderBy("createdAt", "desc")
      .limit(100)
      .get();
    return NextResponse.json({
      videos: snap.docs.map((doc: { id: string; data: () => Record<string, unknown> | undefined }) =>
        serializeTrainingVideo(doc.id, (doc.data() || {}) as Record<string, unknown>)
      ),
    });
  } catch (error) {
    console.error("[admin/training-videos] GET", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load training videos." },
      { status: 500 }
    );
  }
}
