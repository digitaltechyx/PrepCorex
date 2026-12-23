import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import {
  assertCanManageClientDelegates,
  serializeDelegate,
} from "@/lib/client-delegate-server";
import { sanitizeDelegateFeatures } from "@/lib/client-delegate";
import { hasFeature } from "@/lib/permissions";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

export const dynamic = "force-dynamic";

function ownerUidFromRequest(request: NextRequest, actorUid: string, bodyOwnerUid?: unknown): string {
  const queryOwner = request.nextUrl.searchParams.get("ownerUid")?.trim() || "";
  const bodyOwner = String(bodyOwnerUid || "").trim();
  return queryOwner || bodyOwner || actorUid;
}

export async function GET(request: NextRequest) {
  const decoded = await verifyBearerToken(request);
  if (!decoded?.uid) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const ownerUid = ownerUidFromRequest(request, decoded.uid);
  const access = await assertCanManageClientDelegates(decoded.uid, ownerUid);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  try {
    const snap = await adminDb()
      .collection("users")
      .where("clientAccountOwnerUid", "==", access.ownerUid)
      .get();
    const delegates = snap.docs
      .map((docSnap: { id: string; data: () => Record<string, unknown> }) =>
        serializeDelegate(docSnap.id, docSnap.data() || {})
      )
      .filter((row: { status: string }) => row.status !== "deleted");
    return NextResponse.json({
      ownerUid: access.ownerUid,
      delegates,
    });
  } catch (error) {
    console.error("[GET /api/client-delegates]", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load team access." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const decoded = await verifyBearerToken(request);
  if (!decoded?.uid) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => ({}));
  const ownerUid = ownerUidFromRequest(request, decoded.uid, body.ownerUid);
  const access = await assertCanManageClientDelegates(decoded.uid, ownerUid);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }
  if (!hasFeature(access.owner, "team_access")) {
    return NextResponse.json(
      { error: "Team access is not enabled for this client." },
      { status: 403 }
    );
  }

  const name = String(body.name || "").trim();
  const email = String(body.email || "").trim().toLowerCase();
  const password = String(body.password || "");
  const phone = String(body.phone || "").trim();
  const features = sanitizeDelegateFeatures(body.features, access.owner, hasFeature);

  if (!name) {
    return NextResponse.json({ error: "Name is required." }, { status: 400 });
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "Valid email is required." }, { status: 400 });
  }
  if (password.length < 6) {
    return NextResponse.json({ error: "Password must be at least 6 characters." }, { status: 400 });
  }
  if (features.length === 0) {
    return NextResponse.json({ error: "Select at least one feature." }, { status: 400 });
  }

  let createdUid = "";
  try {
    const authUser = await adminAuth().createUser({
      email,
      password,
      displayName: name,
      emailVerified: true,
    });
    createdUid = authUser.uid;

    const owner = access.owner;
    await adminDb()
      .collection("users")
      .doc(createdUid)
      .set({
        uid: createdUid,
        name,
        email,
        phone: phone || null,
        role: "user",
        roles: ["user"],
        status: "approved",
        features,
        isClientDelegate: true,
        clientAccountOwnerUid: access.ownerUid,
        createdByUid: decoded.uid,
        createdAt: FieldValue.serverTimestamp(),
        emailVerificationRequired: false,
        emailVerified: true,
        accountActivatedAt: owner.accountActivatedAt ?? FieldValue.serverTimestamp(),
        organizationId: owner.organizationId || MASTER_ORGANIZATION_ID,
        locations: Array.isArray(owner.locations) ? owner.locations : [],
        companyName: owner.companyName || null,
        clientId: owner.clientId || null,
      });

    return NextResponse.json({
      success: true,
      delegate: serializeDelegate(createdUid, {
        name,
        email,
        phone,
        status: "approved",
        features,
        createdByUid: decoded.uid,
      }),
    });
  } catch (error) {
    if (createdUid) {
      try {
        await adminAuth().deleteUser(createdUid);
      } catch {
        // Best-effort cleanup.
      }
    }
    const message = error instanceof Error ? error.message : "Failed to create team login.";
    const status = /already exists|email-already/i.test(message) ? 409 : 500;
    console.error("[POST /api/client-delegates]", error);
    return NextResponse.json({ error: message }, { status });
  }
}
