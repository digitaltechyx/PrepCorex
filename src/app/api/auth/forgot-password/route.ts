import { NextRequest, NextResponse } from "next/server";
import {
  requestOriginFromHost,
  rewriteFirebaseAuthLinkToAppOrigin,
} from "@/lib/auth-action-link";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";
import { sendTransactionalEmail, friendlySmtpErrorMessage } from "@/lib/smtp-send";
import { wrapWhiteLabelPlainEmailHtml } from "@/lib/white-label-email-footer";
import { resolveWhiteLabelEmailContext } from "@/lib/white-label-email-context-server";

export const dynamic = "force-dynamic";

/**
 * Partner-aware password reset.
 * Uses Admin SDK reset link + org SMTP (or platform SMTP) so emails are not Firebase/PrepCorex-branded
 * on partner hosts. Always returns a generic success body to avoid email enumeration.
 */
export async function POST(request: NextRequest) {
  const genericOk = NextResponse.json({
    ok: true,
    message:
      "If an account exists for that address, we sent a password reset link. It may take a minute to arrive.",
  });

  try {
    const body = await request.json().catch(() => ({}));
    const email = String(body.email || "")
      .trim()
      .toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return genericOk;
    }

    const host = readAppHostFromHeaders(request.headers);
    const resolved = await resolveOrganizationForHost(host);
    const organizationId = resolved.ok ? resolved.organization.id : null;
    const isMasterHost = Boolean(resolved.ok && resolved.organization.isMaster);
    let brandName = resolved.ok
      ? String(
          resolved.organization.branding?.emailFromName ||
            resolved.organization.branding?.appName ||
            resolved.organization.name ||
            "Support"
        ).trim()
      : "Support";

    let authUser;
    try {
      authUser = await adminAuth().getUserByEmail(email);
    } catch {
      return genericOk;
    }

    const profileSnap = await adminDb().collection("users").doc(authUser.uid).get();
    const profile = profileSnap.exists ? profileSnap.data() || {} : {};
    const userOrg = String(profile.organizationId || "").trim();

    // Partner hosts: only send reset for users bound to that org (or legacy empty → deny).
    if (organizationId && !isMasterHost && organizationId !== MASTER_ORGANIZATION_ID) {
      if (!userOrg || userOrg !== organizationId) {
        return genericOk;
      }
    }

    const origin = requestOriginFromHost(request, host || "prepcorex.com");
    const continueUrl = `${origin}/login`;

    let resetLink: string;
    try {
      const firebaseLink = await adminAuth().generatePasswordResetLink(email, {
        url: continueUrl,
        handleCodeInApp: false,
      });
      resetLink = rewriteFirebaseAuthLinkToAppOrigin(firebaseLink, origin);
    } catch (e) {
      console.error("[forgot-password] generatePasswordResetLink failed", e);
      return NextResponse.json(
        { error: "Unable to send reset email. Please try again." },
        { status: 500 }
      );
    }

    const partnerOrgId =
      organizationId && organizationId !== MASTER_ORGANIZATION_ID
        ? organizationId
        : userOrg && userOrg !== MASTER_ORGANIZATION_ID
          ? userOrg
          : null;
    if (partnerOrgId) {
      const partner = await resolveWhiteLabelEmailContext(partnerOrgId);
      if (partner?.brandName) brandName = partner.brandName;
    }
    const subject = `Reset your ${brandName} password`;
    const text = [
      `We received a request to reset the password for ${email}.`,
      "",
      `Open this link to choose a new password:`,
      resetLink,
      "",
      `If you did not request this, you can ignore this email.`,
      "",
      `— ${brandName}`,
    ].join("\n");
    const html = partnerOrgId
      ? wrapWhiteLabelPlainEmailHtml({
          title: "Reset your password",
          brandName,
          bodyText: [
            `We received a request to reset the password for ${email}.`,
            "",
            `Open this link to choose a new password:`,
            resetLink,
            "",
            `If you did not request this, you can ignore this email.`,
          ].join("\n"),
        })
      : `
      <div style="font-family:Arial,sans-serif;line-height:1.5;color:#111;max-width:560px">
        <h2 style="margin:0 0 12px">${brandName}</h2>
        <p>We received a request to reset the password for <strong>${email}</strong>.</p>
        <p style="margin:24px 0">
          <a href="${resetLink}" style="display:inline-block;background:#0f2744;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:600">
            Reset password
          </a>
        </p>
        <p style="font-size:13px;color:#555">Or copy this link:<br/><a href="${resetLink}">${resetLink}</a></p>
        <p style="font-size:13px;color:#555">If you did not request this, you can ignore this email.</p>
      </div>
    `;

    try {
      await sendTransactionalEmail({
        to: email,
        subject,
        text,
        html,
        fromName: brandName,
        organizationId: partnerOrgId,
        userId: authUser.uid,
        appHost: host,
      });
    } catch (e) {
      console.error("[forgot-password] send email failed", e);
      return NextResponse.json(
        { error: friendlySmtpErrorMessage(e) },
        { status: 500 }
      );
    }

    return genericOk;
  } catch (e) {
    console.error("[forgot-password]", e);
    return NextResponse.json(
      { error: "Unable to send reset email. Please try again." },
      { status: 500 }
    );
  }
}
