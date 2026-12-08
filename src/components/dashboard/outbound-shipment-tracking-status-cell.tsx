"use client";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { OutboundShipmentTrackingEntry } from "@/types";
import { summarizeOutboundShipmentTrackings } from "@/lib/outbound-shipment-tracking";
import { cn } from "@/lib/utils";
import { Eye } from "lucide-react";

const VARIANT_CLASS = {
  none: "bg-slate-100 text-slate-600 border-slate-200",
  pending: "bg-amber-50 text-amber-800 border-amber-200",
  transit: "bg-blue-50 text-blue-800 border-blue-200",
  delivered: "bg-emerald-50 text-emerald-800 border-emerald-200",
  error: "bg-red-50 text-red-800 border-red-200",
  unknown: "bg-slate-100 text-slate-600 border-slate-200",
};

type Props = {
  trackings?: OutboundShipmentTrackingEntry[] | null;
  onViewTracking?: () => void;
  /** Admin: open dialog to add tracking even when none on file. */
  allowAddTracking?: boolean;
};

export function OutboundShipmentTrackingStatusCell({
  trackings,
  onViewTracking,
  allowAddTracking = false,
}: Props) {
  const summary = summarizeOutboundShipmentTrackings(trackings);
  const hasTracking = (trackings?.length ?? 0) > 0;
  const showOpen = Boolean(onViewTracking && (hasTracking || allowAddTracking));

  return (
    <div className="flex flex-col items-center gap-1">
      {showOpen && !hasTracking ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn(
            "h-7 rounded-full border px-2.5 text-[10px] font-medium",
            VARIANT_CLASS.none
          )}
          title="Add tracking number"
          onClick={onViewTracking}
        >
          No tracking · Add
        </Button>
      ) : (
        <Badge
          variant="outline"
          className={cn(
            "text-[10px] font-medium whitespace-nowrap",
            VARIANT_CLASS[summary.variant],
            showOpen && hasTracking ? "cursor-pointer" : null
          )}
          onClick={showOpen && hasTracking ? onViewTracking : undefined}
          role={showOpen && hasTracking ? "button" : undefined}
          title={showOpen && hasTracking ? "View / update tracking" : undefined}
        >
          {summary.label}
        </Badge>
      )}
      {showOpen && hasTracking ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          title="View / update tracking"
          onClick={onViewTracking}
        >
          <Eye className="h-3.5 w-3.5" />
        </Button>
      ) : null}
    </div>
  );
}
