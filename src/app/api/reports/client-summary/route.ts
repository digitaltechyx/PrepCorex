import { NextRequest, NextResponse } from "next/server";
import { parseReportDateRange } from "@/lib/admin-reports-request-utils";
import { buildClientReport } from "@/lib/client-reports-server";
import { hasFeature } from "@/lib/permissions";
import {
  loadEffectiveClientProfile,
  verifyClientDataBearerToken,
} from "@/lib/client-delegate-server";
import { verifyBearerToken } from "@/lib/api-admin-auth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const actor = await verifyBearerToken(request);
  const decoded = await verifyClientDataBearerToken(request);
  if (!actor?.uid || !decoded?.uid) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const profile = await loadEffectiveClientProfile(actor.uid);
  if (!profile || !hasFeature(profile, "view_reports")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const { from, to, allTime } = parseReportDateRange(request);
    const summary = await buildClientReport({
      userId: decoded.uid,
      from,
      to,
      allTime,
    });
    return NextResponse.json({ summary });
  } catch (e) {
    console.error("[GET /api/reports/client-summary]", e);
    return NextResponse.json(
      { error: "Failed to build report.", detail: e instanceof Error ? e.message : "Unknown" },
      { status: 500 }
    );
  }
}
