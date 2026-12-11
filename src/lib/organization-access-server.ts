import { adminDb } from "@/lib/firebase-admin";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { canCoManageOrganization } from "@/lib/organization-agency-staff-server";

export type OrganizationAccessRole = "platform_admin" | "org_operator" | "agency_staff";

export type OrganizationAccessResult =
  | { ok: true; uid: string; role: OrganizationAccessRole }
  | { ok: false; status: 401 | 403; error: string };

function isPlatformAdminDoc(data: FirebaseFirestore.DocumentData | undefined): boolean {
  if (!data) return false;
  const role = String(data.role || "").toLowerCase();
  const roles = Array.isArray(data.roles)
    ? data.roles.map((r: unknown) => String(r).toLowerCase())
    : [];
  return role === "admin" || roles.includes("admin");
}

function isOrgOperatorOf(
  data: FirebaseFirestore.DocumentData | undefined,
  organizationId: string
): boolean {
  if (!data) return false;
  const userOrg = String(data.organizationId || "").trim();
  if (userOrg !== organizationId) return false;
  const orgRole = String(data.organizationRole || "").trim();
  return orgRole === "org_owner" || orgRole === "org_admin" || orgRole === "org_staff";
}

/**
 * Platform PrepCorex admin, partner operator of this org, or active Agency staff.
 * Never grants cross-org access.
 */
export async function assertCanManageOrganization(
  uid: string | null | undefined,
  organizationIdRaw: string | null | undefined
): Promise<OrganizationAccessResult> {
  const userId = String(uid || "").trim();
  if (!userId) return { ok: false, status: 401, error: "Unauthorized" };

  const organizationId = String(organizationIdRaw || "").trim();
  if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
    return { ok: false, status: 403, error: "Invalid organization." };
  }

  const snap = await adminDb().collection("users").doc(userId).get();
  const data = snap.data();
  if (!snap.exists || !data) {
    return { ok: false, status: 403, error: "Forbidden" };
  }

  if (isPlatformAdminDoc(data)) {
    return { ok: true, uid: userId, role: "platform_admin" };
  }

  if (isOrgOperatorOf(data, organizationId)) {
    return { ok: true, uid: userId, role: "org_operator" };
  }

  if (await canCoManageOrganization(userId, organizationId)) {
    return { ok: true, uid: userId, role: "agency_staff" };
  }

  return { ok: false, status: 403, error: "Forbidden" };
}

export async function assertPlatformAdminOnly(
  uid: string | null | undefined
): Promise<OrganizationAccessResult> {
  const userId = String(uid || "").trim();
  if (!userId) return { ok: false, status: 401, error: "Unauthorized" };
  const snap = await adminDb().collection("users").doc(userId).get();
  if (!isPlatformAdminDoc(snap.data())) {
    return { ok: false, status: 403, error: "Forbidden" };
  }
  return { ok: true, uid: userId, role: "platform_admin" };
}
