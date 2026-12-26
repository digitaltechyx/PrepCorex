import { NextRequest, NextResponse } from "next/server";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { assertCanManageOrganization } from "@/lib/organization-access-server";
import { appendOrganizationAuditEvent } from "@/lib/organization-audit-server";
import {
  disconnectOrganizationStripeApiKeys,
  getOrganizationStripeApiConnector,
  reverifyOrganizationStripeApiKeys,
  saveOrganizationStripeApiKeys,
} from "@/lib/org-stripe-keys-server";

export const dynamic = "force-dynamic";

async function requireOrgAccess(request: NextRequest, orgId: string) {
  const decoded = await verifyBearerToken(request);
  const organizationId = String(orgId || "").trim();
  const access = await assertCanManageOrganization(decoded?.uid, organizationId);
  if (!access.ok) {
    return { ok: false as const, response: NextResponse.json({ error: access.error }, { status: access.status }) };
  }
  if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
    return {
      ok: false as const,
      response: NextResponse.json({ error: "Invalid organization." }, { status: 400 }),
    };
  }
  return { ok: true as const, organizationId, uid: access.uid };
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const { orgId } = await context.params;
    const access = await requireOrgAccess(request, orgId);
    if (!access.ok) return access.response;
    const stripe = await getOrganizationStripeApiConnector(access.organizationId);
    return NextResponse.json({ success: true, stripe });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load Stripe keys." },
      { status: 500 }
    );
  }
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const { orgId } = await context.params;
    const access = await requireOrgAccess(request, orgId);
    if (!access.ok) return access.response;

    const body = await request.json().catch(() => ({}));
    const stripe = await saveOrganizationStripeApiKeys({
      organizationId: access.organizationId,
      publishableKey: String(body.publishableKey || ""),
      secretKey: body.secretKey != null ? String(body.secretKey) : null,
      actorUserId: access.uid,
    });

    await appendOrganizationAuditEvent({
      organizationId: access.organizationId,
      type: "org_stripe_updated",
      action: "connect_stripe_api_keys",
      description: "Connected partner Stripe API keys",
      actorUserId: access.uid,
      metadata: { mode: stripe.mode, accountName: stripe.accountName },
    });

    return NextResponse.json({ success: true, stripe });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Could not connect Stripe.";
    const status = /not found/i.test(message) ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const { orgId } = await context.params;
    const access = await requireOrgAccess(request, orgId);
    if (!access.ok) return access.response;
    const stripe = await reverifyOrganizationStripeApiKeys(access.organizationId);
    return NextResponse.json({ success: true, stripe });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Could not test Stripe keys.";
    const status = /not found/i.test(message) ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const { orgId } = await context.params;
    const access = await requireOrgAccess(request, orgId);
    if (!access.ok) return access.response;
    await disconnectOrganizationStripeApiKeys(access.organizationId);
    await appendOrganizationAuditEvent({
      organizationId: access.organizationId,
      type: "org_stripe_updated",
      action: "disconnect_stripe_api_keys",
      description: "Disconnected partner Stripe API keys",
      actorUserId: access.uid,
    });
    return NextResponse.json({ success: true, stripe: null });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Could not disconnect Stripe." },
      { status: 500 }
    );
  }
}
