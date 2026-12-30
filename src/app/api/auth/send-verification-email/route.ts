import { NextRequest, NextResponse } from "next/server";
import { buildEmailVerificationEmail } from "@/lib/account-email-templates";
import { verifyBearerToken } from "@/lib/api-admin-auth";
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
import { resolveAppDisplayName } from "@/lib/organization-branding";
import { friendlySmtpErrorMessage, sendTransactionalEmail } from "@/lib/smtp-send";
import { resolveWhiteLabelEmailContext } from "@/lib/white-label-email-context-server";

export const dynamic = "force-dynamic";

const RESEND_COOLDOWN_MS = 60 * 1000;

export async function POST(request: NextRequest) {
  try {
    const decoded = await verifyBearerToken(request);
    if (!decoded?.uid || !decoded.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (decoded.email_verified) {
      return NextResponse.json({ error: "Email is already verified." }, { status: 400 });
    }

    const userSnap = await adminDb().collection("users").doc(decoded.uid).get();
    const userData = userSnap.exists ? userSnap.data() : null;
    if (userData?.emailVerificationRequired !== true) {
      return NextResponse.json({ error: "Email verification is not required for this account." }, { status: 400 });
    }

    const lastSent = userData?.lastVerificationEmailSentAt;
    const lastSentMs =
      lastSent && typeof lastSent === "object" && typeof lastSent.toMillis === "function"
        ? lastSent.toMillis()
        : lastSent instanceof Date
          ? lastSent.getTime()
          : 0;
    const elapsedMs = lastSentMs ? Date.now() - lastSentMs : Number.POSITIVE_INFINITY;
    if (elapsedMs < RESEND_COOLDOWN_MS) {
      return NextResponse.json({
        success: true,
        throttled: true,
        cooldownSeconds: Math.ceil((RESEND_COOLDOWN_MS - elapsedMs) / 1000),
      });
    }

    const host = readAppHostFromHeaders(request.headers);
    const resolved = await resolveOrganizationForHost(host);
    const origin = requestOriginFromHost(request, host || "prepcorex.com");
    const continueUrl = `${origin}/login?verified=1`;
    const organizationId =
      resolved.ok &&
      !resolved.organization.isMaster &&
      resolved.organization.id !== MASTER_ORGANIZATION_ID
        ? resolved.organization.id
        : String(userData?.organizationId || "").trim() || null;
    const partnerOrgId =
      organizationId && organizationId !== MASTER_ORGANIZATION_ID ? organizationId : null;
    const partner = partnerOrgId ? await resolveWhiteLabelEmailContext(partnerOrgId) : null;
    const brandName =
      partner?.brandName ||
      (resolved.ok
        ? resolveAppDisplayName(resolved.organization.branding, resolved.organization.name)
        : "PrepCorex");

    const firebaseLink = await adminAuth().generateEmailVerificationLink(decoded.email, {
      url: continueUrl,
      handleCodeInApp: false,
    });
    const verificationUrl = rewriteFirebaseAuthLinkToAppOrigin(firebaseLink, origin);

    const mail = buildEmailVerificationEmail({
      contactName: String(userData?.name || decoded.name || ""),
      verificationUrl,
      brandName,
      whiteLabel: Boolean(partnerOrgId),
    });

    await sendTransactionalEmail({
      to: decoded.email,
      fromName: brandName,
      organizationId: partnerOrgId,
      appHost: host,
      userId: decoded.uid,
      ...mail,
    });

    await adminDb().collection("users").doc(decoded.uid).set(
      {
        lastVerificationEmailSentAt: new Date(),
      },
      { merge: true }
    );

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error("[POST /api/auth/send-verification-email]", e);
    const message = friendlySmtpErrorMessage(e);
    if (message.includes("already requested recently")) {
      return NextResponse.json(
        { error: message },
        { status: 429 }
      );
    }
    return NextResponse.json(
      { error: message },
      { status: 500 }
    );
  }
}
