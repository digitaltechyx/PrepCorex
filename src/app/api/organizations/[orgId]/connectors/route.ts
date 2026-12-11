import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import {
  disconnectOrganizationGoogleDrive,
  getOrganizationConnectors,
  saveOrganizationSmtpConnector,
  testOrganizationSmtp,
} from "@/lib/organization-connectors-server";
import { appendOrganizationAuditEvent } from "@/lib/organization-audit-server";

export const dynamic = "force-dynamic";

async function assertPlatformAdmin(uid: string): Promise<boolean> {
  const snap = await adminDb().collection("users").doc(uid).get();
  const data = snap.data() || {};
  const role = String(data.role || "").toLowerCase();
  const roles = Array.isArray(data.roles) ? data.roles.map((r: unknown) => String(r).toLowerCase()) : [];
  return role === "admin" || roles.includes("admin");
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const decoded = await verifyBearerToken(_request);
    if (!decoded?.uid || !(await assertPlatformAdmin(decoded.uid))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const { orgId } = await context.params;
    const organizationId = String(orgId || "").trim();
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
    if (!decoded?.uid || !(await assertPlatformAdmin(decoded.uid))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const { orgId } = await context.params;
    const organizationId = String(orgId || "").trim();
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
        actorUserId: decoded.uid,
      });
      await appendOrganizationAuditEvent({
        organizationId,
        type: "org_connectors_updated",
        action: "save_smtp",
        description: `SMTP connector ${smtp.enabled ? "enabled" : "disabled"}`,
        actorUserId: decoded.uid,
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
        actorUserId: decoded.uid,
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
