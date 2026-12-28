"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  Camera,
  Circle,
  Eye,
  FileText,
  Loader2,
  Square,
  Trash2,
  Upload,
  Video,
} from "lucide-react";
import { format } from "date-fns";
import { useAuth } from "@/hooks/use-auth";
import { useOrgScopedWarehouses } from "@/hooks/use-org-scoped-warehouses";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { WarehouseMobileCameraRecorder } from "@/components/warehouse-ops/warehouse-mobile-camera-recorder";
import { InboundReceiveVideoDialog } from "@/components/inventory/inbound-receive-video-dialog";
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
import type { WarehouseDoc } from "@/types";
import {
  buildReceivedByTrackingDraft,
  draftToReceivedByTracking,
  sumReceivedByTracking,
  type ReceivedByTrackingDraftRow,
} from "@/lib/inbound-received-by-tracking";
import {
  loadReceivedByTrackingForEvidence,
  replaceReceivedByTrackingOnRequest,
} from "@/lib/inbound-received-by-tracking-persist";
import { InboundReceivedByTrackingEditor } from "@/components/inbound/inbound-received-by-tracking-editor";

type Props = {
  clientUserId: string;
  clientDisplayName: string;
  inventoryRequestId?: string | null;
  inventoryItemId?: string | null;
  /** Multi-SKU inbound — upload/list once for the whole batch. */
  inboundBatchId?: string | null;
  productLabel?: string;
  /** Admin capture/upload; clients get view-only files + receive video. */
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

export function InboundEvidenceDialog({
  clientUserId,
  clientDisplayName,
  inventoryRequestId,
  inventoryItemId,
  inboundBatchId,
  productLabel,
  canUpload = true,
  compact = false,
  triggerLabel,
}: Props) {
  const { user } = useAuth();
  const { toast } = useToast();
  const fileInputId = useId();
  const { data: warehouses } = useOrgScopedWarehouses<WarehouseDoc>();
  const activeWarehouses = useMemo(
    () => (canUpload ? warehouses.filter((w) => w.active !== false) : []),
    [canUpload, warehouses]
  );

  const [open, setOpen] = useState(false);
  const [warehouseId, setWarehouseId] = useState("");
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [files, setFiles] = useState<ProofOfDeliveryFile[]>([]);
  const [viewing, setViewing] = useState<{ file: ProofOfDeliveryFile; url: string } | null>(
    null
  );

  const previewRef = useRef<HTMLVideoElement | null>(null);
  const photoVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const [recording, setRecording] = useState(false);
  const [photoArmed, setPhotoArmed] = useState(false);

  const [trackingRows, setTrackingRows] = useState<ReceivedByTrackingDraftRow[]>([]);
  const [trackingRequestId, setTrackingRequestId] = useState<string | null>(null);
  const [trackingReceivedTotal, setTrackingReceivedTotal] = useState<number | null>(null);
  const [trackingLoading, setTrackingLoading] = useState(false);
  const [trackingSaving, setTrackingSaving] = useState(false);

  const selectedWarehouse = activeWarehouses.find((w) => w.id === warehouseId) || null;
  const requestId = String(inventoryRequestId || "").trim() || null;
  const itemId = String(inventoryItemId || "").trim() || null;
  const batchId = String(inboundBatchId || "").trim() || null;
  const canCapture = Boolean(requestId || itemId || batchId);

  useEffect(() => {
    if (warehouseId || activeWarehouses.length === 0) return;
    const nj02 = activeWarehouses.find((w) => {
      const code = String(w.code || "").trim().toLowerCase();
      const name = String(w.name || "").trim().toLowerCase();
      return code === "nj02" || name === "nj02" || code.includes("nj02") || name.includes("nj02");
    });
    setWarehouseId((nj02 || activeWarehouses[0]).id);
  }, [activeWarehouses, warehouseId]);

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (previewRef.current) previewRef.current.srcObject = null;
    if (photoVideoRef.current) photoVideoRef.current.srcObject = null;
  }, []);

  const refreshTracking = useCallback(async () => {
    if (!clientUserId || (!requestId && !itemId)) {
      setTrackingRows([]);
      setTrackingRequestId(null);
      setTrackingReceivedTotal(null);
      return;
    }
    setTrackingLoading(true);
    try {
      const data = await loadReceivedByTrackingForEvidence({
        clientUserId,
        requestId,
        inventoryItemId: itemId,
      });
      setTrackingRequestId(data.requestId);
      setTrackingReceivedTotal(data.warehouseGoodReceivedQty);
      const draft = buildReceivedByTrackingDraft({
        knownTrackings: data.knownTrackings,
        existing: data.receivedByTracking,
        forThisReceiveOnly: false,
      });
      // Clients only see trackings that already have units attributed.
      setTrackingRows(canUpload ? draft : draft.filter((r) => r.selected && Number(r.quantity) > 0));
    } catch (error) {
      console.warn("[inbound evidence] tracking load failed", error);
      setTrackingRows([]);
    } finally {
      setTrackingLoading(false);
    }
  }, [clientUserId, requestId, itemId, canUpload]);

  const refresh = useCallback(async () => {
    if (!user || !clientUserId || (!requestId && !itemId && !batchId)) return;
    setLoading(true);
    try {
      const list = await listProofOfDeliveryFilesClient(user, {
        clientUserId,
        inventoryRequestId: requestId,
        inventoryItemId: itemId,
        inboundBatchId: batchId,
      });
      setFiles(list.filter((f) => f.purpose !== "dispatch"));
      await refreshTracking();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Could not load inbound evidence",
        description: error instanceof Error ? error.message : "Try again",
      });
    } finally {
      setLoading(false);
    }
  }, [user, clientUserId, requestId, itemId, batchId, toast, refreshTracking]);

  const saveTrackingBreakdown = async () => {
    if (!canUpload || !trackingRequestId) {
      toast({
        variant: "destructive",
        title: "Cannot save",
        description: "Open evidence from an inbound request to save tracking units.",
      });
      return;
    }
    const entries = draftToReceivedByTracking(trackingRows, {
      updatedBy: user?.uid ?? null,
    });
    setTrackingSaving(true);
    try {
      await replaceReceivedByTrackingOnRequest({
        clientUserId,
        requestId: trackingRequestId,
        entries,
        inventoryItemId: itemId,
      });
      toast({
        title: "Tracking units saved",
        description: `${sumReceivedByTracking(entries)} unit(s) across ${entries.length} tracking(s).`,
      });
      await refreshTracking();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Could not save tracking units",
        description: error instanceof Error ? error.message : "Try again",
      });
    } finally {
      setTrackingSaving(false);
    }
  };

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

  useEffect(() => () => stopStream(), [stopStream]);

  const uploadOne = async (file: File) => {
    if (!user || !canUpload || !canCapture) return;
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
        inventoryRequestId: requestId,
        inventoryItemId: itemId,
        inboundBatchId: batchId,
        purpose: "inbound",
        file,
        onProgress: setProgress,
      });
      toast({ title: "Uploaded", description: file.name });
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
    if (!canCapture || uploading || recording) return;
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
    await uploadOne(
      new File([blob], `inbound-photo-${Date.now()}.jpg`, { type: "image/jpeg" })
    );
  };

  const startRecording = async () => {
    if (!canCapture || uploading || recording || photoArmed) return;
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
        stopStream();
        setRecording(false);
        void uploadOne(
          new File([blob], `inbound-video-${Date.now()}.${extension}`, { type })
        );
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
    if (!user) return;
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
    (readyCount > 0
      ? `Evidence (${readyCount})`
      : canUpload
        ? "Inbound Evidence"
        : "Inbound evidence");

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
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Inbound Evidence</DialogTitle>
          <DialogDescription>
            {productLabel || "Inventory item"}
            {!canUpload ? " — files shared by the warehouse." : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 rounded-md border p-3">
          {trackingLoading ? (
            <p className="text-xs text-muted-foreground flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading tracking units…
            </p>
          ) : (
            <>
              <InboundReceivedByTrackingEditor
                rows={trackingRows}
                onChange={setTrackingRows}
                receiveGoodQty={canUpload ? trackingReceivedTotal : null}
                readOnly={!canUpload}
                hint={
                  canUpload
                    ? "Attribute received units to each tracking. You can fill this in at receive time or add/edit it here later. Clients see the same breakdown."
                    : "Units the warehouse attributed to each tracking number."
                }
              />
              {canUpload && trackingRequestId ? (
                <Button
                  type="button"
                  size="sm"
                  disabled={trackingSaving}
                  onClick={() => void saveTrackingBreakdown()}
                >
                  {trackingSaving ? (
                    <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  ) : null}
                  Save tracking units
                </Button>
              ) : canUpload && !trackingRequestId ? (
                <p className="text-[11px] text-muted-foreground">
                  Link an inbound request to save tracking units here.
                </p>
              ) : null}
              {!canUpload &&
              trackingReceivedTotal != null &&
              sumReceivedByTracking(draftToReceivedByTracking(trackingRows)) > 0 ? (
                <p className="text-[11px] text-muted-foreground">
                  Total attributed:{" "}
                  {sumReceivedByTracking(draftToReceivedByTracking(trackingRows))} of{" "}
                  {trackingReceivedTotal} good units received.
                </p>
              ) : null}
            </>
          )}
        </div>

        {canUpload ? (
          <div className="space-y-2 rounded-md border p-3">
            <Label className="text-xs uppercase tracking-wide text-muted-foreground">
              Warehouse (for live session)
            </Label>
            <Select value={warehouseId || undefined} onValueChange={setWarehouseId}>
              <SelectTrigger>
                <SelectValue placeholder="Select warehouse" />
              </SelectTrigger>
              <SelectContent>
                {activeWarehouses.map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.code || w.name || w.id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedWarehouse ? (
              <div className="pt-2 space-y-2">
                <WarehouseMobileCameraRecorder
                  jobType="receive"
                  clientUserId={clientUserId}
                  clientDisplayName={clientDisplayName}
                  inventoryRequestIds={requestId ? [requestId] : []}
                  requestSummaries={[
                    {
                      id: requestId || itemId || `admin-evidence-${clientUserId}`,
                      productName: productLabel || "Inbound evidence",
                      sku: null,
                      quantity: 0,
                    },
                  ]}
                  warehouseId={selectedWarehouse.id}
                  warehouseLabel={selectedWarehouse.code || selectedWarehouse.name || selectedWarehouse.id}
                  adminCompact
                />
                <InboundReceiveVideoDialog
                  requestId={requestId || undefined}
                  productName={productLabel || undefined}
                  clientUserId={clientUserId}
                  triggerLabel="Watch live / uploaded receive video"
                />
              </div>
            ) : (
              <p className="text-xs text-muted-foreground pt-1">
                Select a warehouse to start a live receive session.
              </p>
            )}
          </div>
        ) : canCapture ? (
          <div className="rounded-md border p-3">
            <InboundReceiveVideoDialog
              requestId={requestId || undefined}
              productName={productLabel || undefined}
              clientUserId={clientUserId}
              triggerLabel="Watch receive video"
            />
          </div>
        ) : null}

        {canUpload && canCapture ? (
          <div className="space-y-3 rounded-md border p-3">
            <p className="text-xs text-muted-foreground">
              Photo, short video, or file upload (auto-compressed).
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
                    onClick={() => document.getElementById(fileInputId)?.click()}
                  >
                    <Upload className="mr-1.5 h-3.5 w-3.5" />
                    Upload files
                  </Button>
                  <input
                    id={fileInputId}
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
                Uploading… {progress}%
              </p>
            ) : null}
          </div>
        ) : canUpload && !canCapture ? (
          <p className="text-sm text-muted-foreground">
            This row has no inbound request, batch, or inventory item id to attach evidence to.
          </p>
        ) : null}

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium">
              {canUpload ? "Uploaded files" : "Shared files"}
            </p>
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
              {canUpload
                ? "No inbound evidence files yet."
                : "No inbound evidence shared yet."}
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
                          {canUpload ? (
                            <Badge variant="outline" className="text-[10px]">
                              {file.status}
                            </Badge>
                          ) : null}
                          <span className="text-[11px] text-muted-foreground">
                            {formatBytes(file.sizeBytes)}
                            {file.createdAt
                              ? ` · ${format(new Date(file.createdAt), "MMM d, h:mm a")}`
                              : ""}
                          </span>
                        </div>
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
