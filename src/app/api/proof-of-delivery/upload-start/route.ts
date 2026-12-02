import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import {
  ensureProofOfDeliveryFolder,
  getGoogleDriveClient,
  INBOUND_EVIDENCE_ROOT,
  startGoogleDriveResumableVideoUpload,
} from "@/lib/google-drive-video-server";
import {
  PROOF_OF_DELIVERY_COLLECTION,
  PROOF_OF_DELIVERY_MAX_BYTES,
  proofOfDeliveryKindFromMime,
  validateProofOfDeliveryFile,
} from "@/lib/proof-of-delivery";
import {
  adminFieldValue,
  proofOfDeliveryCalendarParts,
  requireProofOfDeliveryAuth,
  serializeProofOfDeliveryFile,
} from "@/lib/proof-of-delivery-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Admin: create Drive folder + resumable upload URL, then browser PUTs the file. */
export async function POST(request: NextRequest) {
  const access = await requireProofOfDeliveryAuth(request);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }
  if (!access.auth.isAdmin) {
    return NextResponse.json({ error: "Admin only" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const clientUserId = String(body.clientUserId || "").trim();
  const shipmentRequestId = String(body.shipmentRequestId || "").trim();
  const shippedId = String(body.shippedId || "").trim();
  const inventoryRequestId = String(body.inventoryRequestId || "").trim();
  const inventoryItemId = String(body.inventoryItemId || "").trim();
  const purpose =
    String(body.purpose || "").trim() === "inbound" || inventoryRequestId || inventoryItemId
      ? "inbound"
      : "dispatch";
  const fileName = String(body.fileName || "file").trim().slice(0, 180) || "file";
  const mimeType = String(body.mimeType || "application/octet-stream").slice(0, 120);
  const sizeBytes = Math.max(0, Math.floor(Number(body.sizeBytes) || 0));

  if (!clientUserId) {
    return NextResponse.json({ error: "clientUserId is required" }, { status: 400 });
  }
  if (!shipmentRequestId && !shippedId && !inventoryRequestId && !inventoryItemId) {
    return NextResponse.json(
      {
        error:
          "shipmentRequestId, shippedId, inventoryRequestId, or inventoryItemId is required",
      },
      { status: 400 }
    );
  }
  const validation = validateProofOfDeliveryFile({
    name: fileName,
    type: mimeType,
    size: sizeBytes,
  });
  if (validation) {
    return NextResponse.json({ error: validation }, { status: 400 });
  }
  if (sizeBytes > PROOF_OF_DELIVERY_MAX_BYTES) {
    return NextResponse.json({ error: "File is larger than 250 MB." }, { status: 400 });
  }

  try {
    const clientSnap = await adminDb().collection("users").doc(clientUserId).get();
    if (!clientSnap.exists) {
      return NextResponse.json({ error: "Client not found" }, { status: 404 });
    }
    const clientData = clientSnap.data() || {};
    const clientLabel =
      String(clientData.name || clientData.email || clientUserId).trim() || clientUserId;
    const orderLabel = (
      shipmentRequestId ||
      shippedId ||
      inventoryRequestId ||
      inventoryItemId ||
      "order"
    ).slice(0, 80);
    const calendar = proofOfDeliveryCalendarParts();
    const kind = proofOfDeliveryKindFromMime(mimeType, fileName);

    const { drive, accessToken } = await getGoogleDriveClient();
    const folder = await ensureProofOfDeliveryFolder({
      drive,
      clientLabel,
      orderLabel,
      year: calendar.year,
      month: calendar.month,
      day: calendar.day,
      rootFolderName: purpose === "inbound" ? INBOUND_EVIDENCE_ROOT : undefined,
    });

    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const safeBase = fileName.replace(/[^\w.\-()+ ]+/g, "_").slice(0, 100);
    const driveFileName = `${stamp}_${safeBase}`;

    const uploadUrl = await startGoogleDriveResumableVideoUpload({
      accessToken,
      folderId: folder.folderId,
      fileName: driveFileName,
      mimeType,
      sizeBytes,
      origin: request.headers.get("origin") || request.nextUrl.origin,
      description:
        purpose === "inbound"
          ? `PrepCorex inbound evidence · ${orderLabel}`
          : `PrepCorex proof of fulfilment · ${orderLabel}`,
    });

    const ref = adminDb().collection(PROOF_OF_DELIVERY_COLLECTION).doc();
    const FieldValue = adminFieldValue();
    const payload = {
      clientUserId,
      purpose,
      shipmentRequestId: shipmentRequestId || null,
      shippedId: shippedId || null,
      inventoryRequestId: inventoryRequestId || null,
      inventoryItemId: inventoryItemId || null,
      orderLabel,
      fileName: safeBase,
      mimeType,
      sizeBytes,
      kind,
      status: "uploading" as const,
      driveFileId: null,
      driveStoragePath: `${folder.storagePath}/${driveFileName}`,
      uploadError: null,
      uploadedBy: access.auth.uid,
      uploadedByName: access.auth.name || null,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    await ref.set(payload);

    return NextResponse.json({
      uploadUrl,
      file: serializeProofOfDeliveryFile(ref.id, {
        ...payload,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      storagePath: `${folder.storagePath}/${driveFileName}`,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not start upload" },
      { status: 500 }
    );
  }
}
