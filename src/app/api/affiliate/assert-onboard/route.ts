import { NextRequest, NextResponse } from "next/server";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { isPartnerOrgOperatorDoc, isFullAdminUserDoc } from "@/lib/api-admin-auth";
import {
  assertAffiliateOnboardingAllowed,
  UsageLimitError,
} from "@/lib/org-usage-limits-server";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const header = request.headers.get("authorization") || "";
    if (!header.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const decoded = await adminAuth().verifyIdToken(header.slice("Bearer ".length).trim());
    const uid = decoded?.uid;
    if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const actorSnap = await adminDb().collection("users").doc(uid).get();
    const actor = actorSnap.exists ? actorSnap.data() || {} : {};
    if (!isFullAdminUserDoc(actor) && !isPartnerOrgOperatorDoc(actor)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const body = await request.json().catch(() => ({}));
    const organizationId =
      String(body.organizationId || actor.organizationId || "").trim() || MASTER_ORGANIZATION_ID;
    if (isPartnerOrgOperatorDoc(actor)) {
      const actorOrg = String(actor.organizationId || "").trim();
      if (!actorOrg || actorOrg !== organizationId) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    await assertAffiliateOnboardingAllowed(organizationId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof UsageLimitError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: e.status });
    }
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Affiliate onboarding check failed." },
      { status: 500 }
    );
  }
}
