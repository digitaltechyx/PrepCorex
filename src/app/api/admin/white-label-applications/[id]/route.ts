import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, requireFullAdmin } from "@/lib/api-admin-auth";
import {
  getWhiteLabelApplicationAdmin,
  updateWhiteLabelApplication,
} from "@/lib/white-label-partner-applications-server";
import type { WhiteLabelApplicationStatus } from "@/lib/white-label-partner-types";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const auth = await requireFullAdmin(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  const { id } = await context.params;
  const application = await getWhiteLabelApplicationAdmin(id);
  if (!application) return NextResponse.json({ error: "Application not found." }, { status: 404 });
  return NextResponse.json({ application });
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  try {
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const statusRaw = String(body.status || "").trim();
    const status = (
      ["submitted", "in_review", "setup_created", "declined"] as WhiteLabelApplicationStatus[]
    ).includes(statusRaw as WhiteLabelApplicationStatus)
      ? (statusRaw as WhiteLabelApplicationStatus)
      : undefined;
    const application = await updateWhiteLabelApplication(
      id,
      {
        status,
        adminNotes: body.adminNotes != null ? String(body.adminNotes) : undefined,
        declineReason: body.declineReason != null ? String(body.declineReason) : undefined,
      },
      { uid: auth.uid, name: auth.name }
    );
    return NextResponse.json({ application });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to update application" },
      { status: 400 }
    );
  }
}
