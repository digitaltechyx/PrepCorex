"use client";

import { useEffect, useState } from "react";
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
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import type { OutboundShipmentTrackingEntry } from "@/types";
import { format } from "date-fns";
import {
  resolveOutboundShipmentTrackings,
  toOutboundTrackingMillis,
} from "@/lib/outbound-shipment-tracking";
import { adminUpdateOutboundTrackingAfterDispatch } from "@/lib/admin-warehouse-override";
import { extractAllTrackingNumbers } from "@/lib/carrier-detect";
import { getCarrierTrackingUrl } from "@/lib/carrier-track-url";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";

function formatCheckedAt(entry: OutboundShipmentTrackingEntry): string {
  const ms = toOutboundTrackingMillis(entry.lastCheckedAt);
  if (!ms) return "Not checked yet";
  return format(new Date(ms), "MMM d, yyyy h:mm a");
}

function formatEventDate(value?: string | null): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return format(d, "MMM d, yyyy h:mm a");
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  productName: string;
  trackings?: OutboundShipmentTrackingEntry[] | null;
  clientUserId?: string | null;
  shippedId?: string | null;
  shipmentRequestId?: string | null;
  /** Admin shipped/order view — show add / replace tracking controls. */
  allowAdminEdit?: boolean;
  onTrackingsUpdated?: (trackings: OutboundShipmentTrackingEntry[]) => void;
};

export function OutboundShipmentTrackingDetailDialog({
  open,
  onOpenChange,
  productName,
  trackings,
  clientUserId,
  shippedId,
  shipmentRequestId,
  allowAdminEdit = false,
  onTrackingsUpdated,
}: Props) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [list, setList] = useState<OutboundShipmentTrackingEntry[]>(trackings ?? []);
  const [refreshing, setRefreshing] = useState(false);
  const [adminInput, setAdminInput] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setList(trackings ?? []);
      setAdminInput("");
    }
  }, [open, trackings]);

  const canRefresh = Boolean(
    user && clientUserId && (shippedId || shipmentRequestId) && list.length > 0
  );
  // Warehouse outbound uses shipmentRequestId; DTC quick-fulfill often only has shippedId.
  const canAdminEdit = Boolean(
    allowAdminEdit && user && clientUserId && (shipmentRequestId || shippedId)
  );
  const parsedPreview = extractAllTrackingNumbers(adminInput);

  async function handleRefresh() {
    if (!user || !clientUserId || (!shippedId && !shipmentRequestId) || refreshing) {
      return;
    }
    setRefreshing(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/outbound-shipment-tracking/refresh-one", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          userId: clientUserId,
          shippedId: shippedId || undefined,
          shipmentRequestId: shipmentRequestId || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          typeof data.error === "string" ? data.error : "Refresh failed"
        );
      }
      const next = Array.isArray(data.trackings)
        ? (data.trackings as OutboundShipmentTrackingEntry[])
        : [];
      setList(next);
      onTrackingsUpdated?.(next);
      toast({
        title: "Tracking updated",
        description:
          typeof data.message === "string"
            ? data.message
            : "Carrier status refreshed.",
      });
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Could not refresh tracking",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setRefreshing(false);
    }
  }

  async function handleAdminSave(mode: "merge" | "replace") {
    if (!user || !clientUserId || saving) return;
    if (!shipmentRequestId && !shippedId) return;
    const raw = adminInput.trim();
    if (!raw) {
      toast({
        variant: "destructive",
        title: "Enter tracking",
        description: "Paste one or more tracking numbers (comma or space separated).",
      });
      return;
    }
    setSaving(true);
    try {
      const result = await adminUpdateOutboundTrackingAfterDispatch({
        clientUserId,
        shipmentRequestId: shipmentRequestId || null,
        shippedId: shippedId || null,
        trackingNumber: raw,
        operatorId: user.uid,
        mode,
      });
      const next = resolveOutboundShipmentTrackings({
        warehouseCourierTracking: result.trackingJoined,
      });
      setList(next);
      onTrackingsUpdated?.(next);
      setAdminInput("");
      toast({
        title: mode === "merge" ? "Tracking added" : "Tracking updated",
        description:
          result.shippedDocsUpdated > 0
            ? `Saved ${result.trackingJoined}. Linked shipped row(s) updated.`
            : `Saved ${result.trackingJoined}.`,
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
              <DialogTitle>Outbound tracking</DialogTitle>
              <DialogDescription>
                {productName} — carrier status from Shippo. Use Refresh to pull the
                latest trail without reloading the page.
              </DialogDescription>
            </div>
            {canRefresh ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={refreshing || saving}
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
            <Label htmlFor="admin-multi-tracking" className="text-sm font-medium">
              Add or update tracking
            </Label>
            <p className="text-xs text-muted-foreground">
              Paste one or many numbers. Separate with a comma or space.{" "}
              <strong>Add</strong> keeps existing numbers; <strong>Replace</strong>{" "}
              overwrites the list.
            </p>
            <Input
              id="admin-multi-tracking"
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
