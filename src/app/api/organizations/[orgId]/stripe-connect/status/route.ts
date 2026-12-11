import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { refreshOrganizationStripeConnect } from "@/lib/stripe-connect-server";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

export const dynamic = "force-dynamic";

async function assertPlatformAdmin(uid: string): Promise<boolean> {
  const snap = await adminDb().collection("users").doc(uid).get();
  const data = snap.data() || {};
  const role = String(data.role || "").toLowerCase();
  const roles = Array.isArray(data.roles) ? data.roles.map((r: unknown) => String(r).toLowerCase()) : [];
  return role === "admin" || roles.includes("admin");
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const decoded = await verifyBearerToken(request);
    if (!decoded?.uid) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (!(await assertPlatformAdmin(decoded.uid))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { orgId } = await context.params;
    const organizationId = String(orgId || "").trim();
    if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
      return NextResponse.json(
        { error: "Invalid organization for Stripe Connect." },
        { status: 400 }
      );
    }

    const stripeConnect = await refreshOrganizationStripeConnect(organizationId);
    return NextResponse.json({ success: true, stripeConnect });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to refresh Stripe Connect" },
      { status: 500 }
    );
  }
}
