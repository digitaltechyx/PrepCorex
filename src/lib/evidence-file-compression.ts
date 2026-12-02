/**
 * Client-side compression for proof-of-fulfilment / inbound evidence uploads.
 * Images → browser-image-compression; PDF → existing pdf compressor; video →
 * canvas + MediaRecorder re-encode; other types pass through if we can't shrink.
 */

import imageCompression from "browser-image-compression";
import { compressPDF } from "@/lib/pdf-compression";

export type EvidenceCompressionResult = {
  file: File;
  originalBytes: number;
  compressedBytes: number;
  /** True when we produced a smaller (or equal) file after an attempt. */
  compressed: boolean;
};

function baseName(name: string): string {
  const trimmed = String(name || "file").trim() || "file";
  const i = trimmed.lastIndexOf(".");
  return i > 0 ? trimmed.slice(0, i) : trimmed;
}

function isImage(file: File): boolean {
  const mime = (file.type || "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  return ["jpg", "jpeg", "png", "webp", "gif", "heic", "bmp"].includes(ext);
}

function isVideo(file: File): boolean {
  const mime = (file.type || "").toLowerCase();
  if (mime.startsWith("video/")) return true;
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  return ["mp4", "webm", "mov", "m4v"].includes(ext);
}

function isPdf(file: File): boolean {
  const mime = (file.type || "").toLowerCase();
  if (mime === "application/pdf" || mime.includes("pdf")) return true;
  return (file.name.split(".").pop()?.toLowerCase() || "") === "pdf";
}

function isTextLike(file: File): boolean {
  const mime = (file.type || "").toLowerCase();
  if (mime === "text/plain" || mime === "text/csv") return true;
  const ext = file.name.split(".").pop()?.toLowerCase() || "";
  return ["txt", "csv"].includes(ext);
}

async function compressImageFile(file: File): Promise<File> {
  const compressed = await imageCompression(file, {
    maxSizeMB: 0.45,
    maxWidthOrHeight: 1600,
    useWebWorker: true,
    initialQuality: 0.72,
    fileType: "image/jpeg",
  });
  // Second pass if still large
  if (compressed.size > 500 * 1024) {
    try {
      const tighter = await imageCompression(compressed, {
        maxSizeMB: 0.35,
        maxWidthOrHeight: 1280,
        useWebWorker: true,
        initialQuality: 0.62,
        fileType: "image/jpeg",
      });
      if (tighter.size < compressed.size) {
        return new File([tighter], `${baseName(file.name)}.jpg`, {
          type: "image/jpeg",
          lastModified: Date.now(),
        });
      }
    } catch {
      /* keep first pass */
    }
  }
  return new File([compressed], `${baseName(file.name)}.jpg`, {
    type: "image/jpeg",
    lastModified: Date.now(),
  });
}

async function compressPdfFile(file: File): Promise<File> {
  const result = await compressPDF(file);
  if (result.success && result.file && result.file.size <= file.size) {
    return result.file;
  }
  return file;
}

function pickRecorderMime(): { mimeType: string; extension: string } {
  if (typeof MediaRecorder === "undefined") {
    return { mimeType: "", extension: "webm" };
  }
  const candidates = [
    { mimeType: "video/webm;codecs=vp9,opus", extension: "webm" },
    { mimeType: "video/webm;codecs=vp8,opus", extension: "webm" },
    { mimeType: "video/webm", extension: "webm" },
    { mimeType: "video/mp4", extension: "mp4" },
  ];
  for (const c of candidates) {
    if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
  }
  return { mimeType: "", extension: "webm" };
}

/**
 * Re-encode video at lower bitrate (and scale via canvas when captureStream is missing).
 * Falls back to original on failure. Skips files already under ~2.5 MB.
 */
async function compressVideoFile(file: File): Promise<File> {
  if (typeof document === "undefined" || typeof MediaRecorder === "undefined") {
    return file;
  }
  if (file.size <= 2.5 * 1024 * 1024) return file;

  const objectUrl = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.src = objectUrl;

    await new Promise<void>((resolve, reject) => {
      video.addEventListener("loadedmetadata", () => resolve(), { once: true });
      video.addEventListener(
        "error",
        () => reject(new Error("Could not load video for compression")),
        { once: true }
      );
    });

    const srcW = video.videoWidth || 1280;
    const srcH = video.videoHeight || 720;
    const maxEdge = 960;
    const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
    const width = Math.max(2, Math.round((srcW * scale) / 2) * 2);
    const height = Math.max(2, Math.round((srcH * scale) / 2) * 2);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;

    type CaptureCapable = HTMLVideoElement & {
      captureStream?: (frameRate?: number) => MediaStream;
    };
    const captureCapable = video as CaptureCapable;
    let stream: MediaStream;
    let useCanvasDraw = false;
    if (typeof captureCapable.captureStream === "function") {
      stream = captureCapable.captureStream(15);
    } else {
      stream = canvas.captureStream(15);
      useCanvasDraw = true;
    }

    const { mimeType, extension } = pickRecorderMime();
    const bitsPerSecond = 450_000;
    const recorder = mimeType
      ? new MediaRecorder(stream, {
          mimeType,
          videoBitsPerSecond: bitsPerSecond,
          audioBitsPerSecond: 48_000,
        })
      : new MediaRecorder(stream, {
          videoBitsPerSecond: bitsPerSecond,
          audioBitsPerSecond: 48_000,
        });

    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    const done = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () => {
        resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || "video/webm" }));
      };
      recorder.onerror = () => reject(new Error("Video compression recorder failed"));
    });

    recorder.start(500);
    await video.play().catch(() => undefined);

    if (useCanvasDraw) {
      const draw = () => {
        if (video.ended || video.paused) return;
        ctx.drawImage(video, 0, 0, width, height);
        requestAnimationFrame(draw);
      };
      draw();
    }

    await new Promise<void>((resolve) => {
      video.addEventListener("ended", () => resolve(), { once: true });
      window.setTimeout(() => {
        try {
          video.pause();
        } catch {
          /* ignore */
        }
        resolve();
      }, Math.min(240_000, Math.ceil((video.duration || 60) * 1000) + 2000));
    });

    if (recorder.state !== "inactive") recorder.stop();
    stream.getTracks().forEach((t) => t.stop());

    const blob = await done;
    if (!blob.size || blob.size >= file.size * 0.98) {
      return file;
    }
    return new File([blob], `${baseName(file.name)}.${extension}`, {
      type: blob.type || mimeType || "video/webm",
      lastModified: Date.now(),
    });
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function compressTextLike(file: File): Promise<File> {
  // Gzip when CompressionStream exists; browsers that support it shrink CSV/TXT a lot.
  if (typeof CompressionStream === "undefined") return file;
  try {
    const stream = file.stream().pipeThrough(new CompressionStream("gzip"));
    const blob = await new Response(stream).blob();
    if (!blob.size || blob.size >= file.size) return file;
    return new File([blob], `${file.name}.gz`, {
      type: "application/gzip",
      lastModified: Date.now(),
    });
  } catch {
    return file;
  }
}

/**
 * Compress an evidence file as much as practical in the browser.
 * Always returns a File (original if compression is impossible or larger).
 */
export async function compressEvidenceFile(file: File): Promise<EvidenceCompressionResult> {
  const originalBytes = file.size;
  let out = file;

  try {
    if (isImage(file)) {
      out = await compressImageFile(file);
    } else if (isPdf(file)) {
      out = await compressPdfFile(file);
    } else if (isVideo(file)) {
      out = await compressVideoFile(file);
    } else if (isTextLike(file)) {
      out = await compressTextLike(file);
    }
  } catch {
    out = file;
  }

  if (out.size > originalBytes) {
    out = file;
  }

  return {
    file: out,
    originalBytes,
    compressedBytes: out.size,
    compressed: out.size < originalBytes,
  };
}
