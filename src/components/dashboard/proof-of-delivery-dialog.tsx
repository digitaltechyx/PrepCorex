"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Camera,
  FileText,
  Loader2,
  Trash2,
  Upload,
  Video,
  Circle,
  Square,
  Eye,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  deleteProofOfDeliveryFileClient,
  getProofOfDeliveryViewUrl,
  listProofOfDeliveryFilesClient,
  uploadProofOfDeliveryFile,
} from "@/lib/proof-of-delivery-client";
import {
  proofOfDeliveryKindLabel,
  validateProofOfDeliveryFile,
  type ProofOfDeliveryFile,
} from "@/lib/proof-of-delivery";
import { ProofOfDeliveryFileName } from "@/components/dashboard/proof-of-delivery-file-name";
import { format } from "date-fns";

type Props = {
  clientUserId: string;
  shipmentRequestId?: string | null;
  shippedId?: string | null;
  orderLabel?: string;
  /** Admin can capture/upload; client is view-only. */
  canUpload?: boolean;
  compact?: boolean;
  triggerLabel?: string;
};

function recorderMimeType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
    "video/mp4",
  ];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function ProofOfDeliveryDialog({
  clientUserId,
  shipmentRequestId,
  shippedId,
  orderLabel,
  canUpload = false,
  compact = false,
  triggerLabel,
}: Props) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [files, setFiles] = useState<ProofOfDeliveryFile[]>([]);
  const [viewing, setViewing] = useState<{
    file: ProofOfDeliveryFile;
    url: string;
  } | null>(null);

  const previewRef = useRef<HTMLVideoElement | null>(null);
  const photoVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const [recording, setRecording] = useState(false);
  const [photoArmed, setPhotoArmed] = useState(false);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (previewRef.current) previewRef.current.srcObject = null;
    if (photoVideoRef.current) photoVideoRef.current.srcObject = null;
  }, []);

  const refresh = useCallback(async () => {
    if (!user || !clientUserId) return;
    if (!shipmentRequestId && !shippedId) return;
    setLoading(true);
    try {
      const list = await listProofOfDeliveryFilesClient(user, {
        clientUserId,
        shipmentRequestId,
        shippedId,
      });
      setFiles(list);
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Could not load proof of fulfilment",
        description: error instanceof Error ? error.message : "Try again",
      });
    } finally {
      setLoading(false);
    }
  }, [user, clientUserId, shipmentRequestId, shippedId, toast]);

  useEffect(() => {
    if (!open) {
      stopStream();
      setRecording(false);
      setPhotoArmed(false);
      setViewing(null);
      return;
    }
    void refresh();
  }, [open, refresh, stopStream]);

  useEffect(() => {
    return () => stopStream();
  }, [stopStream]);

  const uploadOne = async (file: File) => {
    if (!user) return;
    const err = validateProofOfDeliveryFile(file);
    if (err) {
      toast({ variant: "destructive", title: "File not accepted", description: err });
      return;
    }
    setUploading(true);
    setProgress(0);
    try {
      await uploadProofOfDeliveryFile(user, {
        clientUserId,
        shipmentRequestId,
        shippedId,
        file,
        onProgress: setProgress,
      });
      toast({ title: "Uploaded to Google Drive", description: file.name });
      await refresh();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Upload failed",
        description: error instanceof Error ? error.message : "Try again",
      });
    } finally {
      setUploading(false);
      setProgress(0);
    }
  };

  const startPhotoCamera = async () => {
    if (!canUpload || uploading || recording) return;
    try {
      stopStream();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });
      streamRef.current = stream;
      setPhotoArmed(true);
      if (photoVideoRef.current) {
        photoVideoRef.current.srcObject = stream;
        await photoVideoRef.current.play().catch(() => undefined);
      }
    } catch {
      toast({
        variant: "destructive",
        title: "Camera blocked",
        description: "Allow camera access, or upload a photo file.",
      });
    }
  };

  const capturePhoto = async () => {
    const video = photoVideoRef.current;
    if (!video) return;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 1280;
    canvas.height = video.videoHeight || 720;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.7)
    );
    stopStream();
    setPhotoArmed(false);
    if (!blob) {
      toast({ variant: "destructive", title: "Could not capture photo" });
      return;
    }
    const file = new File([blob], `pod-photo-${Date.now()}.jpg`, { type: "image/jpeg" });
    await uploadOne(file);
  };

  const startRecording = async () => {
    if (!canUpload || uploading || recording || photoArmed) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast({
        variant: "destructive",
        title: "Camera unavailable",
        description: "Upload a video file instead.",
      });
      return;
    }
    try {
      stopStream();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: true,
      });
      streamRef.current = stream;
      if (previewRef.current) {
        previewRef.current.srcObject = stream;
        await previewRef.current.play().catch(() => undefined);
      }
      const mimeType = recorderMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        const type = recorder.mimeType || "video/webm";
        const blob = new Blob(chunksRef.current, { type });
        const extension = type.includes("mp4") ? "mp4" : "webm";
        const file = new File([blob], `pod-video-${Date.now()}.${extension}`, { type });
        stopStream();
        setRecording(false);
        void uploadOne(file);
      };
      recorderRef.current = recorder;
      recorder.start(1000);
      setRecording(true);
    } catch {
      stopStream();
      toast({
        variant: "destructive",
        title: "Camera blocked",
        description: "Allow camera and microphone, or upload a video.",
      });
    }
  };

  const stopRecording = () => {
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      recorderRef.current.stop();
    } else {
      stopStream();
      setRecording(false);
    }
  };

  const onPickFiles = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files ? [...event.target.files] : [];
    event.target.value = "";
    for (const file of selected) {
      await uploadOne(file);
    }
  };

  const viewFile = async (file: ProofOfDeliveryFile) => {
    if (!user || file.status !== "ready") return;
    // Toggle closed if this row's preview is already open (one preview at a time).
    if (viewing?.file.id === file.id) {
      setViewing(null);
      return;
    }
    try {
      const url = await getProofOfDeliveryViewUrl(user, file.id);
      setViewing({ file, url });
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Could not open file",
        description: error instanceof Error ? error.message : "Try again",
      });
    }
  };

  const removeFile = async (file: ProofOfDeliveryFile) => {
    if (!user || !canUpload) return;
    try {
      await deleteProofOfDeliveryFileClient(user, file.id);
      toast({ title: "Removed from list" });
      await refresh();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Could not remove",
        description: error instanceof Error ? error.message : "Try again",
      });
    }
  };

  const readyCount = files.filter((f) => f.status === "ready").length;
  const label =
    triggerLabel ||
    (readyCount > 0 ? `POD (${readyCount})` : canUpload ? "Add POD" : "Proof of fulfilment");

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={compact ? "h-8 shrink-0 gap-1 text-xs" : "h-7 shrink-0 gap-1 text-xs"}
        >
          <FileText className="h-3.5 w-3.5" />
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Proof of fulfilment</DialogTitle>
          <DialogDescription>
            {orderLabel ? `Order ${orderLabel}` : "Shipment files"}
            {canUpload
              ? " — photos, videos, PDFs and other files are compressed then uploaded to Google Drive. Client can view them here."
              : " — files uploaded by PrepCorex for this shipment."}
          </DialogDescription>
        </DialogHeader>

        {canUpload ? (
          <div className="space-y-3 rounded-md border p-3">
            <p className="text-xs text-muted-foreground">
              Take a photo, record a video, or upload files (PDF, Office, images, video).
            </p>
            <video
              ref={photoVideoRef}
              className={photoArmed ? "w-full max-h-48 rounded-md bg-black" : "hidden"}
              muted
              playsInline
            />
            <video
              ref={previewRef}
              className={recording ? "w-full max-h-48 rounded-md bg-black" : "hidden"}
              muted
              playsInline
            />
            <div className="flex flex-wrap gap-2">
              {photoArmed ? (
                <>
                  <Button type="button" size="sm" onClick={() => void capturePhoto()} disabled={uploading}>
                    <Camera className="mr-1.5 h-3.5 w-3.5" />
                    Capture
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      stopStream();
                      setPhotoArmed(false);
                    }}
                  >
                    Cancel camera
                  </Button>
                </>
              ) : recording ? (
                <Button type="button" size="sm" variant="destructive" onClick={stopRecording}>
                  <Square className="mr-1.5 h-3.5 w-3.5" />
                  Stop recording
                </Button>
              ) : (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={uploading}
                    onClick={() => void startPhotoCamera()}
                  >
                    <Camera className="mr-1.5 h-3.5 w-3.5" />
                    Take picture
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={uploading}
                    onClick={() => void startRecording()}
                  >
                    <Circle className="mr-1.5 h-3.5 w-3.5 fill-red-500 text-red-500" />
                    Record video
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={uploading}
                    onClick={() => document.getElementById("pod-file-input")?.click()}
                  >
                    <Upload className="mr-1.5 h-3.5 w-3.5" />
                    Upload files
                  </Button>
                  <input
                    id="pod-file-input"
                    type="file"
                    className="hidden"
                    multiple
                    accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,application/pdf"
                    onChange={(e) => void onPickFiles(e)}
                  />
                </>
              )}
            </div>
            {uploading ? (
              <p className="text-xs text-muted-foreground flex items-center gap-2">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Uploading to Google Drive… {progress}%
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium">Files</p>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              disabled={loading}
              onClick={() => void refresh()}
            >
              Refresh
            </Button>
          </div>
          {loading ? (
            <p className="text-sm text-muted-foreground flex items-center gap-2 py-4">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading…
            </p>
          ) : files.length === 0 ? (
            <p className="text-sm text-muted-foreground py-4">
              No proof of fulfilment files yet.
            </p>
          ) : (
            <ul className="space-y-2">
              {files.map((file) => {
                const isPreviewOpen = viewing?.file.id === file.id;
                return (
                  <li key={file.id} className="rounded-md border text-sm">
                    <div className="flex items-start justify-between gap-2 p-2">
                      <div className="min-w-0 space-y-1">
                        <ProofOfDeliveryFileName
                          file={file}
                          canRename={canUpload}
                          onRenamed={(updated) => {
                            setFiles((prev) =>
                              prev.map((f) => (f.id === updated.id ? updated : f))
                            );
                            setViewing((prev) =>
                              prev?.file.id === updated.id
                                ? { ...prev, file: updated }
                                : prev
                            );
                          }}
                        />
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="outline" className="text-[10px]">
                            {proofOfDeliveryKindLabel(file.kind)}
                          </Badge>
                          <Badge
                            variant="outline"
                            className={
                              file.status === "ready"
                                ? "text-[10px] border-emerald-200 text-emerald-800"
                                : file.status === "failed"
                                  ? "text-[10px] border-red-200 text-red-800"
                                  : "text-[10px]"
                            }
                          >
                            {file.status}
                          </Badge>
                          <span className="text-[11px] text-muted-foreground">
                            {formatBytes(file.sizeBytes)}
                            {file.createdAt
                              ? ` · ${format(new Date(file.createdAt), "MMM d, h:mm a")}`
                              : ""}
                          </span>
                        </div>
                        {file.uploadError ? (
                          <p className="text-xs text-destructive">{file.uploadError}</p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 gap-1">
                        {file.status === "ready" ? (
                          <Button
                            type="button"
                            size="icon"
                            variant={isPreviewOpen ? "secondary" : "ghost"}
                            className="h-8 w-8"
                            title={isPreviewOpen ? "Hide preview" : "View"}
                            onClick={() => void viewFile(file)}
                          >
                            {file.kind === "video" ? (
                              <Video className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </Button>
                        ) : null}
                        {canUpload ? (
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="h-8 w-8 text-destructive"
                            title="Remove from list"
                            onClick={() => void removeFile(file)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {isPreviewOpen && viewing ? (
                      <div className="space-y-2 border-t bg-muted/30 p-2">
                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs font-medium text-muted-foreground">Preview</p>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs"
                            onClick={() => setViewing(null)}
                          >
                            Close
                          </Button>
                        </div>
                        {viewing.file.kind === "image" ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={viewing.url}
                            alt={viewing.file.fileName}
                            className="w-full max-h-64 rounded-md object-contain bg-muted"
                          />
                        ) : viewing.file.kind === "video" ? (
                          <video
                            key={viewing.url}
                            src={viewing.url}
                            controls
                            className="w-full max-h-64 rounded-md bg-black"
                          />
                        ) : (
                          <iframe
                            title={viewing.file.fileName}
                            src={viewing.url}
                            className="h-64 w-full rounded-md border bg-white"
                          />
                        )}
                        <a
                          href={viewing.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs text-blue-600 underline"
                        >
                          Open in new tab
                        </a>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
