"use client";

import type { User } from "firebase/auth";
import type {
  WarehouseCameraSession,
  WarehouseCameraTokenResponse,
} from "@/lib/warehouse-camera-types";

async function cameraFetch<T>(
  user: User,
  url: string,
  init?: RequestInit
): Promise<T> {
  const token = await user.getIdToken();
  const response = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers || {}),
      Authorization: `Bearer ${token}`,
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || "Camera request failed");
  }
  return data as T;
}

export async function createWarehouseCameraSession(
  user: User,
  input: {
    jobType?: "receive" | "pick" | "pack" | "dispatch" | "return";
    clientUserId: string;
    clientDisplayName: string;
    inventoryRequestIds?: string[];
    shipmentRequestIds?: string[];
    productReturnId?: string;
    returnArrivalId?: string;
    requestSummaries?: Array<{
      id: string;
      productName: string;
      sku: string | null;
      quantity: number;
    }>;
    warehouseId: string;
    warehouseLabel: string;
    clipNumber: number;
    source?: "file_import";
    mimeType?: string;
    sizeBytes?: number;
  }
): Promise<{
  session: WarehouseCameraSession;
  token?: string;
  url?: string;
  roomName?: string;
}> {
  return cameraFetch(user, "/api/warehouse-camera/sessions", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function listWarehouseCameraSessions(
  user: User,
  input: {
    requestId?: string;
    shipmentRequestId?: string;
    productReturnId?: string;
    productName?: string;
    sku?: string;
    clientUserId?: string;
    jobType?: string;
    activeOnly?: boolean;
  }
): Promise<WarehouseCameraSession[]> {
  const params = new URLSearchParams();
  if (input.requestId) params.set("requestId", input.requestId);
  if (input.shipmentRequestId) params.set("shipmentRequestId", input.shipmentRequestId);
  if (input.productReturnId) params.set("productReturnId", input.productReturnId);
  if (input.productName) params.set("productName", input.productName);
  if (input.sku) params.set("sku", input.sku);
  if (input.clientUserId) params.set("clientUserId", input.clientUserId);
  if (input.jobType) params.set("jobType", input.jobType);
  if (input.activeOnly) params.set("mode", "active");
  const data = await cameraFetch<{ sessions: WarehouseCameraSession[] }>(
    user,
    `/api/warehouse-camera/sessions?${params.toString()}`
  );
  return data.sessions;
}

export async function importWarehouseCameraVideoFile(
  user: User,
  input: {
    jobType?: "receive" | "pick" | "pack" | "dispatch" | "return";
    clientUserId: string;
    clientDisplayName: string;
    inventoryRequestIds?: string[];
    shipmentRequestIds?: string[];
    productReturnId?: string;
    returnArrivalId?: string;
    requestSummaries?: Array<{
      id: string;
      productName: string;
      sku: string | null;
      quantity: number;
    }>;
    warehouseId: string;
    warehouseLabel: string;
    clipNumber: number;
    file: File;
  },
  onProgress?: (percent: number) => void
): Promise<WarehouseCameraSession> {
  const mimeType = input.file.type || "video/webm";
  const { session } = await createWarehouseCameraSession(user, {
    jobType: input.jobType ?? "receive",
    clientUserId: input.clientUserId,
    clientDisplayName: input.clientDisplayName,
    inventoryRequestIds: input.inventoryRequestIds,
    shipmentRequestIds: input.shipmentRequestIds,
    productReturnId: input.productReturnId,
    returnArrivalId: input.returnArrivalId,
    requestSummaries: input.requestSummaries,
    warehouseId: input.warehouseId,
    warehouseLabel: input.warehouseLabel,
    clipNumber: input.clipNumber,
    source: "file_import",
    mimeType,
    sizeBytes: input.file.size,
  });
  return uploadWarehouseCameraClipToDrive(user, session.id, input.file, onProgress);
}

export async function updateWarehouseCameraSession(
  user: User,
  sessionId: string,
  action: "heartbeat" | "pause" | "resume" | "stop" | "discard",
  details?: { durationMs?: number; sizeBytes?: number; mimeType?: string }
): Promise<WarehouseCameraSession> {
  const data = await cameraFetch<{ session: WarehouseCameraSession }>(
    user,
    `/api/warehouse-camera/sessions/${encodeURIComponent(sessionId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ action, ...details }),
    }
  );
  return data.session;
}

export function warehouseCameraPlaybackUrl(sessionId: string, idToken: string): string {
  const params = new URLSearchParams({ token: idToken });
  return `/api/warehouse-camera/sessions/${encodeURIComponent(sessionId)}/playback?${params.toString()}`;
}

export async function getWarehouseCameraToken(
  user: User,
  sessionId: string,
  role: "publisher" | "viewer"
): Promise<WarehouseCameraTokenResponse> {
  return cameraFetch(
    user,
    `/api/warehouse-camera/sessions/${encodeURIComponent(sessionId)}/token`,
    {
      method: "POST",
      body: JSON.stringify({ role }),
    }
  );
}

export async function uploadWarehouseCameraClipToDrive(
  user: User,
  sessionId: string,
  blob: Blob,
  onProgress?: (percent: number) => void
): Promise<WarehouseCameraSession> {
  const start = await cameraFetch<{
    backend?: "google_drive" | "firebase_storage";
    uploadUrl?: string;
    fileName: string;
    storagePath: string;
  }>(
    user,
    `/api/warehouse-camera/sessions/${encodeURIComponent(sessionId)}/upload`,
    {
      method: "POST",
      body: JSON.stringify({
        sizeBytes: blob.size,
        mimeType: blob.type || "video/webm",
      }),
    }
  );

  try {
    if (start.backend === "firebase_storage") {
      const { ref, uploadBytesResumable } = await import("firebase/storage");
      const { storage } = await import("@/lib/firebase");
      const storageRef = ref(storage, start.storagePath);
      await new Promise<void>((resolve, reject) => {
        const task = uploadBytesResumable(storageRef, blob, {
          contentType: blob.type || "video/webm",
        });
        task.on(
          "state_changed",
          (snap) => {
            if (snap.totalBytes > 0) {
              onProgress?.(Math.round((snap.bytesTransferred / snap.totalBytes) * 100));
            }
          },
          (err) => reject(err),
          () => resolve()
        );
      });
      onProgress?.(100);
      const completed = await cameraFetch<{ session: WarehouseCameraSession }>(
        user,
        `/api/warehouse-camera/sessions/${encodeURIComponent(sessionId)}/upload`,
        {
          method: "PUT",
          body: JSON.stringify({
            backend: "firebase_storage",
            storagePath: start.storagePath,
          }),
        }
      );
      return completed.session;
    }

    if (!start.uploadUrl) {
      throw new Error("Upload URL missing");
    }
    const uploaded = await new Promise<{ id: string }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", start.uploadUrl!);
      xhr.setRequestHeader("Content-Type", blob.type || "video/webm");
      xhr.setRequestHeader(
        "Content-Range",
        `bytes 0-${Math.max(0, blob.size - 1)}/${blob.size}`
      );
      xhr.timeout = 30 * 60 * 1000;
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) {
          onProgress?.(Math.round((event.loaded / event.total) * 100));
        }
      };
      xhr.onerror = () =>
        reject(
          new Error(
            "Google Drive blocked or lost the browser upload. Check the page connection and allowed origin, then retry."
          )
        );
      xhr.onabort = () => reject(new Error("Google Drive upload was cancelled"));
      xhr.ontimeout = () => reject(new Error("Google Drive upload timed out"));
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText) as { id: string });
          } catch {
            reject(new Error("Google Drive returned an invalid upload response"));
          }
        } else {
          const detail = xhr.responseText?.trim().slice(0, 300);
          reject(
            new Error(
              `Google Drive upload failed (${xhr.status})${detail ? `: ${detail}` : ""}`
            )
          );
        }
      };
      xhr.send(blob);
    });
    onProgress?.(100);
    const completed = await cameraFetch<{ session: WarehouseCameraSession }>(
      user,
      `/api/warehouse-camera/sessions/${encodeURIComponent(sessionId)}/upload`,
      {
        method: "PUT",
        body: JSON.stringify({ fileId: uploaded.id, backend: "google_drive" }),
      }
    );
    return completed.session;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Upload failed";
    await cameraFetch(
      user,
      `/api/warehouse-camera/sessions/${encodeURIComponent(sessionId)}/upload`,
      {
        method: "PATCH",
        body: JSON.stringify({ error: message }),
      }
    ).catch(() => undefined);
    throw error;
  }
}
