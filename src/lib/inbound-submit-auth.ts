import type { NextRequest } from "next/server";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { isAdminLikeUserDoc, isPartnerOrgOperatorDoc } from "@/lib/api-admin-auth";

/**
 * Caller may act on targetUserId when:
 * - they are the target (self), or
 * - platform admin/sub_admin, or
 * - partner owner/admin/staff in the same organization as the target
 *   (including acting on their own account).
 */
export async function assertCanSubmitInboundForUser(
  request: NextRequest,
  targetUserId: string
): Promise<
  | { ok: true; uid: string; name: string }
  | { ok: false; status: number; error: string }
> {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  const token = header.slice("Bearer ".length).trim();
  if (!token) return { ok: false, status: 401, error: "Unauthorized" };

  const targetId = String(targetUserId || "").trim();
  if (!targetId) return { ok: false, status: 400, error: "userId is required." };

  try {
    const decoded = await adminAuth().verifyIdToken(token);
    const uid = decoded?.uid;
    if (!uid) return { ok: false, status: 401, error: "Unauthorized" };

    if (uid === targetId) {
      const snap = await adminDb().collection("users").doc(uid).get();
      const data = snap.exists ? snap.data() || {} : {};
      return {
        ok: true,
        uid,
        name: String(data.name || data.email || decoded.email || uid),
      };
    }

    const actorSnap = await adminDb().collection("users").doc(uid).get();
    const actor = actorSnap.exists ? actorSnap.data() || null : null;
    const actorName = String(actor?.name || actor?.email || decoded.email || uid);

    if (isAdminLikeUserDoc(actor)) {
      return { ok: true, uid, name: actorName };
    }

    if (!isPartnerOrgOperatorDoc(actor)) {
      return { ok: false, status: 403, error: "Forbidden" };
    }

    const actorOrg = String(actor?.organizationId || "").trim();
    if (!actorOrg || actorOrg === "prepcorex") {
      return {
        ok: false,
        status: 403,
        error: "Partner admin is missing organizationId. Re-assign this account to the organization.",
      };
    }

    const targetSnap = await adminDb().collection("users").doc(targetId).get();
    if (!targetSnap.exists) {
      return { ok: false, status: 404, error: "User not found." };
    }
    const target = targetSnap.data() || {};
    if (isAdminLikeUserDoc(target)) {
      return { ok: false, status: 403, error: "Forbidden" };
    }
    const targetOrg = String(target.organizationId || "").trim();
    if (!targetOrg || targetOrg !== actorOrg) {
      return {
        ok: false,
        status: 403,
        error:
          "This client is not in your organization. Assign them to your org, then try again.",
      };
    }

    return { ok: true, uid, name: actorName };
  } catch {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
}
