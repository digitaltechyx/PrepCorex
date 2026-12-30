import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { buildAccountApprovedEmail } from "@/lib/account-email-templates";
import { adminDb } from "@/lib/firebase-admin";
import { MASTER_ORGANIZATION_ID, ORGANIZATIONS_COLLECTION } from "@/lib/organization-constants";
import { resolveAppDisplayName } from "@/lib/organization-branding";
import { getDefaultFeaturesForRole } from "@/lib/permissions";
import { friendlySmtpErrorMessage, getAppLoginUrl, sendTransactionalEmail } from "@/lib/smtp-send";
import { resolveWhiteLabelEmailContext } from "@/lib/white-label-email-context-server";
import type { AuditRequestMeta } from "@/lib/user-audit-request-meta";
import { appendUserAuditEvent } from "@/lib/user-audit-trail-server";
import type { UserRole } from "@/types";

function normalizeRoles(data: FirebaseFirestore.DocumentData): UserRole[] {
  const normalize = (v: unknown): UserRole | null => {
    const s = String(v || "")
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    if (s === "admin") return "admin";
    if (s === "sub_admin" || s === "subadmin") return "sub_admin";
    if (s === "commission_agent" || s === "commissionagent") return "commission_agent";
    if (s === "user") return "user";
    if (s === "warehouse_operator" || s === "warehouseoperator") return "warehouse_operator";
    return null;
  };

  if (Array.isArray(data.roles)) {
    return data.roles.map(normalize).filter(Boolean) as UserRole[];
  }
  const single = normalize(data.role);
  return single ? [single] : ["user"];
}

function isClientPortalUser(roles: UserRole[]): boolean {
  return roles.includes("user");
}

export type ApproveUserResult = {
  emailSent: boolean;
  emailError?: string;
};

export type ApproveUserAuditContext = {
  meta?: AuditRequestMeta;
  performedByUid?: string;
  /** Partner-aware login URL (defaults to platform NEXT_PUBLIC_APP_URL). */
  loginUrl?: string | null;
  appHost?: string | null;
};

export async function approveUserAccount(
  uid: string,
  auditContext?: ApproveUserAuditContext
): Promise<ApproveUserResult> {
  const ref = adminDb().collection("users").doc(uid);
  const snap = await ref.get();
  if (!snap.exists) {
    throw new Error("User not found.");
  }

  const user = snap.data()!;
  if (user.status === "approved") {
    throw new Error("User is already approved.");
  }
  if (user.status === "deleted") {
    throw new Error("Restore the user before approving.");
  }

  const roles = normalizeRoles(user);
  const affiliateOrgId = String(user.organizationId || "").trim();
  const orgRole = String(user.organizationRole || "").trim();
  const isPartnerOperator =
    orgRole === "org_owner" || orgRole === "org_admin" || orgRole === "org_staff";
  const isCommissionOnly =
    roles.includes("commission_agent") && !roles.includes("user") && String(user.role || "") === "commission_agent";
  if (
    affiliateOrgId &&
    affiliateOrgId !== MASTER_ORGANIZATION_ID &&
    !isPartnerOperator &&
    !isCommissionOnly
  ) {
    const { assertClientSeatAvailableForApproval } = await import("@/lib/org-usage-limits-server");
    await assertClientSeatAvailableForApproval(affiliateOrgId, uid);
  }
  if (roles.includes("commission_agent") && affiliateOrgId && affiliateOrgId !== MASTER_ORGANIZATION_ID) {
    const orgSnap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(affiliateOrgId).get();
    const pack = orgSnap.data()?.featurePack;
    const allowed = Array.isArray(pack?.allowedFeatures) ? pack.allowedFeatures : [];
    if (!allowed.includes("manage_affiliate")) {
      throw new Error("Please contact the sales team to unlock affiliate onboarding.");
    }
    const { assertAffiliateSlotAvailable } = await import("@/lib/org-usage-limits-server");
    await assertAffiliateSlotAvailable(affiliateOrgId, uid);
  }
  const updateData: Record<string, unknown> = {
    status: "approved",
    approvedAt: FieldValue.serverTimestamp(),
  };

  if (!Array.isArray(user.roles) || user.roles.length === 0) {
    updateData.roles = roles;
  }

  const existingFeatures = Array.isArray(user.features) ? user.features : [];
  if (existingFeatures.length === 0 && !isClientPortalUser(roles)) {
    const defaultFeatures: string[] = [];
    for (const role of roles) {
      for (const feature of getDefaultFeaturesForRole(role)) {
        if (!defaultFeatures.includes(feature)) defaultFeatures.push(feature);
      }
    }
    if (defaultFeatures.length > 0) {
      updateData.features = defaultFeatures;
    }
  }

  await ref.set(updateData, { merge: true });

  try {
    await appendUserAuditEvent(uid, {
      type: "account_approved",
      description: "Account approved by administrator.",
      meta: auditContext?.meta,
      performedByUid: auditContext?.performedByUid ?? null,
    });
  } catch (err) {
    console.error("[approveUserAccount] audit log failed:", err);
  }

  const to = String(user.email || "").trim();
  if (!to) {
    return { emailSent: false, emailError: "User has no email address on file." };
  }

  const organizationId = String(user.organizationId || "").trim() || null;
  const partnerOrgId =
    organizationId && organizationId !== MASTER_ORGANIZATION_ID ? organizationId : null;

  let brandName = "PrepCorex";
  if (partnerOrgId) {
    try {
      const orgSnap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(partnerOrgId).get();
      if (orgSnap.exists) {
        const org = orgSnap.data() || {};
        brandName = resolveAppDisplayName(
          (org.branding as { appName?: string } | null) || null,
          String(org.name || partnerOrgId)
        );
      }
    } catch (err) {
      console.error("[approveUserAccount] org branding lookup failed:", err);
    }
  }

  try {
    const mail = buildAccountApprovedEmail({
      contactName: String(user.name || "there"),
      companyName: String(user.companyName || "your company"),
      loginUrl:
        String(auditContext?.loginUrl || "").trim() ||
        (partnerOrgId ? (await resolveWhiteLabelEmailContext(partnerOrgId))?.loginUrl : "") ||
        getAppLoginUrl(),
      brandName,
      whiteLabel: Boolean(partnerOrgId),
    });
    await sendTransactionalEmail({
      to,
      fromName: brandName,
      organizationId: partnerOrgId,
      appHost: auditContext?.appHost || null,
      userId: uid,
      ...mail,
    });
    await ref.set({ approvalEmailSentAt: Timestamp.now() }, { merge: true });
    return { emailSent: true };
  } catch (err) {
    const message = friendlySmtpErrorMessage(err);
    console.error("[approveUserAccount] email failed:", message);
    return { emailSent: false, emailError: message };
  }
}
