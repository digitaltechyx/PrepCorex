"use client";

import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ReceivedByTrackingDraftRow } from "@/lib/inbound-received-by-tracking";
import { sumReceivedByTracking, draftToReceivedByTracking } from "@/lib/inbound-received-by-tracking";

type Props = {
  rows: ReceivedByTrackingDraftRow[];
  onChange: (rows: ReceivedByTrackingDraftRow[]) => void;
  /** When set, show sum vs this receive good qty. */
  receiveGoodQty?: number | null;
  /** Read-only for clients. */
  readOnly?: boolean;
  /** Compact helper text. */
  hint?: string | null;
  allowAddTracking?: boolean;
};

export function InboundReceivedByTrackingEditor({
  rows,
  onChange,
  receiveGoodQty = null,
  readOnly = false,
  hint = null,
  allowAddTracking = true,
}: Props) {
  const selectedSum = sumReceivedByTracking(draftToReceivedByTracking(rows));
  const target =
    receiveGoodQty != null && Number.isFinite(receiveGoodQty)
      ? Math.max(0, Math.floor(receiveGoodQty))
      : null;

  function updateRow(index: number, patch: Partial<ReceivedByTrackingDraftRow>) {
    onChange(rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  }

  function addBlankTracking() {
    onChange([...rows, { trackingNumber: "", selected: true, quantity: "" }]);
  }

  if (rows.length === 0 && readOnly) {
    return (
      <p className="text-sm text-muted-foreground">No units attributed to trackings yet.</p>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div>
          <Label className="text-sm">Units per tracking</Label>
          <p className="text-[11px] text-muted-foreground mt-0.5">
            {hint ||
              (readOnly
                ? "How many units were received on each tracking."
                : "Select tracking(s) and enter how many units arrived on each.")}
          </p>
        </div>
        {target != null ? (
          <p
            className={`text-xs shrink-0 ${
              selectedSum === target ? "text-emerald-700" : "text-amber-700"
            }`}
          >
            {selectedSum} / {target} units
          </p>
        ) : selectedSum > 0 ? (
          <p className="text-xs text-muted-foreground shrink-0">{selectedSum} units</p>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No trackings on this inbound yet. Add a tracking number below, or add trackings on the
          request first.
        </p>
      ) : (
        <ul className="space-y-2">
          {rows.map((row, index) => (
            <li
              key={`${row.trackingNumber || "new"}-${index}`}
              className="flex flex-wrap items-center gap-2 rounded-md border bg-background/80 p-2"
            >
              {!readOnly ? (
                <Checkbox
                  checked={row.selected}
                  onCheckedChange={(v) => updateRow(index, { selected: v === true })}
                  aria-label="Include tracking"
                />
              ) : null}
              {readOnly || row.trackingNumber ? (
                <span className="font-mono text-sm flex-1 min-w-[10rem] truncate">
                  {row.trackingNumber || "—"}
                </span>
              ) : (
                <Input
                  className="font-mono text-sm flex-1 min-w-[10rem] h-8"
                  placeholder="Tracking number"
                  value={row.trackingNumber}
                  onChange={(e) => updateRow(index, { trackingNumber: e.target.value })}
                />
              )}
              <div className="flex items-center gap-1.5">
                <Label className="text-xs text-muted-foreground sr-only">Units</Label>
                <Input
                  type="number"
                  min={0}
                  className="h-8 w-24"
                  disabled={readOnly || !row.selected}
                  value={row.quantity}
                  onChange={(e) => updateRow(index, { quantity: e.target.value })}
                  placeholder="Units"
                />
              </div>
            </li>
          ))}
        </ul>
      )}

      {!readOnly && allowAddTracking ? (
        <Button type="button" size="sm" variant="outline" className="h-8" onClick={addBlankTracking}>
          <Plus className="h-3.5 w-3.5 mr-1" />
          Add tracking
        </Button>
      ) : null}
    </div>
  );
}
