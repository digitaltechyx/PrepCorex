/**
 * Browser re-encode for training videos. Keeps audio, lowers resolution and bitrate.
 */

function baseName(name: string): string {
  const trimmed = String(name || "video").trim() || "video";
  const i = trimmed.lastIndexOf(".");
  return i > 0 ? trimmed.slice(0, i) : trimmed;
}

function pickRecorderMime(): { mimeType: string; extension: string } {
  const candidates = [
    { mimeType: "video/webm;codecs=vp8,opus", extension: "webm" },
    { mimeType: "video/webm;codecs=vp9,opus", extension: "webm" },
    { mimeType: "video/webm", extension: "webm" },
    { mimeType: "video/mp4", extension: "mp4" },
  ];
  for (const candidate of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(candidate.mimeType)) {
      return candidate;
    }
  }
  return { mimeType: "", extension: "webm" };
}

export async function compressTrainingVideo(
  file: File,
  onProgress?: (percent: number) => void
): Promise<File> {
  if (typeof document === "undefined" || typeof MediaRecorder === "undefined") return file;
  if (file.size <= 1.5 * 1024 * 1024) {
    onProgress?.(100);
    return file;
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.muted = false;
    video.volume = 0;
    video.playsInline = true;
    video.preload = "auto";
    video.src = objectUrl;

    await new Promise<void>((resolve, reject) => {
      video.addEventListener("loadedmetadata", () => resolve(), { once: true });
      video.addEventListener("error", () => reject(new Error("Could not load video")), { once: true });
    });

    const srcW = video.videoWidth || 1280;
    const srcH = video.videoHeight || 720;
    const maxEdge = 720;
    const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
    const width = Math.max(2, Math.round((srcW * scale) / 2) * 2);
    const height = Math.max(2, Math.round((srcH * scale) / 2) * 2);

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;

    const canvasStream = canvas.captureStream(12);
    type CaptureCapable = HTMLVideoElement & { captureStream?: () => MediaStream };
    const sourceStream =
      typeof (video as CaptureCapable).captureStream === "function"
        ? (video as CaptureCapable).captureStream!()
        : null;
    const audioTracks = sourceStream?.getAudioTracks() || [];
    const stream = new MediaStream([...canvasStream.getVideoTracks(), ...audioTracks]);

    const { mimeType, extension } = pickRecorderMime();
    const recorder = mimeType
      ? new MediaRecorder(stream, {
          mimeType,
          videoBitsPerSecond: 280_000,
          audioBitsPerSecond: 32_000,
        })
      : new MediaRecorder(stream, {
          videoBitsPerSecond: 280_000,
          audioBitsPerSecond: 32_000,
        });

    const chunks: Blob[] = [];
    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    };
    const done = new Promise<Blob>((resolve, reject) => {
      recorder.onstop = () =>
        resolve(new Blob(chunks, { type: recorder.mimeType || mimeType || "video/webm" }));
      recorder.onerror = () => reject(new Error("Video compression failed"));
    });

    recorder.start(500);
    const draw = () => {
      if (video.ended) return;
      ctx.drawImage(video, 0, 0, width, height);
      if (video.duration > 0) {
        onProgress?.(Math.min(95, Math.round((video.currentTime / video.duration) * 95)));
      }
      if (!video.paused && !video.ended) requestAnimationFrame(draw);
    };

    await video.play();
    draw();

    const durationMs = Math.ceil((Number.isFinite(video.duration) ? video.duration : 60) * 1000) + 4000;
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(() => {
        try {
          video.pause();
        } catch {
          /* ignore */
        }
        resolve();
      }, Math.min(45 * 60 * 1000, durationMs));
      video.addEventListener(
        "ended",
        () => {
          window.clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    });

    if (recorder.state !== "inactive") recorder.stop();
    stream.getTracks().forEach((track) => track.stop());
    sourceStream?.getTracks().forEach((track) => track.stop());

    const blob = await done;
    onProgress?.(100);
    if (!blob.size || blob.size >= file.size * 0.98) return file;
    return new File([blob], `${baseName(file.name)}.${extension}`, {
      type: blob.type || mimeType || "video/webm",
      lastModified: Date.now(),
    });
  } catch {
    onProgress?.(100);
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
