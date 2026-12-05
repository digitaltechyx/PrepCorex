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
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import type { OutboundShipmentTrackingEntry } from "@/types";
import { format } from "date-fns";
import { toOutboundTrackingMillis } from "@/lib/outbound-shipment-tracking";
import { Loader2, RefreshCw } from "lucide-react";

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
  onTrackingsUpdated,
}: Props) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [list, setList] = useState<OutboundShipmentTrackingEntry[]>(trackings ?? []);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (open) setList(trackings ?? []);
  }, [open, trackings]);

  const canRefresh = Boolean(
    user && clientUserId && (shippedId || shipmentRequestId) && list.length > 0
  );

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
                    {/^TBA/i.test(t.trackingNumber) ||
                    String(t.carrier || "").toLowerCase().includes("amazon") ? (
                      <a
                        href={`https://www.amazon.com/progress-tracker/package/ref=ppx_yo_dt_b_track_package?_encoding=UTF8&trackingNumber=${encodeURIComponent(t.trackingNumber)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-blue-600 underline"
                      >
                        Open on Amazon tracker
                      </a>
                    ) : null}
                    <p className="text-xs text-muted-foreground">
                      Last checked: {formatCheckedAt(t)}
                    </p>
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
