import { NextRequest, NextResponse } from "next/server";
import { addInboundTracking } from "@/lib/inbound-tracking-service";
import { assertCanSubmitInboundForUser } from "@/lib/inbound-submit-auth";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const userId = String(body.userId || "").trim();
    const requestId = String(body.requestId || "").trim();
    const trackingNumber = String(body.trackingNumber || "").trim();
    const carrier = body.carrier != null ? String(body.carrier) : undefined;
    const mode = body.mode === "replace" ? "replace" : "merge";

    if (!userId || !requestId || !trackingNumber) {
      return NextResponse.json(
        { error: "userId, requestId, and trackingNumber are required." },
        { status: 400 }
      );
    }

    const auth = await assertCanSubmitInboundForUser(request, userId);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const trackings = await addInboundTracking({
      userId,
      requestId,
      trackingNumber,
      carrier,
      addedBy: auth.uid,
      mode,
    });

    return NextResponse.json({ success: true, inboundTrackings: trackings });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to add tracking" },
      { status: 500 }
    );
  }
}
