"use client";

import { useAuth } from "@/hooks/use-auth";
import { useCollection } from "@/hooks/use-collection";
import { InboundRequestsPanel } from "@/components/dashboard/inbound-requests-panel";
import { inboundBatchesPath } from "@/lib/inbound-batch";
import type { InboundBatch, InventoryRequest } from "@/types";

export default function InboundRequestsPage() {
  const { userProfile } = useAuth();
  const uid = userProfile?.uid || "";

  const { data: requests, loading: requestsLoading } = useCollection<InventoryRequest>(
    uid ? `users/${uid}/inventoryRequests` : ""
  );
  const { data: batches, loading: batchesLoading } = useCollection<InboundBatch>(
    uid ? inboundBatchesPath(uid) : ""
  );

  if (!userProfile) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }

  return (
    <div className="space-y-4">
      <InboundRequestsPanel
        clientUserId={userProfile.uid}
        clientDisplayName={userProfile.name || userProfile.email || userProfile.uid}
        requests={requests || []}
        batches={batches || []}
        loading={requestsLoading || batchesLoading}
        canUpload={false}
      />
    </div>
  );
}
