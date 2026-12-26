import { NextRequest } from "next/server";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { isFullAdminToken, isFullAdminUserDoc, isPartnerOrgOperatorDoc } from "@/lib/api-admin-auth";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";
import { expandImpliedPackFeatures } from "@/lib/organization-feature-pack";
import type { UserFeature } from "@/types";

export type TrackerScope = {
  organizationId: string | null;
  partner: boolean;
};

async function loadUserDoc(uid: string): Promise<Record<string, unknown> | null> {
  const snap = await adminDb().collection("users").doc(uid).get();
  return snap.exists ? ((snap.data() || {}) as Record<string, unknown>) : null;
}

/** Partner tracker pages use the org subcollection. Public / PrepCorex stay on the global list. */
export async function resolveTrackerScope(request: NextRequest): Promise<TrackerScope> {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) return { organizationId: null, partner: false };
  const token = header.slice("Bearer ".length).trim();
  if (!token) return { organizationId: null, partner: false };

  try {
    const decoded = await adminAuth().verifyIdToken(token);
    const uid = decoded?.uid;
    if (!uid) return { organizationId: null, partner: false };
    if (isFullAdminToken(decoded as Record<string, unknown>)) {
      return { organizationId: null, partner: false };
    }
    const data = await loadUserDoc(uid);
    if (!data) return { organizationId: null, partner: false };
    if (isFullAdminUserDoc(data)) return { organizationId: null, partner: false };
    if (!isPartnerOrgOperatorDoc(data)) return { organizationId: null, partner: false };
    const organizationId = String(data.organizationId || "").trim();
    if (!isWhiteLabelOrganizationId(organizationId)) {
      return { organizationId: null, partner: false };
    }
    return { organizationId, partner: true };
  } catch {
    return { organizationId: null, partner: false };
  }
}

export async function partnerPackAllowsTracker(
  organizationId: string,
  feature: "manage_inbound_tracker" | "manage_outbound_tracker"
): Promise<boolean> {
  const snap = await adminDb().collection("organizations").doc(organizationId).get();
  if (!snap.exists) return false;
  const pack = snap.data()?.featurePack;
  const allowed = Array.isArray(pack?.allowedFeatures) ? pack.allowedFeatures : [];
  return expandImpliedPackFeatures(allowed as UserFeature[]).includes(feature);
}

export async function assertPartnerTrackerFeature(
  scope: TrackerScope,
  feature: "manage_inbound_tracker" | "manage_outbound_tracker"
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (!scope.partner || !scope.organizationId) return { ok: true };
  const allowed = await partnerPackAllowsTracker(scope.organizationId, feature);
  if (!allowed) {
    return {
      ok: false,
      status: 403,
      error: "Please contact the sales team to unlock this feature for your account.",
    };
  }
  return { ok: true };
}
