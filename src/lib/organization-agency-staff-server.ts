import { adminDb, adminFieldValue } from "@/lib/firebase-admin";
import {
  MASTER_ORGANIZATION_ID,
  ORGANIZATIONS_COLLECTION,
} from "@/lib/organization-constants";
import { appendOrganizationAuditEvent } from "@/lib/organization-audit-server";
import type { AgencyStaffRole, OrganizationAgencyStaff } from "@/types";

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function parseRole(v: unknown): AgencyStaffRole {
  const r = asString(v).toLowerCase();
  if (r === "admin" || r === "full" || r === "ops") return r;
  return "ops";
}

function mapStaff(uid: string, data: FirebaseFirestore.DocumentData): OrganizationAgencyStaff {
  return {
    uid,
    email: asString(data.email) || null,
    name: asString(data.name) || null,
    role: parseRole(data.role),
    active: data.active !== false,
    assignedAt: (data.assignedAt as OrganizationAgencyStaff["assignedAt"]) ?? null,
    assignedBy: asString(data.assignedBy) || null,
    revokedAt: (data.revokedAt as OrganizationAgencyStaff["revokedAt"]) ?? null,
    revokedBy: asString(data.revokedBy) || null,
  };
}

export async function assertAgencyOrganization(organizationId: string): Promise<{
  id: string;
  name: string;
  model: string;
  status: string;
}> {
  const id = asString(organizationId);
  if (!id || id === MASTER_ORGANIZATION_ID) {
    throw new Error("Invalid organization.");
  }
  const snap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(id).get();
  if (!snap.exists) throw new Error("Organization not found.");
  const data = snap.data() || {};
  if (String(data.model || "").toLowerCase() !== "agency") {
    throw new Error("Agency staff can only be assigned to Agency model organizations.");
  }
  return {
    id,
    name: asString(data.name) || id,
    model: "agency",
    status: asString(data.status) || "draft",
  };
}

/** Platform admin / sub_admin, or active agency assignee for this org. */
export async function canCoManageOrganization(
  actorUid: string,
  organizationId: string
): Promise<boolean> {
  const uid = asString(actorUid);
  const orgId = asString(organizationId);
  if (!uid || !orgId) return false;

  const userSnap = await adminDb().collection("users").doc(uid).get();
  const user = userSnap.data() || {};
  const role = String(user.role || "").toLowerCase();
  const roles = Array.isArray(user.roles)
    ? user.roles.map((r: unknown) => String(r).toLowerCase())
    : [];
  if (role === "admin" || roles.includes("admin") || role === "sub_admin" || roles.includes("sub_admin")) {
    return true;
  }

  const staffSnap = await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(orgId)
    .collection("agencyStaff")
    .doc(uid)
    .get();
  if (!staffSnap.exists) return false;
  const staff = staffSnap.data() || {};
  return staff.active !== false;
}

export async function listAgencyStaff(
  organizationId: string
): Promise<OrganizationAgencyStaff[]> {
  const org = await assertAgencyOrganization(organizationId);
  const snap = await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(org.id)
    .collection("agencyStaff")
    .limit(100)
    .get();
  return snap.docs
    .map((d) => mapStaff(d.id, d.data() || {}))
    .filter((s) => s.active)
    .sort((a, b) => (a.email || a.uid).localeCompare(b.email || b.uid));
}

