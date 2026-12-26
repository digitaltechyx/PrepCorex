import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { adminDb } from "@/lib/firebase-admin";
import { MASTER_ORGANIZATION_ID, ORGANIZATIONS_COLLECTION } from "@/lib/organization-constants";
import { assertCanManageOrganization } from "@/lib/organization-access-server";
import { appendOrganizationAuditEvent } from "@/lib/organization-audit-server";
import { normalizeBrandingAssetUrl } from "@/lib/organization-branding";
import { publicStripeApiConnector } from "@/lib/org-stripe-keys-server";

export const dynamic = "force-dynamic";

/** Partner-safe org settings (branding). Pack / status / domain stay PrepCorex-only. */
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

    const snap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(organizationId).get();
    if (!snap.exists) {
      return NextResponse.json({ error: "Organization not found." }, { status: 404 });
    }
    const data = snap.data() || {};
    return NextResponse.json({
      success: true,
      organization: {
        id: organizationId,
        name: data.name || organizationId,
        model: data.model || "subscription",
        status: data.status || "draft",
        primaryDomain: data.primaryDomain || null,
        domainVerified: Boolean(data.domainVerified),
        branding: data.branding || null,
        partnerSetupCompletedAt:
          typeof data.partnerSetupCompletedAt?.toDate === "function"
            ? data.partnerSetupCompletedAt.toDate().toISOString()
            : null,
        stripeConnect: data.stripeConnect || null,
        connectors: {
          smtp: data.connectors?.smtp
            ? {
                enabled: Boolean(data.connectors.smtp.enabled),
                host: data.connectors.smtp.host || "",
                port: data.connectors.smtp.port || 587,
                secure: Boolean(data.connectors.smtp.secure),
                user: data.connectors.smtp.user || "",
                fromEmail: data.connectors.smtp.fromEmail || "",
                fromName: data.connectors.smtp.fromName || "",
                hasPassword: Boolean(
                  data.connectors.smtp.passwordEnc ||
                    data.connectors.smtp.passwordEncrypted ||
                    data.connectors.smtp.password
                ),
              }
            : null,
          googleDrive: data.connectors?.googleDrive
            ? {
                connected: Boolean(
                  data.connectors.googleDrive.refreshTokenEnc ||
                    data.connectors.googleDrive.refreshTokenEncrypted ||
                    data.connectors.googleDrive.refreshToken
                ),
                email: data.connectors.googleDrive.email || null,
              }
            : null,
          stripe: publicStripeApiConnector(
            data.connectors?.stripe && typeof data.connectors.stripe === "object"
              ? (data.connectors.stripe as Record<string, unknown>)
              : null
          ),
        },
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load settings" },
      { status: 500 }
    );
  }
}

export async function PATCH(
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
    const brandingRaw = body.branding && typeof body.branding === "object" ? body.branding : null;
    if (!brandingRaw) {
      return NextResponse.json({ error: "branding is required." }, { status: 400 });
    }

    const branding = {
      appName: brandingRaw.appName != null ? String(brandingRaw.appName).trim() || null : null,
      logoUrl: brandingRaw.logoUrl != null ? normalizeBrandingAssetUrl(String(brandingRaw.logoUrl)) : null,
      faviconUrl:
        brandingRaw.faviconUrl != null ? normalizeBrandingAssetUrl(String(brandingRaw.faviconUrl)) : null,
      primaryColor:
        brandingRaw.primaryColor != null ? String(brandingRaw.primaryColor).trim() || null : null,
      emailFromName:
        brandingRaw.emailFromName != null ? String(brandingRaw.emailFromName).trim() || null : null,
      loginTagline:
        brandingRaw.loginTagline != null ? String(brandingRaw.loginTagline).trim() || null : null,
      supportEmail:
        brandingRaw.supportEmail != null ? String(brandingRaw.supportEmail).trim() || null : null,
    };

    if (branding.primaryColor && !/^#[0-9a-fA-F]{6}$/.test(branding.primaryColor)) {
      return NextResponse.json(
        { error: "Primary color must be a hex value like #0f2744." },
        { status: 400 }
      );
    }
    for (const [label, url] of [
      ["Logo URL", branding.logoUrl],
      ["Favicon URL", branding.faviconUrl],
    ] as const) {
      if (url && !/^https?:\/\//i.test(url) && !url.startsWith("/")) {
        return NextResponse.json(
          { error: `${label} must start with https:// (or upload a file instead).` },
          { status: 400 }
        );
      }
    }
    if (branding.supportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(branding.supportEmail)) {
      return NextResponse.json({ error: "Support email is not a valid email address." }, { status: 400 });
    }

    await adminDb()
      .collection(ORGANIZATIONS_COLLECTION)
      .doc(organizationId)
      .set(
        {
          branding,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

    await appendOrganizationAuditEvent({
      organizationId,
      type: "org_branding_updated",
      action: "update_branding",
      description: "Updated organization branding",
      actorUserId: access.uid,
    });

    return NextResponse.json({ success: true, branding });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to update settings" },
      { status: 500 }
    );
  }
}
