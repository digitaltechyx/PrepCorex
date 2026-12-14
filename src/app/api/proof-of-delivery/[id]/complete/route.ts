import { NextRequest, NextResponse } from "next/server";
import {
  adminFieldValue,
  assertProofOfDeliveryClientAccess,
  proofOfDeliveryRef,
  requireProofOfDeliveryAuth,
  serializeProofOfDeliveryFile,
} from "@/lib/proof-of-delivery-server";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

/** Admin / partner: mark Drive upload complete after browser PUT. */
export async function PUT(request: NextRequest, context: RouteContext) {
  const access = await requireProofOfDeliveryAuth(request);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }
  if (!access.auth.isAdmin) {
    return NextResponse.json({ error: "Admin only" }, { status: 403 });
  }

  const { id } = await context.params;
  const fileId = String(id || "").trim();
  if (!fileId) {
    return NextResponse.json({ error: "Missing file id" }, { status: 400 });
  }

  const body = await request.json().catch(() => ({}));
  const driveFileId = String(body.driveFileId || body.fileId || "").trim();
  const storagePath = String(body.storagePath || "").trim();
  const backend = String(body.backend || "").trim();
  const failed = Boolean(body.failed);
  const uploadError = String(body.uploadError || body.error || "").trim();

  const ref = proofOfDeliveryRef(fileId);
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

  const FieldValue = adminFieldValue();
  const existing = (snap.data() || {}) as Record<string, unknown>;
  const resolvedBackend =
    backend ||
    String(existing.storageBackend || "") ||
    (storagePath ? "firebase_storage" : "google_drive");

  if (failed) {
    await ref.update({
      status: "failed",
      uploadError: uploadError || "Upload failed",
      updatedAt: FieldValue.serverTimestamp(),
    });
  } else if (resolvedBackend === "firebase_storage") {
    const path =
      storagePath ||
      String(existing.driveStoragePath || "").trim();
    if (!path) {
      await ref.update({
        status: "failed",
        uploadError: uploadError || "Firebase Storage path missing",
        updatedAt: FieldValue.serverTimestamp(),
      });
    } else {
      await ref.update({
        status: "ready",
        driveFileId: `firebase:${path}`,
        driveStoragePath: path,
        storageBackend: "firebase_storage",
        uploadError: null,
        updatedAt: FieldValue.serverTimestamp(),
      });
    }
  } else if (!driveFileId) {
    await ref.update({
      status: "failed",
      uploadError: uploadError || "Upload failed",
      updatedAt: FieldValue.serverTimestamp(),
    });
  } else {
    await ref.update({
      status: "ready",
      driveFileId,
      storageBackend: "google_drive",
      uploadError: null,
      updatedAt: FieldValue.serverTimestamp(),
    });
  }

  const next = await ref.get();
  return NextResponse.json({
    file: serializeProofOfDeliveryFile(next.id, (next.data() || {}) as Record<string, unknown>),
  });
}
