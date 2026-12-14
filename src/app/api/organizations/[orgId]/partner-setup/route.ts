import { NextRequest, NextResponse } from "next/server";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { assertCanManageOrganization } from "@/lib/organization-access-server";
import { appendOrganizationAuditEvent } from "@/lib/organization-audit-server";
import { completePartnerSetup, getPartnerSetupStatus } from "@/lib/partner-setup-server";

export const dynamic = "force-dynamic";

/** First-login partner setup status (branding / SMTP / legal documents). */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const decoded = await verifyBearerToken(request);
    const { orgId } = await context.params;
    const organizationId = String(orgId || "").trim();
    const access = await assertCanManageOrganization(decoded?.uid, organizationId);
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }
    if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
      return NextResponse.json({ error: "Invalid organization." }, { status: 400 });
    }
    const status = await getPartnerSetupStatus(organizationId);
    return NextResponse.json({ success: true, status });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load setup status" },
      { status: 500 }
    );
  }
}

/** Mark setup finished (requires branding + all three legal documents). */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const decoded = await verifyBearerToken(request);
    const { orgId } = await context.params;
    const organizationId = String(orgId || "").trim();
    const access = await assertCanManageOrganization(decoded?.uid, organizationId);
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }
    if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
      return NextResponse.json({ error: "Invalid organization." }, { status: 400 });
    }

    const body = await request.json().catch(() => ({}));
    if (String(body.action || "complete") !== "complete") {
      return NextResponse.json({ error: "Unknown action." }, { status: 400 });
    }

    const before = await getPartnerSetupStatus(organizationId);
    const status = await completePartnerSetup(organizationId, access.uid);
    if (!before.completed) {
      await appendOrganizationAuditEvent({
        organizationId,
        type: "org_partner_setup_completed",
        action: "complete_setup",
        description: "Partner first-login setup completed",
        actorUserId: access.uid,
      }).catch(() => undefined);
    }
    return NextResponse.json({ success: true, status });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to complete setup" },
      { status: 400 }
    );
  }
}
