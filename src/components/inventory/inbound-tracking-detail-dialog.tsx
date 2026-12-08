"use client";

import { useEffect, useRef, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { InboundTrackingEntry } from "@/types";
import { format } from "date-fns";
import { toMillis } from "@/lib/inbound-tracking";
import { extractAllTrackingNumbers } from "@/lib/carrier-detect";
import { getCarrierTrackingUrl } from "@/lib/carrier-track-url";
import {
  addInboundTrackingToRequests,
  refreshInboundTrackingViaApi,
} from "@/lib/inbound-tracking-client";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";

function formatCheckedAt(entry: InboundTrackingEntry): string {
  const ms = toMillis(entry.lastCheckedAt);
  if (!ms) return "Not checked yet";
  return format(new Date(ms), "MMM d, yyyy h:mm a");
}

function formatEventDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return format(new Date(ms), "MMM d, yyyy h:mm a");
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  productName: string;
  trackings?: InboundTrackingEntry[] | null;
  /** Client user id — required for refresh / admin edit. */
  userId?: string;
  /** Inventory request doc id(s) to refresh / attach tracking. */
  requestId?: string;
  requestIds?: string[];
  /** Admin notifications / management: add or replace tracking inline. */
  allowAdminEdit?: boolean;
  onTrackingsUpdated?: (trackings: InboundTrackingEntry[]) => void;
};

