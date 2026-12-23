import type { NextRequest } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { isAdminLikeUserDoc, isPartnerOrgOperatorDoc } from "@/lib/api-admin-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { callerCanAccessClientUid } from "@/lib/client-delegate-server";

export type ManageClientAuth =
  | {
      ok: true;
      uid: string;
      name: string;
      scope: "self" | "platform" | "partner";
      organizationId: string | null;
    }
  | { ok: false; status: number; error: string };

/**
 * White-label partner operators act like sub-admins for same-org clients.
 * Platform admin/sub_admin keep global access. Missing client organizationId is
 * auto-healed to the partner org so agency go-live does not brick operations.
 */
export async function assertCanManageClientUser(
  request: NextRequest,
  targetUserId: string,
  opts?: { autoHealOrganizationId?: boolean }
): Promise<ManageClientAuth> {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
  const token = header.slice("Bearer ".length).trim();
  if (!token) return { ok: false, status: 401, error: "Unauthorized" };

  const targetId = String(targetUserId || "").trim();
  if (!targetId) return { ok: false, status: 400, error: "userId is required." };

  const autoHeal = opts?.autoHealOrganizationId !== false;

  try {
    const decoded = await adminAuth().verifyIdToken(token);
    const uid = decoded?.uid;
    if (!uid) return { ok: false, status: 401, error: "Unauthorized" };

    const actorSnap = await adminDb().collection("users").doc(uid).get();
    const actor = actorSnap.exists ? actorSnap.data() || null : null;
    const actorName = String(actor?.name || actor?.email || decoded.email || uid);
    const actorOrg = String(actor?.organizationId || "").trim() || null;

    if (uid === targetId || (await callerCanAccessClientUid(uid, targetId))) {
      return {
        ok: true,
        uid,
        name: actorName,
        scope: isPartnerOrgOperatorDoc(actor) ? "partner" : "self",
        organizationId: actorOrg,
      };
    }

    if (isAdminLikeUserDoc(actor)) {
      const targetSnap = await adminDb().collection("users").doc(targetId).get();
      if (!targetSnap.exists) {
        return { ok: false, status: 404, error: "User not found." };
      }
      const targetOrg = String(targetSnap.data()?.organizationId || "").trim() || null;
      return {
        ok: true,
        uid,
        name: actorName,
        scope: "platform",
        organizationId: targetOrg,
      };
    }

    if (!isPartnerOrgOperatorDoc(actor)) {
      return { ok: false, status: 403, error: "Forbidden" };
    }

    if (!actorOrg || actorOrg === MASTER_ORGANIZATION_ID) {
      return {
        ok: false,
        status: 403,
        error:
          "Partner admin is missing organizationId. Re-assign this account to the organization.",
      };
    }

    const targetRef = adminDb().collection("users").doc(targetId);
    const targetSnap = await targetRef.get();
    if (!targetSnap.exists) {
      return { ok: false, status: 404, error: "User not found." };
    }
    const target = targetSnap.data() || {};
    if (isAdminLikeUserDoc(target)) {
      return { ok: false, status: 403, error: "Forbidden" };
    }

    let targetOrg = String(target.organizationId || "").trim();
    if (!targetOrg) {
      if (!autoHeal) {
        return {
          ok: false,
          status: 403,
          error:
            "This client is not in your organization. Assign them to your org, then try again.",
        };
      }
      await targetRef.set(
        {
          organizationId: actorOrg,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      targetOrg = actorOrg;
    } else if (targetOrg !== actorOrg) {
      return {
        ok: false,
        status: 403,
        error:
          "This client is not in your organization. Assign them to your org, then try again.",
      };
    }

    return {
      ok: true,
      uid,
      name: actorName,
      scope: "partner",
      organizationId: targetOrg,
    };
  } catch {
    return { ok: false, status: 401, error: "Unauthorized" };
  }
}

/** @deprecated Prefer assertCanManageClientUser — same auth for all partner client ops. */
export async function assertCanSubmitInboundForUser(
  request: NextRequest,
  targetUserId: string
): Promise<{ ok: true; uid: string; name: string } | { ok: false; status: number; error: string }> {
  const result = await assertCanManageClientUser(request, targetUserId);
  if (!result.ok) return result;
  return { ok: true, uid: result.uid, name: result.name };
}
