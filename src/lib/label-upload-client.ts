import { auth } from "@/lib/firebase";

export type LabelUploadResult = {
  /** URL to store on the shipment request (`webUrl` preferred, then `downloadURL`). */
  url: string;
  webUrl?: string;
  downloadURL?: string;
  storagePath?: string;
  fileName?: string;
  backend?: "onedrive" | "firebase_storage";
};

/**
 * Upload an outbound label through `/api/labels/upload`.
 * White-label partner clients → Firebase Storage; PrepCorex master → OneDrive.
 * Pass `clientUserId` (the shipment owner) so the server resolves the right organization.
 */
export async function uploadLabelViaApi(input: {
  file: File | Blob;
  clientName: string;
  folderPath: string;
  fileName?: string | null;
  clientUserId?: string | null;
}): Promise<LabelUploadResult> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error("Please sign in again to upload labels.");
  }
  const token = await user.getIdToken();

  const formData = new FormData();
  formData.append("file", input.file);
  formData.append("clientName", input.clientName);
  formData.append("folderPath", input.folderPath);
  const name = String(input.fileName || "").trim();
  if (name && name !== "blob") formData.append("fileName", name);
  const clientUserId = String(input.clientUserId || "").trim();
  if (clientUserId) formData.append("clientUserId", clientUserId);

  const response = await fetch("/api/labels/upload", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: formData,
  });
  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
    webUrl?: string;
    downloadURL?: string;
    storagePath?: string;
    fileName?: string;
    backend?: "onedrive" | "firebase_storage";
  };
  if (!response.ok) {
    throw new Error(data.error || "Label upload failed.");
  }
  const url = data.webUrl || data.downloadURL;
  if (!url) throw new Error("Label upload failed.");
  return {
    url,
    webUrl: data.webUrl,
    downloadURL: data.downloadURL,
    storagePath: data.storagePath,
    fileName: data.fileName,
    backend: data.backend,
  };
}
