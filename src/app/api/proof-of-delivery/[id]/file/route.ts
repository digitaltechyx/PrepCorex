import { NextRequest, NextResponse } from "next/server";
import { getGoogleDriveClient } from "@/lib/google-drive-video-server";
import {
  createFirebaseStorageReadStream,
  isPartnerFirebaseStoragePath,
} from "@/lib/org-media-storage";
import {
  assertProofOfDeliveryClientAccess,
  canAccessProofOfDeliveryFile,
  proofOfDeliveryRef,
  requireProofOfDeliveryAuth,
  serializeProofOfDeliveryFile,
} from "@/lib/proof-of-delivery-server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

/** Stream/proxy a POD file from Drive (master) or Firebase Storage (partner). */
export async function GET(request: NextRequest, context: RouteContext) {
  const access = await requireProofOfDeliveryAuth(request);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  const { id } = await context.params;
  const snap = await proofOfDeliveryRef(String(id || "").trim()).get();
  if (!snap.exists) {
    return NextResponse.json({ error: "File not found" }, { status: 404 });
  }
  const file = serializeProofOfDeliveryFile(
    snap.id,
    (snap.data() || {}) as Record<string, unknown>
  );
  if (!canAccessProofOfDeliveryFile(access.auth, file)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const clientAccess = await assertProofOfDeliveryClientAccess(
    access.auth,
    file.clientUserId
  );
  if (!clientAccess.ok) {
    return NextResponse.json({ error: clientAccess.error }, { status: clientAccess.status });
  }
  if (file.status !== "ready") {
    return NextResponse.json({ error: "File is not ready yet" }, { status: 409 });
  }

  const storagePath = String(file.driveStoragePath || "").trim();
  const useFirebase =
    file.storageBackend === "firebase_storage" ||
    isPartnerFirebaseStoragePath(storagePath) ||
    String(file.driveFileId || "").startsWith("firebase:");

  try {
    if (useFirebase) {
      const path =
        storagePath ||
        String(file.driveFileId || "").replace(/^firebase:/, "").trim();
      if (!path) {
        return NextResponse.json({ error: "Storage path missing" }, { status: 409 });
      }
      const ranged = await createFirebaseStorageReadStream(
        path,
        request.headers.get("range")
      );
      const headers = new Headers();
      headers.set(
        "Content-Type",
        ranged.contentType || file.mimeType || "application/octet-stream"
      );
      headers.set("Accept-Ranges", "bytes");
      headers.set("Cache-Control", "private, max-age=60");
      headers.set(
        "Content-Disposition",
        `inline; filename="${encodeURIComponent(file.fileName || "file")}"`
      );
      if (ranged.contentLength) headers.set("Content-Length", ranged.contentLength);
      if (ranged.contentRange) headers.set("Content-Range", ranged.contentRange);
      return new NextResponse(ranged.stream, {
        status: ranged.status,
        headers,
      });
    }

    if (!file.driveFileId) {
      return NextResponse.json({ error: "File is not ready yet" }, { status: 409 });
    }

    const { accessToken } = await getGoogleDriveClient();
    const range = request.headers.get("range");
    const driveResponse = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.driveFileId)}?alt=media`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          ...(range ? { Range: range } : {}),
        },
      }
    );
    if (!driveResponse.ok || !driveResponse.body) {
      const detail = await driveResponse.text().catch(() => "");
      return NextResponse.json(
        {
          error: `Could not load file (${driveResponse.status})${
            detail ? `: ${detail.slice(0, 200)}` : ""
          }`,
        },
        { status: driveResponse.status === 404 ? 404 : 502 }
      );
    }

    const headers = new Headers();
    headers.set(
      "Content-Type",
      driveResponse.headers.get("content-type") || file.mimeType || "application/octet-stream"
    );
    headers.set("Accept-Ranges", "bytes");
    headers.set("Cache-Control", "private, max-age=60");
    headers.set(
      "Content-Disposition",
      `inline; filename="${encodeURIComponent(file.fileName || "file")}"`
    );
    const contentLength = driveResponse.headers.get("content-length");
    const contentRange = driveResponse.headers.get("content-range");
    if (contentLength) headers.set("Content-Length", contentLength);
    if (contentRange) headers.set("Content-Range", contentRange);

    return new NextResponse(driveResponse.body, {
      status: driveResponse.status,
      headers,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load file" },
      { status: 500 }
    );
  }
}
