import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, requireFullAdmin } from "@/lib/api-admin-auth";
import {
  getWhiteLabelApplication,
  getWhiteLabelApplicationAdmin,
  updateWhiteLabelApplication,
} from "@/lib/white-label-partner-applications-server";
import {
  sendWhiteLabelDeclinedEmail,
  sendWhiteLabelInReviewEmail,
} from "@/lib/white-label-partner-email";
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
    const declineReason =
      body.declineReason != null ? String(body.declineReason).trim() : undefined;
    if (status === "declined" && !declineReason) {
      return NextResponse.json({ error: "A decline reason is required." }, { status: 400 });
    }

    const previous = await getWhiteLabelApplication(id);
    if (!previous) {
      return NextResponse.json({ error: "Application not found." }, { status: 404 });
    }

    const application = await updateWhiteLabelApplication(
      id,
      {
        status,
        adminNotes: body.adminNotes != null ? String(body.adminNotes) : undefined,
        declineReason,
      },
      { uid: auth.uid, name: auth.name }
    );

    try {
      if (status === "in_review" && previous.status !== "in_review") {
        await sendWhiteLabelInReviewEmail(application);
      }
      if (status === "declined" && previous.status !== "declined" && declineReason) {
        await sendWhiteLabelDeclinedEmail(application, declineReason);
      }
    } catch (emailError) {
      console.error("[white-label application email]", emailError);
    }

    return NextResponse.json({ application });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to update application" },
      { status: 400 }
    );
  }
}
