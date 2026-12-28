import { adminDb } from "@/lib/firebase-admin";
import { isAdminLikeUserDoc, isPartnerOrgOperatorDoc } from "@/lib/api-admin-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

/**
 * Marketplace order/connection access:
 * self, platform admin/sub-admin, or partner operator of the same organization.
 * Never grants a partner access to another organization's clients.
 */
export async function canCallerAccessMarketplaceUser(
  callerUid: string,
  targetUid: string
): Promise<boolean> {
  const callerId = String(callerUid || "").trim();
  const targetId = String(targetUid || "").trim();
  if (!callerId || !targetId) return false;
  if (callerId === targetId) return true;

  const db = adminDb();
  const [callerSnap, targetSnap] = await Promise.all([
    db.collection("users").doc(callerId).get(),
    db.collection("users").doc(targetId).get(),
  ]);
  if (!callerSnap.exists || !targetSnap.exists) return false;

  const caller = callerSnap.data();
  if (isAdminLikeUserDoc(caller)) return true;
  // Keep existing warehouse staff access used by inventory sync routes.
  const role = String(caller?.role || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  const roles = Array.isArray(caller?.roles)
    ? caller.roles.map((r: unknown) =>
        String(r || "")
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, "_")
      )
    : [];
  if (
    role === "warehouse_operator" ||
    role === "warehouse_ops" ||
    roles.includes("warehouse_operator") ||
    roles.includes("warehouse_ops")
  ) {
    return true;
  }
  if (!isPartnerOrgOperatorDoc(caller)) return false;

  const callerOrg = String(caller?.organizationId || "").trim();
  const targetOrg = String(targetSnap.data()?.organizationId || "").trim();
  return Boolean(
    callerOrg &&
      callerOrg !== MASTER_ORGANIZATION_ID &&
      targetOrg &&
      targetOrg === callerOrg
  );
}

/** True for platform staff or a white-label partner operator. */
export async function canCallerManageMarketplaceOrders(callerUid: string): Promise<boolean> {
  const callerId = String(callerUid || "").trim();
  if (!callerId) return false;
  const snap = await adminDb().collection("users").doc(callerId).get();
  const data = snap.data();
  return isAdminLikeUserDoc(data) || isPartnerOrgOperatorDoc(data);
}

/** Org user ids for a partner-scoped admin order list. */
export async function listOrganizationUserIds(organizationId: string): Promise<string[]> {
  const orgId = String(organizationId || "").trim();
  if (!orgId || orgId === MASTER_ORGANIZATION_ID) return [];
  const snap = await adminDb()
    .collection("users")
    .where("organizationId", "==", orgId)
    .limit(500)
    .get();
  return snap.docs.map((d: { id: string }) => d.id);
}
