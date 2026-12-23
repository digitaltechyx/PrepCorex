import { google, type drive_v3 } from "googleapis";
import { adminDb } from "@/lib/firebase-admin";
import { cleanCameraLabel } from "@/lib/warehouse-camera-server";
import {
  resolveOrganizationGoogleDriveRefreshToken,
  resolveOrganizationIdForUser,
} from "@/lib/organization-connectors-server";

export async function getGoogleDriveRefreshToken(options?: {
  organizationId?: string | null;
  clientUserId?: string | null;
}): Promise<string> {
  let organizationId = String(options?.organizationId || "").trim() || null;
  if (!organizationId && options?.clientUserId) {
    organizationId = await resolveOrganizationIdForUser(options.clientUserId);
  }
  // Partner orgs no longer use Drive for Ops media (Firebase Storage). Do not
  // fall back to PrepCorex system Drive when an organizationId is present.
  if (organizationId) {
    const orgToken = await resolveOrganizationGoogleDriveRefreshToken(organizationId);
    if (orgToken) return orgToken;
    throw new Error(
      "Partner organizations use Firebase Storage for media uploads. Google Drive is only for PrepCorex."
    );
  }

  const snap = await adminDb().collection("system").doc("googleDrive").get();
  const data = snap.exists ? snap.data() : null;
  if (data?.disabled === true) {
    throw new Error("Google Drive is disconnected");
  }
  const token =
    String(data?.refreshToken || "") || process.env.GOOGLE_DRIVE_REFRESH_TOKEN || "";
  if (!token) {
    throw new Error("Google Drive is not connected");
  }
  return token;
}

export async function getGoogleDriveClient(options?: {
  organizationId?: string | null;
  clientUserId?: string | null;
}): Promise<{
  drive: drive_v3.Drive;
  accessToken: string;
}> {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("Google Drive OAuth credentials are not configured");
  }
  const auth = new google.auth.OAuth2(
    clientId,
    clientSecret,
    process.env.GOOGLE_REDIRECT_URI
  );
  auth.setCredentials({ refresh_token: await getGoogleDriveRefreshToken(options) });
  const access = await auth.getAccessToken();
  if (!access.token) {
    throw new Error("Google Drive access token could not be created");
  }
  return {
    drive: google.drive({ version: "v3", auth }),
    accessToken: access.token,
  };
}

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

