import { NextRequest, NextResponse } from "next/server";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { adminDb } from "@/lib/firebase-admin";
import { listOrganizationAuditEvents } from "@/lib/organization-audit-server";

export const dynamic = "force-dynamic";

async function assertPlatformAdmin(uid: string): Promise<boolean> {
  const snap = await adminDb().collection("users").doc(uid).get();
  const data = snap.data() || {};
  const role = String(data.role || "").toLowerCase();
  const roles = Array.isArray(data.roles) ? data.roles.map((r: unknown) => String(r).toLowerCase()) : [];
  return (
    role === "admin" ||
    roles.includes("admin") ||
    role === "sub_admin" ||
    roles.includes("sub_admin")
  );
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const decoded = await verifyBearerToken(request);
    if (!decoded?.uid || !(await assertPlatformAdmin(decoded.uid))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const { orgId } = await context.params;
    const limit = Number(request.nextUrl.searchParams.get("limit") || 50) || 50;
    const events = await listOrganizationAuditEvents(orgId, limit);
    return NextResponse.json({ success: true, events });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load audit log" },
      { status: 500 }
    );
  }
}
