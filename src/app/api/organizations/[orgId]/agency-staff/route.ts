import { NextRequest, NextResponse } from "next/server";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { adminDb } from "@/lib/firebase-admin";
import {
  assignAgencyStaff,
  listAgencyStaff,
  revokeAgencyStaff,
} from "@/lib/organization-agency-staff-server";
import type { AgencyStaffRole } from "@/types";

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
    const staff = await listAgencyStaff(orgId);
    return NextResponse.json({ success: true, staff });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to list agency staff" },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const decoded = await verifyBearerToken(request);
    if (!decoded?.uid || !(await assertPlatformAdmin(decoded.uid))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const { orgId } = await context.params;
    const body = await request.json().catch(() => ({}));
    const userId = String(body.userId || "").trim();
    const role = String(body.role || "ops").trim() as AgencyStaffRole;
    if (!userId) {
      return NextResponse.json({ error: "userId is required." }, { status: 400 });
    }
    const staff = await assignAgencyStaff({
      organizationId: orgId,
      userId,
      role,
      actorUserId: decoded.uid,
    });
    return NextResponse.json({ success: true, staff });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to assign agency staff" },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const decoded = await verifyBearerToken(request);
    if (!decoded?.uid || !(await assertPlatformAdmin(decoded.uid))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    const { orgId } = await context.params;
    const body = await request.json().catch(() => ({}));
    const userId =
      String(body.userId || "").trim() ||
      String(request.nextUrl.searchParams.get("userId") || "").trim();
    if (!userId) {
      return NextResponse.json({ error: "userId is required." }, { status: 400 });
    }
    await revokeAgencyStaff({
      organizationId: orgId,
      userId,
      actorUserId: decoded.uid,
    });
    return NextResponse.json({ success: true });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to revoke agency staff" },
      { status: 500 }
    );
  }
}
