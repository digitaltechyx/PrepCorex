"use client";

import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/hooks/use-auth";
import { detectCarrier, extractAllTrackingNumbers } from "@/lib/carrier-detect";
import { shippoCarrierSelectValue } from "@/lib/inbound-tracking";
import { addInboundTrackingToRequests } from "@/lib/inbound-tracking-client";
import { Loader2 } from "lucide-react";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: string;
  /** Single inventory request (legacy / common). */
  requestId?: string;
  /** Multiple inventory request IDs (e.g. multi-line inbound batch). */
  requestIds?: string[];
  productName: string;
  onAdded?: () => void;
};

export function AddInboundTrackingDialog({
  open,
  onOpenChange,
  userId,
  requestId,
  requestIds,
  productName,
  onAdded,
}: Props) {
  const { toast } = useToast();
  const { user } = useAuth();
  const [trackingNumber, setTrackingNumber] = useState("");
  const [carrier, setCarrier] = useState("usps");
  const [carrierAuto, setCarrierAuto] = useState(false);
  const [saving, setSaving] = useState(false);

  const targetRequestIds = Array.from(
    new Set(
      [...(requestIds || []), ...(requestId ? [requestId] : [])]
        .map((id) => String(id || "").trim())
        .filter(Boolean)
    )
  );

  const parsedPreview = extractAllTrackingNumbers(trackingNumber);

  function handleTrackingChange(value: string) {
    setTrackingNumber(value);
    const numbers = extractAllTrackingNumbers(value);
    const detectFrom = numbers[0] || value;
    const detected = detectCarrier(detectFrom);
    if (detected) {
      setCarrier(shippoCarrierSelectValue(detected));
      setCarrierAuto(true);
    } else if (carrierAuto) {
      setCarrier("usps");
      setCarrierAuto(false);
    }
  }

  async function handleSubmit() {
    if (!user) return;
    const raw = trackingNumber.trim();
    if (!raw) {
      toast({ title: "Tracking number required", variant: "destructive" });
      return;
    }
    const numbers = extractAllTrackingNumbers(raw);
    if (numbers.length === 0) {
      toast({
        title: "No tracking numbers found",
        description: "Paste one or more numbers separated by comma or space.",
        variant: "destructive",
      });
      return;
    }
    if (targetRequestIds.length === 0) {
      toast({
        title: "No request selected",
        description: "Could not find an inbound request to attach tracking to.",
        variant: "destructive",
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
          carrier,
        }))
      );
      const trackingLabel =
        numbers.length === 1
          ? numbers[0]
          : `${numbers.length} tracking numbers`;
      toast({
        title: "Tracking added",
        description:
          targetRequestIds.length > 1
            ? `Attached ${trackingLabel} to ${targetRequestIds.length} inbound lines. Status refreshes every 3 hours.`
            : `${trackingLabel} saved. Status will refresh automatically every 3 hours.`,
      });
      setTrackingNumber("");
      setCarrier("usps");
      setCarrierAuto(false);
      onOpenChange(false);
      onAdded?.();
    } catch (e) {
      toast({
        title: "Could not add tracking",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="w-[calc(100%-1rem)] max-w-md overflow-y-auto overscroll-contain p-4 sm:p-6">
        <DialogHeader className="pr-6 text-left">
          <DialogTitle className="text-base sm:text-lg">Add inbound tracking</DialogTitle>
          <DialogDescription className="break-words text-xs sm:text-sm">
            {productName} — paste one or many numbers (comma or space separated).
            Carrier status updates from Shippo every <strong>3 hours</strong>.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <div className="space-y-1">
            <Label>Tracking number(s)</Label>
            <Input
              value={trackingNumber}
              onChange={(e) => handleTrackingChange(e.target.value)}
              placeholder="1Z…, 1Z… or 1Z… 1Z…"
              className="font-mono"
            />
            {parsedPreview.length > 0 ? (
              <p className="text-[11px] text-muted-foreground">
                Detected {parsedPreview.length}: {parsedPreview.join(" · ")}
              </p>
            ) : null}
          </div>
          <div className="space-y-1">
            <Label>Carrier</Label>
            <Select value={carrier} onValueChange={(v) => { setCarrier(v); setCarrierAuto(false); }}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="usps">USPS</SelectItem>
                <SelectItem value="ups">UPS</SelectItem>
                <SelectItem value="fedex">FedEx</SelectItem>
                <SelectItem value="dhl">DHL</SelectItem>
              </SelectContent>
            </Select>
            {parsedPreview.length > 1 ? (
              <p className="text-[11px] text-muted-foreground">
                Carrier is used as a fallback; each number is auto-detected when possible.
              </p>
            ) : null}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void handleSubmit()} disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
            Save tracking
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
