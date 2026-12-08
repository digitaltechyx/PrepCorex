import { NextRequest, NextResponse } from "next/server";
import {
  driveFileNameWithPreservedStamp,
  renameGoogleDriveFile,
} from "@/lib/google-drive-video-server";
import { sanitizeProofOfDeliveryDisplayName } from "@/lib/proof-of-delivery";
import {
  adminFieldValue,
  proofOfDeliveryRef,
  requireProofOfDeliveryAuth,
  serializeProofOfDeliveryFile,
} from "@/lib/proof-of-delivery-server";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

/** Admin: rename display name (and Drive file when linked). */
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

  let driveStoragePath = file.driveStoragePath || null;
  if (file.driveFileId) {
    try {
      const driveName = driveFileNameWithPreservedStamp(
        file.driveStoragePath || file.fileName,
        nextName
      );
      await renameGoogleDriveFile(file.driveFileId, driveName);
      if (driveStoragePath) {
        const parts = driveStoragePath.split("/");
        parts[parts.length - 1] = driveName;
        driveStoragePath = parts.join("/");
      }
    } catch (error) {
      return NextResponse.json(
        {
          error:
            error instanceof Error
              ? `Could not rename Drive file: ${error.message}`
              : "Could not rename Drive file",
        },
        { status: 502 }
      );
    }
  }

  const FieldValue = adminFieldValue();
  await ref.set(
    {
      fileName: nextName,
      ...(driveStoragePath ? { driveStoragePath } : {}),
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

/** Admin: remove a POD metadata row (Drive file left in place). */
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
  await ref.delete();
  return NextResponse.json({ success: true, id: file.id });
}
