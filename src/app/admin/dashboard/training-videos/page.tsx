"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Trash2, Upload, Video } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useManagedUsers } from "@/hooks/use-managed-users";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatUserDisplayName } from "@/lib/format-user-display";
import type { TrainingVideo } from "@/lib/training-videos";
import {
  assignTrainingVideo,
  deleteTrainingVideo,
  listAdminTrainingVideos,
  loadTrainingVideoObjectUrl,
  uploadTrainingVideo,
} from "@/lib/training-videos-client";

function formatBytes(bytes: number): string {
  if (!bytes) return "0 MB";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function AdminTrainingVideosPage() {
  const { user } = useAuth();
  const { managedUsers } = useManagedUsers();
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [videos, setVideos] = useState<TrainingVideo[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState("");
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [playUrl, setPlayUrl] = useState<string | null>(null);

  const clients = useMemo(
    () =>
      managedUsers
        .filter((row) => String(row.role || "").toLowerCase() === "user" || (row.roles || []).includes("user"))
        .sort((a, b) => formatUserDisplayName(a, { showEmail: false }).localeCompare(formatUserDisplayName(b, { showEmail: false }))),
    [managedUsers]
  );

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      setVideos(await listAdminTrainingVideos(user));
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Could not load training videos",
        description: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setLoading(false);
    }
  }, [toast, user]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    return () => {
      if (playUrl) URL.revokeObjectURL(playUrl);
    };
  }, [playUrl]);

  const onUpload = async () => {
    if (!user || !file || !title.trim()) return;
    setUploading(true);
    setProgress("Compressing video");
    try {
      await uploadTrainingVideo(user, {
        title: title.trim(),
        file,
        onProgress: (percent, label) => setProgress(`${label} · ${percent}%`),
      });
      setTitle("");
      setFile(null);
      toast({ title: "Training video uploaded", description: "Assign it to a user when you are ready." });
      await load();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Upload failed",
        description: error instanceof Error ? error.message : "Try again.",
      });
    } finally {
      setUploading(false);
      setProgress("");
    }
  };

  const onAssign = async (videoId: string, assignedUserId: string) => {
    if (!user) return;
    try {
      const next = await assignTrainingVideo(user, videoId, assignedUserId === "none" ? null : assignedUserId);
      setVideos((prev) => prev.map((video) => (video.id === next.id ? next : video)));
      toast({ title: assignedUserId === "none" ? "Assignment removed" : "Video assigned" });
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Could not assign video",
        description: error instanceof Error ? error.message : "Try again.",
      });
    }
  };

  const onPlay = async (videoId: string) => {
    if (!user) return;
    try {
      if (playUrl) URL.revokeObjectURL(playUrl);
      const url = await loadTrainingVideoObjectUrl(user, videoId);
      setPlayingId(videoId);
      setPlayUrl(url);
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Could not play video",
        description: error instanceof Error ? error.message : "Try again.",
      });
    }
  };

  const onDelete = async (videoId: string) => {
    if (!user || !window.confirm("Delete this training video?")) return;
    try {
      await deleteTrainingVideo(user, videoId);
      if (playingId === videoId) {
        setPlayingId(null);
        if (playUrl) URL.revokeObjectURL(playUrl);
        setPlayUrl(null);
      }
      setVideos((prev) => prev.filter((video) => video.id !== videoId));
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Could not delete video",
        description: error instanceof Error ? error.message : "Try again.",
      });
    }
  };

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Training Videos</h1>
        <p className="mt-1 text-sm text-slate-500">
          Upload a video with a title. PrepCorex compresses it, stores it on admin Google Drive, and you can assign it to one user.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Upload video</CardTitle>
          <CardDescription>The file is compressed before it is saved to Google Drive.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="training-title">Title</Label>
            <Input
              id="training-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="How to create an inbound request"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="training-file">Video</Label>
            <Input
              id="training-file"
              type="file"
              accept="video/*"
              onChange={(event) => setFile(event.target.files?.[0] || null)}
            />
          </div>
          <Button type="button" onClick={() => void onUpload()} disabled={uploading || !file || !title.trim()}>
            {uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
            {uploading ? progress || "Uploading…" : "Upload"}
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Library</CardTitle>
          <CardDescription>Assign one video to one user. That user then sees Training Videos under Show more.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading videos…
            </div>
          ) : null}
          {!loading && videos.length === 0 ? (
            <p className="text-sm text-slate-500">No training videos yet.</p>
          ) : null}
          {videos.map((video) => (
            <div key={video.id} className="rounded-xl border border-slate-200 p-4">
              <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                <div>
                  <p className="font-medium text-slate-900">{video.title}</p>
                  <p className="text-xs text-slate-500">
                    {video.status === "ready" ? "Ready" : "Uploading"} · {formatBytes(video.compressedBytes)}
                    {video.originalBytes > video.compressedBytes
                      ? ` from ${formatBytes(video.originalBytes)}`
                      : ""}
                    {video.assignedUserName ? ` · ${video.assignedUserName}` : " · Unassigned"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Select
                    value={video.assignedUserId || "none"}
                    onValueChange={(value) => void onAssign(video.id, value)}
                    disabled={video.status !== "ready"}
                  >
                    <SelectTrigger className="w-[220px]">
                      <SelectValue placeholder="Assign user" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">Unassigned</SelectItem>
                      {clients.map((client) => (
                        <SelectItem key={client.uid} value={client.uid}>
                          {formatUserDisplayName(client, { showEmail: false })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button type="button" variant="outline" size="sm" disabled={video.status !== "ready"} onClick={() => void onPlay(video.id)}>
                    <Video className="mr-2 h-4 w-4" />
                    Play
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => void onDelete(video.id)}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
              {playingId === video.id && playUrl ? (
                <video className="mt-3 w-full rounded-lg bg-black" src={playUrl} controls playsInline />
              ) : null}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
