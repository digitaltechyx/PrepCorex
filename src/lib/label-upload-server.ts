import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { adminDb, adminStorageBucket } from "@/lib/firebase-admin";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { resolveClientDataUid } from "@/lib/client-delegate-server";
import { assertCanManageClientUser } from "@/lib/partner-client-auth";
import { firebaseDownloadUrl } from "@/lib/organization-assets-server";
import {
  buildPartnerShippingLabelStoragePath,
  resolveOrgMediaStorage,
} from "@/lib/org-media-storage";
import { hasFeature, hasRole } from "@/lib/permissions";
import type { UserProfile } from "@/types";
import { uploadLabelToGoogleDrive } from "@/lib/google-drive-label-upload";

const GRAPH_BASE = "https://graph.microsoft.com/v1.0";
/** OneDrive simple upload (master PrepCorex) — unchanged. */
export const ONEDRIVE_LABEL_MAX_BYTES = 4 * 1024 * 1024;
/** Partner Firebase Storage labels — matches storage.rules (shipping-labels/). */
export const PARTNER_LABEL_MAX_BYTES = 10 * 1024 * 1024;

export type LabelUploadSuccess = {
  success: true;
  backend: "onedrive" | "google-drive" | "firebase_storage";
  fileId?: string;
  fileName?: string;
  storagePath: string;
  downloadURL?: string;
  webUrl?: string;
};

type LabelUploadFailure = { error: string };

export function isAllowedLabelMimeType(type: string | null | undefined): boolean {
  const t = String(type || "");
  return t === "application/pdf" || t.startsWith("image/");
}

/** Same file naming the OneDrive route has always used. */
export function normalizeLabelFileName(
  file: { name?: string; type?: string },
  suggestedFileName?: string | null
): string {
  const type = String(file.type || "");
  let fileName = String(suggestedFileName || file.name || "").trim();
  if (!fileName || fileName === "blob") {
    const ext = type === "application/pdf" ? "pdf" : type.split("/")[1] || "png";
    fileName = `label-${Date.now()}.${ext}`;
  }
  if (!fileName.includes(".")) {
    const ext = type === "application/pdf" ? "pdf" : type.split("/")[1] || "png";
    fileName = `${fileName}.${ext}`;
  }
  return fileName;
}

/** When admin OneDrive is not connected, store the label on admin Google Drive. */
async function uploadLabelViaGoogleDriveFallback(input: {
  buffer: Buffer;
  contentType: string;
  folderPath: string;
  fileName: string;
}): Promise<{ status: number; body: LabelUploadSuccess | LabelUploadFailure }> {
  try {
    const uploaded = await uploadLabelToGoogleDrive({
      buffer: input.buffer,
      mimeType: input.contentType || "application/octet-stream",
      fileName: input.fileName,
      folderPath: input.folderPath,
    });
    return {
      status: 200,
      body: {
        success: true,
        backend: "google-drive",
        fileId: uploaded.fileId,
        fileName: uploaded.fileName,
        storagePath: uploaded.storagePath,
        downloadURL: uploaded.downloadURL,
        webUrl: uploaded.webUrl,
      },
    };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Google Drive upload failed";
    console.error("Label Google Drive fallback failed:", error);
    return {
      status: 500,
      body: {
        error: `OneDrive is not connected, and the Google Drive upload failed. ${message}`,
      },
    };
  }
}

