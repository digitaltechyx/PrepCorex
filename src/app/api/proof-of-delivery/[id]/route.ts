import { NextRequest, NextResponse } from "next/server";
import { sanitizeProofOfDeliveryDisplayName } from "@/lib/proof-of-delivery";
import {
  adminFieldValue,
  assertProofOfDeliveryClientAccess,
  proofOfDeliveryRef,
  requireProofOfDeliveryAuth,
  serializeProofOfDeliveryFile,
} from "@/lib/proof-of-delivery-server";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

/** Admin / partner: rename display name in PrepCorex only (Drive file name unchanged). */
export async function PATCH(request: NextRequest, context: RouteContext) {
  const access = await requireProofOfDeliveryAuth(request);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }
  if (!access.auth.isAdmin) {
    return NextResponse.json({ error: "Admin only" }, { status: 403 });
  }

  const { id } = await context.params;
  const ref = proofOfDeliveryRef(String(id || "").trim());
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
  const existingClientId = String(snap.data()?.clientUserId || "").trim();
  if (existingClientId) {
    const clientAccess = await assertProofOfDeliveryClientAccess(
      access.auth,
      existingClientId
    );
    if (!clientAccess.ok) {
      return NextResponse.json({ error: clientAccess.error }, { status: clientAccess.status });
    }
  }

  const body = await request.json().catch(() => ({}));
  const rawName = String(body.fileName || "").trim();
  if (!rawName) {
    return NextResponse.json({ error: "fileName is required" }, { status: 400 });
  }
  const nextName = sanitizeProofOfDeliveryDisplayName(rawName);

  const raw = (snap.data() || {}) as Record<string, unknown>;
  const file = serializeProofOfDeliveryFile(snap.id, raw);
  if (file.fileName === nextName) {
    return NextResponse.json({ success: true, file });
  }

  const FieldValue = adminFieldValue();
  await ref.set(
    {
      fileName: nextName,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  const updated = await ref.get();
  return NextResponse.json({
    success: true,
    file: serializeProofOfDeliveryFile(
      updated.id,
      (updated.data() || {}) as Record<string, unknown>
    ),
  });
}

/** Admin / partner: remove a POD metadata row (Drive file left in place). */
export async function DELETE(request: NextRequest, context: RouteContext) {
  const access = await requireProofOfDeliveryAuth(request);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }
  if (!access.auth.isAdmin) {
    return NextResponse.json({ error: "Admin only" }, { status: 403 });
  }

  const { id } = await context.params;
  const ref = proofOfDeliveryRef(String(id || "").trim());
  const snap = await ref.get();
  if (!snap.exists) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
  const file = serializeProofOfDeliveryFile(
    snap.id,
    (snap.data() || {}) as Record<string, unknown>
  );
  const clientAccess = await assertProofOfDeliveryClientAccess(
    access.auth,
    file.clientUserId
  );
  if (!clientAccess.ok) {
    return NextResponse.json({ error: clientAccess.error }, { status: clientAccess.status });
  }
  await ref.delete();
  return NextResponse.json({ success: true, id: file.id });
}
