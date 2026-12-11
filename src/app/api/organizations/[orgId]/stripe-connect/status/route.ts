import { NextRequest, NextResponse } from "next/server";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { assertCanManageOrganization } from "@/lib/organization-access-server";
import { refreshOrganizationStripeConnect } from "@/lib/stripe-connect-server";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

export const dynamic = "force-dynamic";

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