/** PrepCorex master: Microsoft OneDrive, or Google Drive when OneDrive is not connected. */
export async function uploadLabelToOneDrive(input: {
  origin: string;
  buffer: Buffer;
  contentType: string;
  folderPath: string;
  fileName: string;
}): Promise<{ status: number; body: LabelUploadSuccess | LabelUploadFailure }> {
  const tokenRes = await fetch(`${input.origin}/api/onedrive/token`);
  const tokenJson = tokenRes.ok
    ? ((await tokenRes.json()) as { accessToken?: string })
    : null;
  const accessToken = tokenJson?.accessToken;
  if (!accessToken) {
    return uploadLabelViaGoogleDriveFallback(input);
  }

  if (input.buffer.length > ONEDRIVE_LABEL_MAX_BYTES) {
    return {
      status: 400,
      body: {
        error:
          "File too large for simple upload (max 4 MB). Use smaller file or implement chunked upload.",
      },
    };
  }

  const pathForGraph = `${input.folderPath}/${input.fileName}`.replace(/\/+/g, "/");
  const uploadUrl = `${GRAPH_BASE}/me/drive/root:/${pathForGraph}:/content`;
  const uploadRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": input.contentType || "application/octet-stream",
    },
    body: new Uint8Array(input.buffer),
  });

  if (!uploadRes.ok) {
    const errText = await uploadRes.text();
    console.error("OneDrive upload error:", errText);
    return { status: 500, body: { error: "Label upload failed." } };
  }

  const item = (await uploadRes.json()) as {
    id?: string;
    name?: string;
    webUrl?: string;
    "@microsoft.graph.downloadUrl"?: string;
  };

  let viewUrl = item.webUrl;
  if (item.id) {
    try {
      const linkRes = await fetch(`${GRAPH_BASE}/me/drive/items/${item.id}/createLink`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ type: "view", scope: "anonymous" }),
      });
      if (linkRes.ok) {
        const linkData = (await linkRes.json()) as { link?: { webUrl?: string } };
        if (linkData.link?.webUrl) viewUrl = linkData.link.webUrl;
      }
    } catch {
      // keep viewUrl as item.webUrl if createLink fails
    }
  }

  return {
    status: 200,
    body: {
      success: true,
      backend: "onedrive",
      fileId: item.id,
      fileName: item.name,
      storagePath: pathForGraph,
      downloadURL: item["@microsoft.graph.downloadUrl"] || item.webUrl,
      webUrl: viewUrl || item.webUrl,
    },
  };
}

/**
 * White-label partner: Firebase Storage via Admin SDK (no partner OneDrive).
 * Returns a tokenized download URL so labels open the same way OneDrive share links did.
 */
export async function uploadLabelToPartnerFirebaseStorage(input: {
  organizationId: string;
  clientLabel: string;
  clientUserId: string;
  uploadedBy: string;
  buffer: Buffer;
  contentType: string;
  fileName: string;
  now?: Date;
}): Promise<LabelUploadSuccess> {
  if (input.buffer.length > PARTNER_LABEL_MAX_BYTES) {
    throw new Error("Label file is larger than 10 MB.");
  }
  const now = input.now ?? new Date();
  const stamp = now.toISOString().replace(/[:.]/g, "-");
  const storagePath = buildPartnerShippingLabelStoragePath({
    organizationId: input.organizationId,
    clientLabel: input.clientLabel,
    year: String(now.getFullYear()),
    month: String(now.getMonth() + 1).padStart(2, "0"),
    day: String(now.getDate()).padStart(2, "0"),
    // Timestamp prefix keeps repeat uploads of "label.pdf" from overwriting each other.
    fileName: `${stamp}_${input.fileName}`,
  });

  const bucket = adminStorageBucket();
  const token = randomUUID();
  await bucket.file(storagePath).save(input.buffer, {
    resumable: false,
    metadata: {
      contentType: input.contentType || "application/octet-stream",
      cacheControl: "private, max-age=3600",
      metadata: {
        firebaseStorageDownloadTokens: token,
        organizationId: input.organizationId,
        clientUserId: input.clientUserId,
        uploadedBy: input.uploadedBy,
      },
    },
  });

  const url = firebaseDownloadUrl(bucket.name, storagePath, token);
  return {
    success: true,
    backend: "firebase_storage",
    fileName: storagePath.split("/").pop() || input.fileName,
    storagePath,
    downloadURL: url,
    webUrl: url,
  };
}

type LabelUploadAuth =
  | { ok: true; uid: string; clientUserId: string; clientLabel: string }
  | { ok: false; status: number; error: string };

/**
 * Signed-in caller may upload for `requestedClientUserId` when they are that client,
 * platform staff, a same-org partner operator, or a warehouse-ops operator.
 */
