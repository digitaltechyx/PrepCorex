import type { User } from "firebase/auth";
import { compressTrainingVideo } from "@/lib/training-video-compression";
import type { TrainingVideo } from "@/lib/training-videos";

async function trainingFetch<T>(user: User, path: string, init?: RequestInit): Promise<T> {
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
    throw new Error(String((data as { error?: string }).error || `Request failed (${res.status})`));
  }
  return data as T;
}

export async function listAdminTrainingVideos(user: User): Promise<TrainingVideo[]> {
  const data = await trainingFetch<{ videos: TrainingVideo[] }>(user, "/api/admin/training-videos");
  return Array.isArray(data.videos) ? data.videos : [];
}

export async function listMyTrainingVideos(user: User): Promise<TrainingVideo[]> {
  const data = await trainingFetch<{ videos: TrainingVideo[] }>(user, "/api/training-videos");
  return Array.isArray(data.videos) ? data.videos : [];
}

export async function uploadTrainingVideo(
  user: User,
  input: {
    title: string;
    file: File;
    onProgress?: (percent: number, label: string) => void;
  }
): Promise<TrainingVideo> {
  input.onProgress?.(2, "Compressing video");
  const compressed = await compressTrainingVideo(input.file, (percent) => {
    input.onProgress?.(Math.max(2, Math.round(percent * 0.45)), "Compressing video");
  });
  input.onProgress?.(48, "Starting upload");

  const start = await trainingFetch<{ uploadUrl: string; video: TrainingVideo }>(
    user,
    "/api/admin/training-videos/upload-start",
    {
      method: "POST",
      body: JSON.stringify({
        title: input.title,
        fileName: compressed.name,
        mimeType: compressed.type || "video/webm",
        sizeBytes: compressed.size,
        originalBytes: input.file.size,
      }),
    }
  );

  const uploaded = await new Promise<{ id: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", start.uploadUrl);
    xhr.setRequestHeader("Content-Type", compressed.type || "video/webm");
    xhr.setRequestHeader("Content-Range", `bytes 0-${Math.max(0, compressed.size - 1)}/${compressed.size}`);
    xhr.timeout = 30 * 60 * 1000;
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const uploadPct = Math.round((event.loaded / event.total) * 45);
      input.onProgress?.(Math.min(95, 50 + uploadPct), "Uploading to Google Drive");
    };
    xhr.onerror = () => reject(new Error("Google Drive blocked or lost the browser upload."));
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
        reject(new Error(`Google Drive upload failed (${xhr.status})`));
      }
    };
    xhr.send(compressed);
  });

  input.onProgress?.(97, "Saving video");
  const completed = await trainingFetch<{ video: TrainingVideo }>(
    user,
    `/api/admin/training-videos/${encodeURIComponent(start.video.id)}/complete`,
    {
      method: "PUT",
      body: JSON.stringify({ driveFileId: uploaded.id }),
    }
  );
  input.onProgress?.(100, "Uploaded");
  return completed.video;
}

export async function assignTrainingVideo(
  user: User,
  videoId: string,
  assignedUserId: string | null
): Promise<TrainingVideo> {
  const data = await trainingFetch<{ video: TrainingVideo }>(
    user,
    `/api/admin/training-videos/${encodeURIComponent(videoId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ assignedUserId }),
    }
  );
  return data.video;
}

export async function deleteTrainingVideo(user: User, videoId: string): Promise<void> {
  await trainingFetch(user, `/api/admin/training-videos/${encodeURIComponent(videoId)}`, {
    method: "DELETE",
  });
}

export async function loadTrainingVideoObjectUrl(user: User, videoId: string): Promise<string> {
  const token = await user.getIdToken();
  const res = await fetch(`/api/training-videos/${encodeURIComponent(videoId)}/playback`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(String((data as { error?: string }).error || "Could not load video"));
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}