export async function assignAgencyStaff(input: {
  organizationId: string;
  userId: string;
  role: AgencyStaffRole;
  actorUserId: string;
}): Promise<OrganizationAgencyStaff> {
  const org = await assertAgencyOrganization(input.organizationId);
  const userId = asString(input.userId);
  if (!userId) throw new Error("userId is required.");

  const userSnap = await adminDb().collection("users").doc(userId).get();
  if (!userSnap.exists) throw new Error("User not found.");
  const user = userSnap.data() || {};
  const userOrg = asString(user.organizationId) || MASTER_ORGANIZATION_ID;
  // Prefer PrepCorex / master staff; allow re-assign of existing agency assignees.
  const existingStaff = await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(org.id)
    .collection("agencyStaff")
    .doc(userId)
    .get();
  if (userOrg !== MASTER_ORGANIZATION_ID && !existingStaff.exists) {
    const role = String(user.role || "").toLowerCase();
    const roles = Array.isArray(user.roles)
      ? user.roles.map((r: unknown) => String(r).toLowerCase())
      : [];
    const isPlatformOps =
      role === "admin" ||
      roles.includes("admin") ||
      role === "sub_admin" ||
      roles.includes("sub_admin") ||
      role === "warehouse_operator" ||
      roles.includes("warehouse_operator");
    if (!isPlatformOps) {
      throw new Error(
        "Assign PrepCorex platform staff (master org or warehouse/admin roles) into Agency orgs."
      );
    }
  }

  const role = parseRole(input.role);
  const email = asString(user.email) || null;
  const name = asString(user.name) || asString(user.companyName) || null;

  await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(org.id)
    .collection("agencyStaff")
    .doc(userId)
    .set(
      {
        uid: userId,
        email,
        name,
        role,
        active: true,
        assignedAt: adminFieldValue().serverTimestamp(),
        assignedBy: input.actorUserId || null,
        revokedAt: null,
        revokedBy: null,
        updatedAt: adminFieldValue().serverTimestamp(),
      },
      { merge: true }
    );

  // Lightweight denormalized index on user for UI (no primary org switch).
  const prev = Array.isArray(user.agencyOrgIds)
    ? user.agencyOrgIds.map((x: unknown) => asString(x)).filter(Boolean)
    : [];
  if (!prev.includes(org.id)) {
    await adminDb()
      .collection("users")
      .doc(userId)
      .set(
        {
          agencyOrgIds: [...prev, org.id],
          updatedAt: adminFieldValue().serverTimestamp(),
        },
        { merge: true }
      );
  }

  await appendOrganizationAuditEvent({
    organizationId: org.id,
    type: existingStaff.exists ? "agency_staff_updated" : "agency_staff_assigned",
    action: existingStaff.exists ? "update_agency_staff" : "assign_agency_staff",
    description: `${email || userId} assigned as ${role} on ${org.name}`,
    actorUserId: input.actorUserId,
    targetUserId: userId,
    metadata: { role },
  });

  return {
    uid: userId,
    email,
    name,
    role,
    active: true,
    assignedAt: new Date().toISOString(),
    assignedBy: input.actorUserId,
  };
}

export async function revokeAgencyStaff(input: {
  organizationId: string;
  userId: string;
  actorUserId: string;
}): Promise<void> {
  const org = await assertAgencyOrganization(input.organizationId);
  const userId = asString(input.userId);
  if (!userId) throw new Error("userId is required.");

  const ref = adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(org.id)
    .collection("agencyStaff")
    .doc(userId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Agency staff assignment not found.");

  await ref.set(
    {
      active: false,
      revokedAt: adminFieldValue().serverTimestamp(),
      revokedBy: input.actorUserId || null,
      updatedAt: adminFieldValue().serverTimestamp(),
    },
    { merge: true }
  );

  const userSnap = await adminDb().collection("users").doc(userId).get();
  if (userSnap.exists) {
    const prev = Array.isArray(userSnap.data()?.agencyOrgIds)
      ? (userSnap.data()!.agencyOrgIds as unknown[])
          .map((x) => asString(x))
          .filter((x) => x && x !== org.id)
      : [];
    await adminDb()
      .collection("users")
      .doc(userId)
      .set(
        { agencyOrgIds: prev, updatedAt: adminFieldValue().serverTimestamp() },
        { merge: true }
      );
  }

  await appendOrganizationAuditEvent({
    organizationId: org.id,
    type: "agency_staff_revoked",
    action: "revoke_agency_staff",
    description: `Revoked agency access for ${asString(snap.data()?.email) || userId}`,
    actorUserId: input.actorUserId,
    targetUserId: userId,
  });
}

export async function isActiveAgencyStaff(
  userId: string,
  organizationId: string
): Promise<boolean> {
  const uid = asString(userId);
  const orgId = asString(organizationId);
  if (!uid || !orgId) return false;
  const snap = await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(orgId)
    .collection("agencyStaff")
    .doc(uid)
    .get();
  return snap.exists && snap.data()?.active !== false;
}
