export const TRAINING_VIDEOS_COLLECTION = "trainingVideos";
export const TRAINING_VIDEO_MAX_BYTES = 800 * 1024 * 1024;

export type TrainingVideoStatus = "uploading" | "ready";

export type TrainingVideo = {
  id: string;
  title: string;
  status: TrainingVideoStatus;
  driveFileId: string | null;
  driveFileName: string;
  storagePath: string;
  mimeType: string;
  originalBytes: number;
  compressedBytes: number;
  assignedUserId: string | null;
  assignedUserName: string | null;
  uploadedBy: string;
  uploadedByName: string | null;
  createdAtMs: number;
};

export function isTrainingVideoFile(file: { name?: string; type?: string }): boolean {
  const mime = String(file.type || "").toLowerCase();
  if (mime.startsWith("video/")) return true;
  const ext = String(file.name || "").split(".").pop()?.toLowerCase() || "";
  return ["mp4", "webm", "mov", "m4v", "mkv"].includes(ext);
}

export function safeTrainingVideoTitle(value: string): string {
  return String(value || "")
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}
