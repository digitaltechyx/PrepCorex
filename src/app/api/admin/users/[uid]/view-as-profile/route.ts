import { NextRequest, NextResponse } from "next/server";
import {
  requireAdminOrSameOrgOperator,
  isAdminLikeUserDoc,
  isPartnerOrgOperatorDoc,
} from "@/lib/api-admin-auth";
import { adminDb } from "@/lib/firebase-admin";
import { toFirestoreJson } from "@/lib/firestore-json-server";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ uid: string }> };

/**
 * Target client's profile for "View as client" — read with the Admin SDK so a partner
 * owner/admin is not at the mercy of browser Firestore rules (a denied `getDoc` used to
 * leave the tab showing the partner's own account behind `?viewAs=`).
 *
 * Same authorization as POST …/impersonate: platform admin/sub-admin, or a partner
 * owner/admin viewing a client in the SAME organization. No audit entry here — the audit
 * event is written once by the impersonate POST when the preview tab is opened.
 */
export async function GET(request: NextRequest, context: RouteContext) {
  const { uid } = await context.params;
  const targetUid = uid?.trim();
  if (!targetUid) {
    return NextResponse.json({ error: "User id is required." }, { status: 400 });
  }

  const auth = await requireAdminOrSameOrgOperator(request, targetUid);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  if (targetUid === auth.uid) {
    return NextResponse.json(
      { error: "You are already signed in as this user." },
      { status: 400 }
    );
  }

  try {
    const snap = await adminDb().collection("users").doc(targetUid).get();
    if (!snap.exists) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }

    const data = snap.data() || {};
    if (isAdminLikeUserDoc(data) || isPartnerOrgOperatorDoc(data)) {
      return NextResponse.json(
        { error: "Cannot view admin, sub-admin, or partner operator accounts as a client." },
        { status: 403 }
      );
    }

    const status = String(data.status || "").toLowerCase();
    if (status === "deleted") {
      return NextResponse.json({ error: "Cannot view a deleted account." }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      uid: targetUid,
      profile: toFirestoreJson(data),
    });
  } catch (e: unknown) {
    console.error("[GET /api/admin/users/view-as-profile]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load client profile." },
      { status: 500 }
    );
  }
}
