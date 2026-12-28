"use client";

import { useState } from "react";
import { Loader2, PackageCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { fulfillInboundWithoutWarehouse } from "@/lib/legacy-inbound-fulfill";
import type { InventoryRequest } from "@/types";

type Props = {
  clientUserId: string;
  request: InventoryRequest;
  onComplete?: () => void;
};

/** Desk complete for approved inbound when Warehouse Ops is off. */
export function AdminLegacyInboundFulfillPanel({
  clientUserId,
  request,
  onComplete,
}: Props) {
  const { userProfile } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);

  const status = String(request.status ?? "").trim().toLowerCase();
  const fulfillment = String(request.fulfillmentStatus ?? "").trim().toLowerCase();
  if (status !== "approved" || fulfillment !== "open") return null;

  return (
    <div className="space-y-3 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3">
      <div>
        <p className="text-sm font-semibold text-emerald-950">Add approved stock to inventory</p>
        <p className="text-xs text-muted-foreground">
          Warehouse Ops is off, so this inbound finishes from the admin desk. Approving later
          requests adds stock immediately.
        </p>
      </div>
      <Button
        type="button"
        size="sm"
        disabled={busy || !userProfile?.uid}
        onClick={async () => {
          if (!userProfile?.uid) return;
          setBusy(true);
          try {
            const result = await fulfillInboundWithoutWarehouse({
              clientUserId,
              requestId: request.id,
              adminUid: userProfile.uid,
            });
            toast({
              title: "Inbound completed",
              description:
                result.quantityAdded > 0
                  ? `${result.quantityAdded} unit(s) added to client inventory.`
                  : "This inbound was already completed.",
            });
            onComplete?.();
          } catch (error: unknown) {
            toast({
              variant: "destructive",
              title: "Could not complete inbound",
              description: error instanceof Error ? error.message : "Try again.",
            });
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <PackageCheck className="mr-2 h-4 w-4" />}
        Add to inventory
      </Button>
    </div>
  );
}
