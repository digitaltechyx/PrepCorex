import { adminDb } from "@/lib/firebase-admin";
import { hasFeature, hasRole } from "@/lib/permissions";
import type { UserProfile } from "@/types";
import { NextRequest } from "next/server";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { loadClientActor } from "@/lib/client-delegate-server";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";

function mapUserDoc(docId: string, data: FirebaseFirestore.DocumentData): UserProfile {
  const uid = String(data.uid ?? docId).trim() || docId;
  return { ...data, uid } as UserProfile;
}

/**
 * Auth for client Lexi APIs: signed-in user with opt-in `lexi_assistant` feature.
 * Not granted by default — admin enables per client in Roles & Features.
 */
export async function requireLexiClient(request: NextRequest): Promise<
  | { ok: true; uid: string; name: string; profile: UserProfile }
  | { ok: false; status: number; error: string }
> {
  const decoded = await verifyBearerToken(request);
  if (!decoded?.uid) {
    return { ok: false, status: 401, error: "Unauthorized" };
  }

  const actor = await loadClientActor(decoded.uid);
  const dataUid = actor.dataUid;
  const snap = await adminDb().collection("users").doc(dataUid).get();
  if (!snap.exists) {
    return { ok: false, status: 403, error: "Profile not found." };
  }

  const ownerProfile = mapUserDoc(snap.id, snap.data()!);
  const actorProfile = actor.actor ? mapUserDoc(actor.actorUid, actor.actor) : ownerProfile;
  const profile = actor.isDelegate
    ? {
        ...ownerProfile,
        uid: dataUid,
        actorUid: actor.actorUid,
        isClientDelegate: true,
        clientAccountOwnerUid: dataUid,
        features: Array.isArray(actorProfile.features) ? actorProfile.features : [],
        name: actorProfile.name,
        email: actorProfile.email,
      }
    : ownerProfile;
  if (!hasRole(profile, "user")) {
    return { ok: false, status: 403, error: "LEXI client chat is for client accounts only." };
  }
  if (!hasFeature(profile, "lexi_assistant")) {
    return {
      ok: false,
      status: 403,
      error: isWhiteLabelOrganizationId(profile.organizationId)
        ? "LEXI is not enabled for this account. Ask the sales team to enable LEXI™ Assistant."
        : "LEXI is not enabled for this account. Ask PrepCorex admin to enable LEXI™ Assistant.",
    };
  }

  return {
    ok: true,
    uid: dataUid,
    name: String(profile.name || profile.email || dataUid),
    profile,
  };
}