async function ensureFolder(
  drive: drive_v3.Drive,
  parentId: string,
  name: string
): Promise<string> {
  const safeName = cleanCameraLabel(name, "Unknown");
  const result = await drive.files.list({
    q: `'${escapeDriveQuery(parentId)}' in parents and name='${escapeDriveQuery(
      safeName
    )}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    fields: "files(id,name)",
    pageSize: 1,
    spaces: "drive",
  });
  const existing = result.data.files?.[0]?.id;
  if (existing) return existing;
  const created = await drive.files.create({
    requestBody: {
      name: safeName,
      mimeType: "application/vnd.google-apps.folder",
      parents: [parentId],
    },
    fields: "id",
  });
  if (!created.data.id) throw new Error(`Could not create Drive folder ${safeName}`);
  return created.data.id;
}

export const WAREHOUSE_OPS_RECORDINGS_ROOT = "PrepCorex Warehouse Ops Recordings";

/**
 * Drive path:
 * PrepCorex Warehouse Ops Recordings
 * / {warehouse code}
 *   / {year}
 *     / {month}
 *       / {day}
 *         / {client name}
 *           / {Inbound|Outbound|Return - details - req YYYY-MM-DD}
 *             / {Receiving|Pick|Pack|Dispatch YYYY-MM-DD}
 *               / video file
 *
 * If GOOGLE_DRIVE_VIDEO_FOLDER_ID is set, that folder is treated as the root
 * (rename it to PrepCorex Warehouse Ops Recordings in Drive if desired).
 */
export async function ensureWarehouseVideoFolder(input: {
  drive: drive_v3.Drive;
  warehouseCode: string;
  year: string;
  month: string;
  day: string;
  clientLabel: string;
  requestFolderName: string;
  /** Stage folder including recording date, e.g. `Receiving 2026-08-25`. */
  stageFolder: string;
}): Promise<{ folderId: string; storagePath: string }> {
  let parentId = process.env.GOOGLE_DRIVE_VIDEO_FOLDER_ID || "root";
  const parts: string[] = [];
  if (!process.env.GOOGLE_DRIVE_VIDEO_FOLDER_ID) {
    parentId = await ensureFolder(input.drive, parentId, WAREHOUSE_OPS_RECORDINGS_ROOT);
    parts.push(WAREHOUSE_OPS_RECORDINGS_ROOT);
  }

  const folderNames = [
    input.warehouseCode,
    input.year,
    input.month,
    input.day,
    input.clientLabel,
    input.requestFolderName,
    input.stageFolder,
  ];
  for (const folderName of folderNames) {
    parentId = await ensureFolder(input.drive, parentId, folderName);
    parts.push(cleanCameraLabel(folderName, "Unknown"));
  }
  return { folderId: parentId, storagePath: parts.join("/") };
}

export const TRAINING_VIDEOS_ROOT = "PrepCorex Training Videos";

export async function ensureTrainingVideosFolder(
  drive: drive_v3.Drive
): Promise<{ folderId: string; storagePath: string }> {
  const parentId = process.env.GOOGLE_DRIVE_VIDEO_FOLDER_ID || "root";
  const folderId = await ensureFolder(drive, parentId, TRAINING_VIDEOS_ROOT);
  return { folderId, storagePath: TRAINING_VIDEOS_ROOT };
}

export const PROOF_OF_DELIVERY_ROOT = "PrepCorex Proof of Fulfilment";
export const INBOUND_EVIDENCE_ROOT = "PrepCorex Inbound Evidence";

/**
 * Drive path:
 * PrepCorex Proof of Fulfilment | PrepCorex Inbound Evidence
 * / {client}
 *   / {order or request id}
 *     / {YYYY}/{MM}/{DD}
 *       / file
 */
export async function ensureProofOfDeliveryFolder(input: {
  drive: drive_v3.Drive;
  clientLabel: string;
  orderLabel: string;
  year: string;
  month: string;
  day: string;
  /** Defaults to outbound proof of fulfilment root. */
  rootFolderName?: string;
}): Promise<{ folderId: string; storagePath: string }> {
  let parentId = process.env.GOOGLE_DRIVE_VIDEO_FOLDER_ID || "root";
  const parts: string[] = [];
  const rootName = input.rootFolderName || PROOF_OF_DELIVERY_ROOT;
  parentId = await ensureFolder(input.drive, parentId, rootName);
  parts.push(rootName);

  const folderNames = [
    input.clientLabel,
    input.orderLabel,
    input.year,
    input.month,
    input.day,
  ];
  for (const folderName of folderNames) {
    parentId = await ensureFolder(input.drive, parentId, folderName);
    parts.push(cleanCameraLabel(folderName, "Unknown"));
  }
  return { folderId: parentId, storagePath: parts.join("/") };
}

export async function startGoogleDriveResumableVideoUpload(input: {
  accessToken: string;
  folderId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  origin: string;
  description?: string;
}): Promise<string> {
  const response = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size,webViewLink",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${input.accessToken}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": input.mimeType,
        "X-Upload-Content-Length": String(input.sizeBytes),
        Origin: input.origin,
      },
      body: JSON.stringify({
        name: input.fileName,
        parents: [input.folderId],
        description: input.description || "PrepCorex warehouse ops recording",
      }),
    }
  );
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Google Drive upload could not start (${response.status}): ${detail}`);
  }
  const uploadUrl = response.headers.get("location");
  if (!uploadUrl) throw new Error("Google Drive did not return a resumable upload URL");
  return uploadUrl;
}

/** Rename an existing Drive file (metadata only). */
export async function renameGoogleDriveFile(
  driveFileId: string,
  newName: string
): Promise<void> {
  const id = String(driveFileId || "").trim();
  const name = String(newName || "").trim();
  if (!id || !name) return;
  const { drive } = await getGoogleDriveClient();
  await drive.files.update({
    fileId: id,
    requestBody: { name },
    fields: "id,name",
  });
}

/**
 * Keep the upload timestamp prefix on Drive filenames when present
 * (`2026-03-09T12-34-56-789Z_original.ext` → same stamp + new base).
 */
export function driveFileNameWithPreservedStamp(
  existingDriveNameOrPath: string | null | undefined,
  newSafeBase: string
): string {
  const base = String(existingDriveNameOrPath || "").split("/").pop() || "";
  const match = base.match(/^(\d{4}-\d{2}-\d{2}T[\d\-]+Z_)(.*)$/);
  if (match) return `${match[1]}${newSafeBase}`;
  return newSafeBase;
}
