import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { startOrganizationStripeConnect } from "@/lib/stripe-connect-server";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

export const dynamic = "force-dynamic";

async function assertPlatformAdmin(uid: string): Promise<boolean> {
  const snap = await adminDb().collection("users").doc(uid).get();
  const data = snap.data() || {};
  const role = String(data.role || "").toLowerCase();
  const roles = Array.isArray(data.roles) ? data.roles.map((r: unknown) => String(r).toLowerCase()) : [];
  return role === "admin" || roles.includes("admin");
}

export async function POST(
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

    const orgSnap = await adminDb().collection("organizations").doc(organizationId).get();
    if (!orgSnap.exists) {
      return NextResponse.json({ error: "Organization not found." }, { status: 404 });
    }
    const org = orgSnap.data() || {};

    const origin =
      request.headers.get("origin") ||
      process.env.NEXT_PUBLIC_APP_URL ||
      "https://prepcorex.com";
    const returnUrl = `${origin.replace(/\/$/, "")}/admin/dashboard/organizations?stripeConnect=return&orgId=${encodeURIComponent(organizationId)}`;
    const refreshUrl = `${origin.replace(/\/$/, "")}/admin/dashboard/organizations?stripeConnect=refresh&orgId=${encodeURIComponent(organizationId)}`;

    const result = await startOrganizationStripeConnect({
      organizationId,
      returnUrl,
      refreshUrl,
      actorUserId: decoded.uid,
      businessName: typeof org.name === "string" ? org.name : null,
      email: typeof org.ownerEmail === "string" ? org.ownerEmail : null,
    });

    return NextResponse.json({ success: true, ...result });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to start Stripe Connect" },
      { status: 500 }
    );
  }
}
