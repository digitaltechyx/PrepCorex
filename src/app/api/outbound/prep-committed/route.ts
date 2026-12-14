import { NextRequest, NextResponse } from "next/server";
import { assertCanManageClientUser } from "@/lib/partner-client-auth";
import { getCommittedPrepUnitsAgainstInboundAdmin } from "@/lib/outbound-submit-server";

export const dynamic = "force-dynamic";

/**
 * Units already reserved against an inbound by other open pre-outbounds (Admin SDK).
 * Used by the create-outbound form when the browser query is rejected for partner operators.
 * GET ?userId=…&inboundRequestId=…[&excludeRequestId=…]
 */
export async function GET(request: NextRequest) {
  try {
    const params = request.nextUrl.searchParams;
    const userId = String(params.get("userId") || "").trim();
    const inboundRequestId = String(params.get("inboundRequestId") || "").trim();
    const excludeRequestId = String(params.get("excludeRequestId") || "").trim() || undefined;

    if (!userId || !inboundRequestId) {
      return NextResponse.json(
        { error: "userId and inboundRequestId are required." },
        { status: 400 }
      );
    }

    const auth = await assertCanManageClientUser(request, userId);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const committed = await getCommittedPrepUnitsAgainstInboundAdmin(
      userId,
      inboundRequestId,
      excludeRequestId
    );
    return NextResponse.json({ committed });
  } catch (e) {
    console.error("[GET /api/outbound/prep-committed]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to read outbound reservations." },
      { status: 500 }
    );
  }
}
