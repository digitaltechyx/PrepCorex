import type { User } from "firebase/auth";
import type { ProofOfDeliveryFile } from "@/lib/proof-of-delivery";
import { proofOfDeliveryFileUrl } from "@/lib/proof-of-delivery";
import { compressEvidenceFile } from "@/lib/evidence-file-compression";

async function podFetch<T>(
  user: User,
  path: string,
  init?: RequestInit
): Promise<T> {
  const token = await user.getIdToken();
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      String((data as { error?: string }).error || `Request failed (${res.status})`)
    );
  }
  return data as T;
}

export async function listProofOfDeliveryFilesClient(
  user: User,
  input: {
    clientUserId: string;
    shipmentRequestId?: string | null;
    shippedId?: string | null;
    inventoryRequestId?: string | null;
    inventoryItemId?: string | null;
    inboundBatchId?: string | null;
  }
): Promise<ProofOfDeliveryFile[]> {
  const params = new URLSearchParams({
    clientUserId: input.clientUserId,
  });
  if (input.shipmentRequestId) params.set("shipmentRequestId", input.shipmentRequestId);
  if (input.shippedId) params.set("shippedId", input.shippedId);
  if (input.inventoryRequestId) params.set("inventoryRequestId", input.inventoryRequestId);
  if (input.inventoryItemId) params.set("inventoryItemId", input.inventoryItemId);
  if (input.inboundBatchId) params.set("inboundBatchId", input.inboundBatchId);
  const data = await podFetch<{ files: ProofOfDeliveryFile[] }>(
    user,
    `/api/proof-of-delivery?${params.toString()}`
  );
  return Array.isArray(data.files) ? data.files : [];
}

export async function uploadProofOfDeliveryFile(
  user: User,
  input: {
    clientUserId: string;
    shipmentRequestId?: string | null;
    shippedId?: string | null;
    inventoryRequestId?: string | null;
    inventoryItemId?: string | null;
    inboundBatchId?: string | null;
    purpose?: "dispatch" | "inbound";
    file: File;
    onProgress?: (percent: number) => void;
  }
): Promise<ProofOfDeliveryFile> {
  // Compress before asking Drive for an upload URL so size/mime match the bytes we PUT.
  input.onProgress?.(2);
  const { file } = await compressEvidenceFile(input.file);
  input.onProgress?.(8);

  const start = await podFetch<{
    backend?: "google_drive" | "firebase_storage";
    uploadUrl?: string;
    storagePath?: string;
    file: ProofOfDeliveryFile;
  }>(user, "/api/proof-of-delivery/upload-start", {
    method: "POST",
    body: JSON.stringify({
      clientUserId: input.clientUserId,
      shipmentRequestId: input.shipmentRequestId || null,
      shippedId: input.shippedId || null,
      inventoryRequestId: input.inventoryRequestId || null,
      inventoryItemId: input.inventoryItemId || null,
      inboundBatchId: input.inboundBatchId || null,
      purpose: input.purpose || null,
      fileName: file.name,
      mimeType: file.type || "application/octet-stream",
      sizeBytes: file.size,
    }),
  });

  try {
    if (start.backend === "firebase_storage") {
      if (!start.storagePath) throw new Error("Storage path missing");
      const { ref, uploadBytesResumable } = await import("firebase/storage");
      const { storage } = await import("@/lib/firebase");
      const storageRef = ref(storage, start.storagePath);
      await new Promise<void>((resolve, reject) => {
        const task = uploadBytesResumable(storageRef, file, {
          contentType: file.type || "application/octet-stream",
        });
        task.on(
          "state_changed",
          (snap) => {
            if (snap.totalBytes > 0) {
              const uploadPct = Math.round((snap.bytesTransferred / snap.totalBytes) * 92);
              input.onProgress?.(Math.min(100, 8 + uploadPct));
            }
          },
          (err) => reject(err),
          () => resolve()
        );
      });
      input.onProgress?.(100);
      const completed = await podFetch<{ file: ProofOfDeliveryFile }>(
        user,
        `/api/proof-of-delivery/${encodeURIComponent(start.file.id)}/complete`,
        {
          method: "PUT",
          body: JSON.stringify({
            backend: "firebase_storage",
            storagePath: start.storagePath,
          }),
        }
      );
      return completed.file;
    }

    if (!start.uploadUrl) throw new Error("Upload URL missing");
    const uploaded = await new Promise<{ id: string }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", start.uploadUrl!);
      xhr.setRequestHeader(
        "Content-Type",
        file.type || "application/octet-stream"
      );
      xhr.setRequestHeader(
        "Content-Range",
        `bytes 0-${Math.max(0, file.size - 1)}/${file.size}`
      );
      xhr.timeout = 30 * 60 * 1000;
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          // Reserve ~0–8% for compression; map upload into 8–100.
          const uploadPct = Math.round((event.loaded / event.total) * 92);
          input.onProgress?.(Math.min(100, 8 + uploadPct));
        }
      };
      xhr.onerror = () =>
        reject(new Error("Google Drive blocked or lost the browser upload."));
      xhr.onabort = () => reject(new Error("Upload cancelled"));
      xhr.ontimeout = () => reject(new Error("Upload timed out"));
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText) as { id: string });
          } catch {
            reject(new Error("Google Drive returned an invalid upload response"));
          }
        } else {
          reject(
            new Error(
              `Google Drive upload failed (${xhr.status})${
                xhr.responseText ? `: ${xhr.responseText.slice(0, 200)}` : ""
              }`
            )
          );
        }
      };
      xhr.send(file);
    });
    input.onProgress?.(100);
    const completed = await podFetch<{ file: ProofOfDeliveryFile }>(
      user,
      `/api/proof-of-delivery/${encodeURIComponent(start.file.id)}/complete`,
      {
        method: "PUT",
        body: JSON.stringify({ driveFileId: uploaded.id, backend: "google_drive" }),
      }
    );
    return completed.file;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upload failed";
    try {
      await podFetch(
        user,
        `/api/proof-of-delivery/${encodeURIComponent(start.file.id)}/complete`,
        {
          method: "PUT",
          body: JSON.stringify({ failed: true, uploadError: message }),
        }
      );
    } catch {
      /* ignore */
    }
    throw error;
  }
}

export async function deleteProofOfDeliveryFileClient(
  user: User,
  fileId: string
): Promise<void> {
  await podFetch(user, `/api/proof-of-delivery/${encodeURIComponent(fileId)}`, {
    method: "DELETE",
  });
}

export async function renameProofOfDeliveryFileClient(
  user: User,
  fileId: string,
  fileName: string
): Promise<ProofOfDeliveryFile> {
  const data = await podFetch<{ file: ProofOfDeliveryFile }>(
    user,
    `/api/proof-of-delivery/${encodeURIComponent(fileId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ fileName }),
    }
  );
  return data.file;
}

export async function getProofOfDeliveryViewUrl(
  user: User,
  fileId: string
): Promise<string> {
  const token = await user.getIdToken();
  return proofOfDeliveryFileUrl(fileId, token);
}
