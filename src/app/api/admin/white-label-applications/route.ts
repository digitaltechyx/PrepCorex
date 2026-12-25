import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api-admin-auth";
import {
  listWhiteLabelApplications,
  processWhiteLabelSetupReminders,
} from "@/lib/white-label-partner-applications-server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  try {
    const applications = await listWhiteLabelApplications();
    // Opportunistic reminder pass while an admin is already reading this small collection.
    void processWhiteLabelSetupReminders().catch((error) => {
      console.error("[white-label reminders]", error);
    });
    return NextResponse.json({ applications });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load applications" },
      { status: 500 }
    );
  }
}