export async function authorizeLabelUpload(
  request: NextRequest,
  requestedClientUserId: string | null | undefined,
  fallbackClientName: string
): Promise<LabelUploadAuth> {
  const decoded = await verifyBearerToken(request);
  if (!decoded?.uid) {
    return { ok: false, status: 401, error: "Please sign in again to upload labels." };
  }
  const uid = decoded.uid;
  const dataUid = await resolveClientDataUid(uid);
  const clientUserId = String(requestedClientUserId || "").trim() || dataUid;

  if (clientUserId !== uid) {
    const manage = await assertCanManageClientUser(request, clientUserId);
    if (!manage.ok) {
      if (manage.status === 401) return manage;
      // Warehouse Ops operators upload FBA labels on behalf of any client.
      const actorSnap = await adminDb().collection("users").doc(uid).get();
      const actor = actorSnap.exists ? actorSnap.data() || {} : null;
      const profile = actor ? ({ uid, ...actor } as unknown as UserProfile) : null;
      const isOps =
        Boolean(profile) &&
        (hasRole(profile, "warehouse_operator") ||
          hasFeature(profile, "ops_receive") ||
          hasFeature(profile, "ops_pick") ||
          hasFeature(profile, "ops_pack"));
      if (!isOps) return manage;
    }
  }

  const targetSnap = await adminDb().collection("users").doc(clientUserId).get();
  const target = targetSnap.exists ? targetSnap.data() || {} : {};
  const clientLabel =
    String(fallbackClientName || "").trim() ||
    String(target.companyName || target.name || target.email || clientUserId).trim() ||
    clientUserId;
  return { ok: true, uid, clientUserId, clientLabel };
}

/**
 * Shared POST handler:
 * - partner org (via the client's organizationId) → Firebase Storage `shipping-labels/{orgId}/…`
 * - PrepCorex master → OneDrive (existing behavior)
 */
export async function handleLabelUploadPost(request: NextRequest): Promise<NextResponse> {
  try {
    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const clientName = String(formData.get("clientName") || "").trim();
    const folderPath = String(formData.get("folderPath") || "").trim();
    const suggestedFileName = formData.get("fileName") as string | null;
    const clientUserIdRaw = String(formData.get("clientUserId") || "").trim();

    if (!file || !clientName || !folderPath) {
      return NextResponse.json(
        { error: "Missing required fields: file, clientName, or folderPath" },
        { status: 400 }
      );
    }
    if (!isAllowedLabelMimeType(file.type)) {
      return NextResponse.json(
        { error: "Only PDF files and images (JPG, PNG) are allowed" },
        { status: 400 }
      );
    }

    const access = await authorizeLabelUpload(request, clientUserIdRaw, clientName);
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }

    const fileName = normalizeLabelFileName(file, suggestedFileName);
    const buffer = Buffer.from(await file.arrayBuffer());
    const { resolveOrganizationIdForUser } = await import(
      "@/lib/organization-connectors-server"
    );
    const actorOrganizationId = await resolveOrganizationIdForUser(access.uid);
    const media = await resolveOrgMediaStorage({
      clientUserId: access.clientUserId,
      actorOrganizationId,
    });
    if (
      actorOrganizationId &&
      (media.backend !== "firebase_storage" || !media.organizationId)
    ) {
      // Partner operators never fall through to OneDrive/Drive.
      return NextResponse.json(
        {
          error:
            "White-label label uploads use Firebase Storage. Assign this client to your organization, then try again.",
        },
        { status: 400 }
      );
    }

    if (media.backend === "firebase_storage" && media.organizationId) {
      try {
        const result = await uploadLabelToPartnerFirebaseStorage({
          organizationId: media.organizationId,
          clientLabel: access.clientLabel,
          clientUserId: access.clientUserId,
          uploadedBy: access.uid,
          buffer,
          contentType: file.type,
          fileName,
        });
        return NextResponse.json(result);
      } catch (e) {
        console.error("[labels/upload] partner Firebase Storage upload failed", e);
        const message = e instanceof Error ? e.message : "";
        return NextResponse.json(
          {
            error: /larger than 10 MB|NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET/.test(message)
              ? message
              : "Label upload failed.",
          },
          { status: /larger than 10 MB/.test(message) ? 400 : 500 }
        );
      }
    }

    const oneDrive = await uploadLabelToOneDrive({
      origin: request.nextUrl.origin,
      buffer,
      contentType: file.type,
      folderPath,
      fileName,
    });
    return NextResponse.json(oneDrive.body, { status: oneDrive.status });
  } catch (error: unknown) {
    console.error("[labels/upload] error:", error);
    return NextResponse.json({ error: "Label upload failed." }, { status: 500 });
  }
}
