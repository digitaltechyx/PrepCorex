import { NextRequest, NextResponse } from "next/server";
import { requireFullAdmin } from "@/lib/api-admin-auth";
import { linkWhiteLabelApplicationToOrganization } from "@/lib/white-label-partner-applications-server";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const auth = await requireFullAdmin(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  try {
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const application = await linkWhiteLabelApplicationToOrganization(
      id,
      String(body.organizationId || ""),
      { uid: auth.uid, name: auth.name }
    );
    return NextResponse.json({ success: true, application });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not link organization" },
      { status: 400 }
    );
  }
}
