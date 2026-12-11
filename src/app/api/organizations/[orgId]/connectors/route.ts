import { NextRequest, NextResponse } from "next/server";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { assertCanManageOrganization } from "@/lib/organization-access-server";
import {
  disconnectOrganizationGoogleDrive,
  getOrganizationConnectors,
  saveOrganizationSmtpConnector,
  testOrganizationSmtp,
} from "@/lib/organization-connectors-server";
import { appendOrganizationAuditEvent } from "@/lib/organization-audit-server";

export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const decoded = await verifyBearerToken(_request);
    const { orgId } = await context.params;
    const organizationId = String(orgId || "").trim();
    const access = await assertCanManageOrganization(decoded?.uid, organizationId);
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }
    if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
      return NextResponse.json({ error: "Invalid organization." }, { status: 400 });
    }
    const connectors = await getOrganizationConnectors(organizationId);
    return NextResponse.json({ success: true, connectors });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load connectors" },
      { status: 500 }
    );
  }
}

export async function PUT(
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
    const action = String(body.action || "save_smtp").trim();

    if (action === "save_smtp") {
      const smtp = await saveOrganizationSmtpConnector({
        organizationId,
        enabled: Boolean(body.enabled),
        host: String(body.host || ""),
        port: Number(body.port) || 587,
        secure: Boolean(body.secure),
        user: String(body.user || ""),
        fromEmail: String(body.fromEmail || ""),
        fromName: String(body.fromName || ""),
        password: body.password != null ? String(body.password) : null,
        actorUserId: access.uid,
      });
      await appendOrganizationAuditEvent({
        organizationId,
        type: "org_connectors_updated",
        action: "save_smtp",
        description: `SMTP connector ${smtp.enabled ? "enabled" : "disabled"}`,
        actorUserId: access.uid,
      });
      return NextResponse.json({ success: true, smtp });
    }

    if (action === "test_smtp") {
      const to = String(body.to || "").trim();
      if (!to) {
        return NextResponse.json({ error: "Test recipient email is required." }, { status: 400 });
      }
      await testOrganizationSmtp(organizationId, to);
      return NextResponse.json({ success: true, message: "Test email sent." });
    }

    if (action === "disconnect_drive") {
      await disconnectOrganizationGoogleDrive(organizationId);
      await appendOrganizationAuditEvent({
        organizationId,
        type: "org_connectors_updated",
        action: "disconnect_drive",
        description: "Google Drive disconnected",
        actorUserId: access.uid,
      });
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Connector update failed" },
      { status: 500 }
    );
  }
}
