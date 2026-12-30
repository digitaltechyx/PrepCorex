import { NextRequest, NextResponse } from "next/server";
import { Timestamp } from "firebase-admin/firestore";
import {
  buildAccountApprovedEmail,
  buildWelcomeAccountEmail,
} from "@/lib/account-email-templates";
import { requireAdminOrSameOrgOperator, verifyBearerToken } from "@/lib/api-admin-auth";
import { requestOriginFromHost } from "@/lib/auth-action-link";
import { adminDb } from "@/lib/firebase-admin";
import { resolveAppDisplayName } from "@/lib/organization-branding";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";
import { getAppLoginUrl, sendTransactionalEmail } from "@/lib/smtp-send";
import { resolveWhiteLabelEmailContext } from "@/lib/white-label-email-context-server";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const type = String(body.type || "").trim();

    const host = readAppHostFromHeaders(request.headers);
    const resolved = await resolveOrganizationForHost(host);
    const origin = requestOriginFromHost(request, host || "prepcorex.com");
    let brandName = resolved.ok
      ? resolveAppDisplayName(resolved.organization.branding, resolved.organization.name)
      : "PrepCorex";
    const hostOrgId =
      resolved.ok &&
      !resolved.organization.isMaster &&
      resolved.organization.id !== MASTER_ORGANIZATION_ID
        ? resolved.organization.id
        : null;

    if (type === "welcome") {
      const decoded = await verifyBearerToken(request);
      if (!decoded?.uid) {
        return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
      }

      const userSnap = await adminDb().collection("users").doc(decoded.uid).get();
      if (!userSnap.exists) {
        return NextResponse.json({ error: "User not found" }, { status: 404 });
      }

      const user = userSnap.data()!;
      if (user.status !== "pending") {
        return NextResponse.json({ error: "Welcome email not applicable" }, { status: 400 });
      }

      const createdAt = user.createdAt;
      let createdMs = Date.now();
      if (createdAt instanceof Timestamp) createdMs = createdAt.toMillis();
      else if (createdAt instanceof Date) createdMs = createdAt.getTime();
      else if (typeof createdAt === "string") createdMs = new Date(createdAt).getTime();

      if (Date.now() - createdMs > 15 * 60 * 1000) {
        return NextResponse.json({ error: "Registration window expired" }, { status: 400 });
      }

      const contactName = String(body.contactName || user.name || "there");
      const companyName = String(body.companyName || user.companyName || "your company");
      const to = String(body.email || user.email || decoded.email || "").trim();
      if (!to) {
        return NextResponse.json({ error: "Missing recipient email" }, { status: 400 });
      }

      const userOrg = String(user.organizationId || "").trim();
      const organizationId =
        hostOrgId ||
        (userOrg && userOrg !== MASTER_ORGANIZATION_ID ? userOrg : null);
      if (organizationId) {
        const partner = await resolveWhiteLabelEmailContext(organizationId);
        if (partner?.brandName) brandName = partner.brandName;
      }

      const mail = buildWelcomeAccountEmail({
        contactName,
        companyName,
        loginUrl: `${origin}/login`,
        brandName,
        whiteLabel: Boolean(organizationId),
      });
      await sendTransactionalEmail({
        to,
        fromName: brandName,
        organizationId,
        appHost: host,
        userId: decoded.uid,
        ...mail,
      });
      return NextResponse.json({ success: true });
    }

    if (type === "approved") {
      const userId = String(body.userId || "").trim();
      if (userId) {
        const auth = await requireAdminOrSameOrgOperator(request, userId);
        if (!auth.ok) {
          return NextResponse.json({ error: auth.error }, { status: auth.status });
        }
      } else {
        // Legacy body without userId — platform admin only.
        const { requireAdmin } = await import("@/lib/api-admin-auth");
        const auth = await requireAdmin(request);
        if (!auth.ok) {
          return NextResponse.json({ error: auth.error }, { status: auth.status });
        }
      }

      const to = String(body.email || "").trim();
      const contactName = String(body.contactName || "there").trim();
      const companyName = String(body.companyName || "your company").trim();

      if (!to) {
        return NextResponse.json({ error: "Missing recipient email" }, { status: 400 });
      }

      let organizationId = hostOrgId;
      if (userId) {
        const snap = await adminDb().collection("users").doc(userId).get();
        const userOrg = String(snap.data()?.organizationId || "").trim();
        if (userOrg && userOrg !== MASTER_ORGANIZATION_ID) organizationId = userOrg;
      }
      const partner = organizationId ? await resolveWhiteLabelEmailContext(organizationId) : null;
      if (partner?.brandName) brandName = partner.brandName;

      const mail = buildAccountApprovedEmail({
        contactName,
        companyName,
        loginUrl: partner?.loginUrl || (hostOrgId ? `${origin}/login` : getAppLoginUrl()),
        brandName,
        whiteLabel: Boolean(organizationId),
      });
      await sendTransactionalEmail({
        to,
        fromName: brandName,
        organizationId,
        appHost: host,
        userId: userId || null,
        ...mail,
      });

      if (userId) {
        await adminDb().collection("users").doc(userId).set(
          { approvalEmailSentAt: Timestamp.now() },
          { merge: true }
        );
      }

      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: "Invalid email type" }, { status: 400 });
  } catch (e) {
    console.error("[Account email]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to send email" },
      { status: 500 }
    );
  }
}
