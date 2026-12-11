import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { assertCanManageOrganization } from "@/lib/organization-access-server";
import { startOrganizationStripeConnect } from "@/lib/stripe-connect-server";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

export const dynamic = "force-dynamic";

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
    const settingsReturn =
      access.role === "platform_admin"
        ? `/admin/dashboard/organizations?stripeConnect=return&orgId=${encodeURIComponent(organizationId)}`
        : `/admin/dashboard/organization-settings?stripeConnect=return`;
    const settingsRefresh =
      access.role === "platform_admin"
        ? `/admin/dashboard/organizations?stripeConnect=refresh&orgId=${encodeURIComponent(organizationId)}`
        : `/admin/dashboard/organization-settings?stripeConnect=refresh`;
    const returnUrl = `${origin.replace(/\/$/, "")}${settingsReturn}`;
    const refreshUrl = `${origin.replace(/\/$/, "")}${settingsRefresh}`;

    const result = await startOrganizationStripeConnect({
      organizationId,
      returnUrl,
      refreshUrl,
      actorUserId: access.uid,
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
