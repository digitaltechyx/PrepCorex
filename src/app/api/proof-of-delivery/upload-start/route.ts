import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import {
  ensureProofOfDeliveryFolder,
  getGoogleDriveClient,
  INBOUND_EVIDENCE_ROOT,
  startGoogleDriveResumableVideoUpload,
} from "@/lib/google-drive-video-server";
import {
  buildPartnerProofOfDeliveryStoragePath,
  resolveOrgMediaStorage,
} from "@/lib/org-media-storage";
import {
  PROOF_OF_DELIVERY_COLLECTION,
  PROOF_OF_DELIVERY_MAX_BYTES,
  proofOfDeliveryKindFromMime,
  validateProofOfDeliveryFile,
} from "@/lib/proof-of-delivery";
import {
  adminFieldValue,
  assertProofOfDeliveryClientAccess,
  proofOfDeliveryCalendarParts,
  requireProofOfDeliveryAuth,
  serializeProofOfDeliveryFile,
} from "@/lib/proof-of-delivery-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Admin / partner: start Drive (master) or Firebase Storage (partner) upload. */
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
  const inboundBatchId = String(body.inboundBatchId || "").trim();
  const purpose =
    String(body.purpose || "").trim() === "inbound" ||
    inventoryRequestId ||
    inventoryItemId ||
    inboundBatchId
      ? "inbound"
      : "dispatch";
  const fileName = String(body.fileName || "file").trim().slice(0, 180) || "file";
  const mimeType = String(body.mimeType || "application/octet-stream").slice(0, 120);
  const sizeBytes = Math.max(0, Math.floor(Number(body.sizeBytes) || 0));

  if (!clientUserId) {
    return NextResponse.json({ error: "clientUserId is required" }, { status: 400 });
  }
  const clientAccess = await assertProofOfDeliveryClientAccess(access.auth, clientUserId);
  if (!clientAccess.ok) {
    return NextResponse.json({ error: clientAccess.error }, { status: clientAccess.status });
  }
  if (
    !shipmentRequestId &&
    !shippedId &&
    !inventoryRequestId &&
    !inventoryItemId &&
    !inboundBatchId
  ) {
    return NextResponse.json(
      {
        error:
          "shipmentRequestId, shippedId, inventoryRequestId, inventoryItemId, or inboundBatchId is required",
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
      inboundBatchId ||
      inventoryRequestId ||
      inventoryItemId ||
      "order"
    ).slice(0, 80);
    const calendar = proofOfDeliveryCalendarParts();
    const kind = proofOfDeliveryKindFromMime(mimeType, fileName);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const safeBase = fileName.replace(/[^\w.\-()+ ]+/g, "_").slice(0, 100);
    const storedFileName = `${stamp}_${safeBase}`;
    const media = await resolveOrgMediaStorage({
      clientUserId,
      // Partner uploads always stay on Firebase even if the client doc lacks organizationId.
      actorOrganizationId: access.auth.isPartnerOperator
        ? access.auth.organizationId
        : null,
    });
    if (
      access.auth.isPartnerOperator &&
      (media.backend !== "firebase_storage" || !media.organizationId)
    ) {
      return NextResponse.json(
        {
          error:
            "White-label uploads use Firebase Storage. Assign this client to your organization, then try again.",
        },
        { status: 400 }
      );
    }
    const FieldValue = adminFieldValue();
    const ref = adminDb().collection(PROOF_OF_DELIVERY_COLLECTION).doc();

    if (media.backend === "firebase_storage" && media.organizationId) {
      const storagePath = buildPartnerProofOfDeliveryStoragePath({
        organizationId: media.organizationId,
        purpose,
        clientLabel,
        year: calendar.year,
        month: calendar.month,
        day: calendar.day,
        orderLabel,
        fileName: storedFileName,
      });
      const payload = {
        clientUserId,
        purpose,
        shipmentRequestId: shipmentRequestId || null,
        shippedId: shippedId || null,
        inventoryRequestId: inventoryRequestId || null,
        inventoryItemId: inventoryItemId || null,
        inboundBatchId: inboundBatchId || null,
        orderLabel,
        fileName: safeBase,
        mimeType,
        sizeBytes,
        kind,
        status: "uploading" as const,
        driveFileId: null,
        driveStoragePath: storagePath,
        storageBackend: "firebase_storage",
        uploadError: null,
        uploadedBy: access.auth.uid,
        uploadedByName: access.auth.name || null,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };
      await ref.set(payload);
      return NextResponse.json({
        backend: "firebase_storage",
        storagePath,
        file: serializeProofOfDeliveryFile(ref.id, {
          ...payload,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }),
      });
    }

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

    const uploadUrl = await startGoogleDriveResumableVideoUpload({
      accessToken,
      folderId: folder.folderId,
      fileName: storedFileName,
      mimeType,
      sizeBytes,
      origin: request.headers.get("origin") || request.nextUrl.origin,
      description:
        purpose === "inbound"
          ? `PrepCorex inbound evidence · ${orderLabel}`
          : `PrepCorex proof of fulfilment · ${orderLabel}`,
    });

    const payload = {
      clientUserId,
      purpose,
      shipmentRequestId: shipmentRequestId || null,
      shippedId: shippedId || null,
      inventoryRequestId: inventoryRequestId || null,
      inventoryItemId: inventoryItemId || null,
      inboundBatchId: inboundBatchId || null,
      orderLabel,
      fileName: safeBase,
      mimeType,
      sizeBytes,
      kind,
      status: "uploading" as const,
      driveFileId: null,
      driveStoragePath: `${folder.storagePath}/${storedFileName}`,
      storageBackend: "google_drive",
      uploadError: null,
      uploadedBy: access.auth.uid,
      uploadedByName: access.auth.name || null,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    await ref.set(payload);

    return NextResponse.json({
      backend: "google_drive",
      uploadUrl,
      file: serializeProofOfDeliveryFile(ref.id, {
        ...payload,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      storagePath: `${folder.storagePath}/${storedFileName}`,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not start upload" },
      { status: 500 }
    );
  }
}
