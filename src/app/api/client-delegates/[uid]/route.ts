import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { assertCanManageClientDelegates, serializeDelegate } from "@/lib/client-delegate-server";
import { sanitizeDelegateFeatures } from "@/lib/client-delegate";
import { hasFeature } from "@/lib/permissions";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ uid: string }> };

async function loadManagedDelegate(actorUid: string, delegateUid: string, ownerUidHint?: string) {
  const snap = await adminDb().collection("users").doc(delegateUid).get();
  if (!snap.exists) {
    return { ok: false as const, status: 404, error: "Team login not found." };
  }
  const data = (snap.data() || {}) as Record<string, unknown>;
  const ownerUid = String(data.clientAccountOwnerUid || "").trim();
  if (!ownerUid) {
    return { ok: false as const, status: 400, error: "This user is not a team login." };
  }
  if (ownerUidHint && ownerUidHint !== ownerUid) {
    return { ok: false as const, status: 403, error: "Forbidden" };
  }
  const access = await assertCanManageClientDelegates(actorUid, ownerUid);
  if (!access.ok) return access;
  return { ok: true as const, access, data, ownerUid, snap };
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  const decoded = await verifyBearerToken(request);
  if (!decoded?.uid) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { uid } = await context.params;
  const delegateUid = String(uid || "").trim();
  if (!delegateUid) {
    return NextResponse.json({ error: "Team login is required." }, { status: 400 });
  }

  const body = await request.json().catch(() => ({}));
  const loaded = await loadManagedDelegate(
    decoded.uid,
    delegateUid,
    String(body.ownerUid || "").trim() || undefined
  );
  if (!loaded.ok) {
    return NextResponse.json({ error: loaded.error }, { status: loaded.status });
  }

  const updates: Record<string, unknown> = {
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (body.name != null) {
    const name = String(body.name || "").trim();
    if (!name) return NextResponse.json({ error: "Name is required." }, { status: 400 });
    updates.name = name;
  }
  if (body.phone != null) updates.phone = String(body.phone || "").trim() || null;
  if (body.features != null) {
    const features = sanitizeDelegateFeatures(body.features, loaded.access.owner, hasFeature);
    if (features.length === 0) {
      return NextResponse.json({ error: "Select at least one feature." }, { status: 400 });
    }
    updates.features = features;
  }
  if (typeof body.disabled === "boolean") {
    if (String(loaded.data.status || "") === "deleted") {
      return NextResponse.json({ error: "This team login was revoked." }, { status: 400 });
    }
    updates.status = body.disabled ? "disabled" : "approved";
    updates.disabledAt = body.disabled ? FieldValue.serverTimestamp() : FieldValue.delete();
    updates.accountStatusReason = body.disabled ? "manual" : FieldValue.delete();
  }

  const newPassword = String(body.password || "");
  try {
    if (newPassword) {
      if (newPassword.length < 6) {
        return NextResponse.json({ error: "Password must be at least 6 characters." }, { status: 400 });
      }
      await adminAuth().updateUser(delegateUid, { password: newPassword });
    }
    if (typeof updates.name === "string") {
      await adminAuth().updateUser(delegateUid, { displayName: updates.name });
    }
    if (typeof body.disabled === "boolean") {
      await adminAuth().updateUser(delegateUid, { disabled: body.disabled });
    }
    await adminDb().collection("users").doc(delegateUid).set(updates, { merge: true });
    const fresh = await adminDb().collection("users").doc(delegateUid).get();
    return NextResponse.json({
      success: true,
      delegate: serializeDelegate(delegateUid, (fresh.data() || {}) as Record<string, unknown>),
    });
  } catch (error) {
    console.error("[PATCH /api/client-delegates]", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to update team login." },
      { status: 500 }
    );
  }
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const decoded = await verifyBearerToken(request);
  if (!decoded?.uid) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { uid } = await context.params;
  const delegateUid = String(uid || "").trim();
  const ownerUidHint = request.nextUrl.searchParams.get("ownerUid")?.trim() || undefined;
  const loaded = await loadManagedDelegate(decoded.uid, delegateUid, ownerUidHint);
  if (!loaded.ok) {
    return NextResponse.json({ error: loaded.error }, { status: loaded.status });
  }

  try {
    await adminAuth().updateUser(delegateUid, { disabled: true });
    await adminDb().collection("users").doc(delegateUid).set(
      {
        status: "deleted",
        deletedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("[DELETE /api/client-delegates]", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to revoke team login." },
      { status: 500 }
    );
  }
}
