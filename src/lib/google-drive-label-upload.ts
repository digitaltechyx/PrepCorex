import { Readable } from "stream";
import { getGoogleDriveClient } from "@/lib/google-drive-video-server";

function escapeDriveQuery(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

export type GoogleDriveLabelUploadResult = {
  fileId: string;
  fileName: string;
  storagePath: string;
  downloadURL: string;
  webUrl: string;
};

/**
 * Upload a shipping label into the admin Google Drive.
 * folderPath is Year/Month/Client/Date — the file name is stored in that date folder.
 */
export async function uploadLabelToGoogleDrive(input: {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
  folderPath: string;
}): Promise<GoogleDriveLabelUploadResult> {
  const { drive } = await getGoogleDriveClient();
  const folderParts = input.folderPath
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean);

  let parentFolderId = process.env.GOOGLE_DRIVE_FOLDER_ID || "root";
  for (const folderName of folderParts) {
    const existing = await drive.files.list({
      q: `'${escapeDriveQuery(parentFolderId)}' in parents and name='${escapeDriveQuery(folderName)}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
      fields: "files(id, name)",
      pageSize: 1,
      spaces: "drive",
    });
    let folderId = existing.data.files?.[0]?.id;
    if (!folderId) {
      const created = await drive.files.create({
        requestBody: {
          name: folderName,
          mimeType: "application/vnd.google-apps.folder",
          parents: [parentFolderId],
        },
        fields: "id",
      });
      folderId = created.data.id || undefined;
    }
    if (!folderId) throw new Error(`Could not create Google Drive folder ${folderName}`);
    parentFolderId = folderId;
  }

  const uploaded = await drive.files.create({
    requestBody: {
      name: input.fileName,
      parents: [parentFolderId],
    },
    media: {
      mimeType: input.mimeType || "application/octet-stream",
      body: Readable.from(input.buffer),
    },
    fields: "id, name, webViewLink, webContentLink",
  });

  const fileId = uploaded.data.id;
  if (!fileId) throw new Error("Google Drive did not return a file id");

  await drive.permissions.create({
    fileId,
    requestBody: { role: "reader", type: "anyone" },
  });

  const fileInfo = await drive.files.get({
    fileId,
    fields: "id, name, webViewLink, webContentLink",
  });

  const webUrl = fileInfo.data.webViewLink || "";
  return {
    fileId,
    fileName: fileInfo.data.name || input.fileName,
    storagePath: `${folderParts.join("/")}/${input.fileName}`.replace(/\/+/g, "/"),
    downloadURL: fileInfo.data.webContentLink || webUrl,
    webUrl,
  };
}
