"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Video } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type { TrainingVideo } from "@/lib/training-videos";
import { listMyTrainingVideos, loadTrainingVideoObjectUrl } from "@/lib/training-videos-client";

export default function TrainingVideosPage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const [videos, setVideos] = useState<TrainingVideo[]>([]);
  const [loading, setLoading] = useState(true);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [playUrl, setPlayUrl] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      setVideos(await listMyTrainingVideos(user));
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

  return (
    <div className="space-y-6 p-4 md:p-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900">Training Videos</h1>
        <p className="mt-1 text-sm text-slate-500">Videos assigned to your account.</p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Your videos</CardTitle>
          <CardDescription>Open a video to watch it.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading videos…
            </div>
          ) : null}
          {!loading && videos.length === 0 ? (
            <p className="text-sm text-slate-500">No training videos are assigned to you.</p>
          ) : null}
          {videos.map((video) => (
            <div key={video.id} className="rounded-xl border border-slate-200 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="font-medium text-slate-900">{video.title}</p>
                <Button type="button" variant="outline" size="sm" onClick={() => void onPlay(video.id)}>
                  <Video className="mr-2 h-4 w-4" />
                  Watch
                </Button>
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