export function InboundTrackingDetailDialog({
  open,
  onOpenChange,
  productName,
  trackings,
  userId,
  requestId,
  requestIds,
  allowAdminEdit = false,
  onTrackingsUpdated,
}: Props) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [list, setList] = useState<InboundTrackingEntry[]>(trackings ?? []);
  const [adminInput, setAdminInput] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const autoHistoryAttemptedRef = useRef(false);

  const targetRequestIds = Array.from(
    new Set(
      [...(requestIds || []), ...(requestId ? [requestId] : [])]
        .map((id) => String(id || "").trim())
        .filter(Boolean)
    )
  );

  useEffect(() => {
    if (open) {
      setList(trackings ?? []);
      setAdminInput("");
    } else {
      autoHistoryAttemptedRef.current = false;
    }
  }, [open, trackings]);

  const canRefresh = Boolean(user && userId && targetRequestIds.length > 0 && list.length > 0);
  const canAdminEdit = Boolean(
    allowAdminEdit && user && userId && targetRequestIds.length > 0
  );
  const parsedPreview = extractAllTrackingNumbers(adminInput);
  const needsHistoryLoad =
    canRefresh &&
    list.some(
      (t) => !Array.isArray(t.trackingHistory) || t.trackingHistory.length === 0
    );

  async function handleRefresh(options?: { silent?: boolean }) {
    if (!user || !userId || targetRequestIds.length === 0 || refreshing) return;
    setRefreshing(true);
    try {
      const next = await refreshInboundTrackingViaApi(user, {
        userId,
        requestIds: targetRequestIds,
      });
      // Prefer refreshed rows; if API returned empty (e.g. request missing), keep current.
      if (next.length > 0) {
        setList(next);
        onTrackingsUpdated?.(next);
      }
      if (!options?.silent) {
        toast({
          title: "Tracking updated",
          description: "Carrier status refreshed.",
        });
      }
    } catch (e) {
      if (!options?.silent) {
        toast({
          variant: "destructive",
          title: "Could not refresh tracking",
          description: e instanceof Error ? e.message : "Please try again.",
        });
      }
    } finally {
      setRefreshing(false);
    }
  }

  // Pull full carrier trail once when opening a dialog that only has latest status.
  useEffect(() => {
    if (!open || !needsHistoryLoad || refreshing || autoHistoryAttemptedRef.current) {
      return;
    }
    autoHistoryAttemptedRef.current = true;
    void handleRefresh({ silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one auto-load per open
  }, [open, needsHistoryLoad]);

  async function handleAdminSave(mode: "merge" | "replace") {
    if (!user || !userId || targetRequestIds.length === 0 || saving) return;
    const raw = adminInput.trim();
    if (!raw) {
      toast({
        variant: "destructive",
        title: "Enter tracking",
        description: "Paste one or more tracking numbers (comma or space separated).",
      });
      return;
    }
    const numbers = extractAllTrackingNumbers(raw);
    if (numbers.length === 0) {
      toast({
        variant: "destructive",
        title: "No tracking numbers found",
        description: "Paste one or more numbers separated by comma or space.",
      });
      return;
    }
    setSaving(true);
    try {
      await addInboundTrackingToRequests(
        user,
        userId,
        targetRequestIds.map((id) => ({
          requestId: id,
          trackingNumber: raw,
          mode,
        }))
      );
      const next = await refreshInboundTrackingViaApi(user, {
        userId,
        requestIds: targetRequestIds,
      }).catch(() => null);
      if (next) {
        setList(next);
        onTrackingsUpdated?.(next);
      } else {
        // Saved; parent list reload will pick up Firestore. Keep current dialog list.
        onTrackingsUpdated?.(list);
      }
      setAdminInput("");
      toast({
        title: mode === "merge" ? "Tracking added" : "Tracking updated",
        description:
          numbers.length === 1
            ? `${numbers[0]} saved.`
            : `${numbers.length} tracking numbers saved.`,
      });
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Could not save tracking",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-start justify-between gap-3 pr-6">
            <div className="space-y-1.5 min-w-0">
              <DialogTitle>Inbound tracking</DialogTitle>
              <DialogDescription>
                {productName} — carrier status from Shippo. Delivered here does not mean
                received at the warehouse.
              </DialogDescription>
            </div>
            {canRefresh ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0"
                disabled={refreshing}
                onClick={() => void handleRefresh()}
              >
                {refreshing ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                <span className="ml-1.5">{refreshing ? "Checking…" : "Refresh"}</span>
              </Button>
            ) : null}
          </div>
        </DialogHeader>

        {canAdminEdit ? (
          <div className="space-y-2 rounded-md border border-violet-200 bg-violet-50/50 p-3 dark:border-violet-900 dark:bg-violet-950/20">
            <Label htmlFor="inbound-admin-multi-tracking" className="text-sm font-medium">
              Add or update tracking
            </Label>
            <p className="text-xs text-muted-foreground">
              Paste one or many numbers. Separate with a comma or space.{" "}
              <strong>Add</strong> keeps existing numbers; <strong>Replace</strong>{" "}
              overwrites the list.
            </p>
            <Input
              id="inbound-admin-multi-tracking"
              className="font-mono text-sm"
              value={adminInput}
              disabled={saving}
              placeholder="1Z…, 1Z… or 1Z… 1Z…"
              onChange={(e) => setAdminInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleAdminSave("merge");
                }
              }}
            />
            {parsedPreview.length > 0 ? (
              <p className="text-[11px] text-muted-foreground">
                Detected {parsedPreview.length}: {parsedPreview.join(" · ")}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={saving || !adminInput.trim()}
                onClick={() => void handleAdminSave("merge")}
              >
                {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                Add tracking
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={saving || !adminInput.trim()}
                onClick={() => void handleAdminSave("replace")}
              >
                Replace tracking
              </Button>
            </div>
          </div>
        ) : null}

        {list.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4">No tracking numbers on file.</p>
        ) : (
          <ul className="space-y-5">
            {list.map((t) => {
              const trail = t.trackingHistory?.length
                ? t.trackingHistory
                : [
                    {
                      status: t.lastStatus,
                      statusLabel: t.lastStatusLabel || t.lastStatus || "Pending check",
                      statusDetails: t.lastStatusDetails,
                      statusDate: null,
                      location: null,
                    },
                  ];
              return (
                <li key={t.id} className="rounded-md border p-3 text-sm space-y-3">
                  <div className="space-y-1">
                    <p className="font-mono font-medium">{t.trackingNumber}</p>
                    <p className="text-muted-foreground">
                      Carrier: {t.carrier || "—"} · Status:{" "}
                      <span className="text-foreground">
                        {t.lastStatusLabel || t.lastStatus || "Pending check"}
                      </span>
                    </p>
                    {t.lastError ? (
                      <p className="text-xs text-destructive">{t.lastError}</p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 gap-1.5"
                        onClick={() => {
                          const url = getCarrierTrackingUrl(
                            t.trackingNumber,
                            t.carrier
                          );
                          if (url) window.open(url, "_blank", "noopener,noreferrer");
                        }}
                      >
                        Track on carrier site
                        <ExternalLink className="h-3.5 w-3.5" />
                      </Button>
                      <p className="text-xs text-muted-foreground">
                        Last checked: {formatCheckedAt(t)}
                      </p>
                    </div>
                  </div>
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
                      Full trail
                    </p>
                    <ol className="relative space-y-3 border-l border-border pl-4">
                      {trail.map((event, idx) => (
                        <li key={`${t.id}-evt-${idx}`} className="relative">
                          <span className="absolute -left-[1.15rem] top-1.5 h-2 w-2 rounded-full bg-blue-500" />
                          <p className="font-medium text-sm">
                            {event.statusLabel || event.status || "Update"}
                          </p>
                          {event.statusDetails ? (
                            <p className="text-xs text-muted-foreground">{event.statusDetails}</p>
                          ) : null}
                          <p className="text-[11px] text-muted-foreground">
                            {[formatEventDate(event.statusDate), event.location]
                              .filter(Boolean)
                              .join(" · ") || "—"}
                          </p>
                        </li>
                      ))}
                    </ol>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
