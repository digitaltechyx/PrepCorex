"use client";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { OutboundShipmentTrackingEntry } from "@/types";
import { format } from "date-fns";
import { toOutboundTrackingMillis } from "@/lib/outbound-shipment-tracking";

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
};

export function OutboundShipmentTrackingDetailDialog({
  open,
  onOpenChange,
  productName,
  trackings,
}: Props) {
  const list = trackings ?? [];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Outbound tracking</DialogTitle>
          <DialogDescription>
            {productName} — carrier status from Shippo. Refreshes when you reload Shipped
            Orders (not live).
          </DialogDescription>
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
