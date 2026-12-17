"use client";

import { useEffect, useMemo, useState } from "react";
import { format } from "date-fns";
import { Layers, Package } from "lucide-react";

const PAGE_SIZE = 10;
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { InboundEvidenceDialog } from "@/components/dashboard/inbound-evidence-dialog";
import { InboundBatchUserDialog } from "@/components/dashboard/inbound-batch-user-dialog";
import {
  formatLoadContentsLabel,
  formatShipmentTypeLabel,
} from "@/lib/inbound-batch";
import {
  adminInboundRequestDisplayStatus,
  adminInboundRequestStatusLabel,
  expectedApprovedInboundQty,
  formatAdminInboundRequestQuantity,
} from "@/lib/inventory-inbound-display";
import { resolveInboundTrackings } from "@/lib/inbound-tracking";
import type { InboundBatch, InventoryRequest } from "@/types";

type InboundRequestsPanelProps = {
  clientUserId: string;
  clientDisplayName: string;
  requests: InventoryRequest[];
  batches: InboundBatch[];
  loading?: boolean;
  /** Admin can upload; clients are view-only. */
  canUpload?: boolean;
};

type ListRow =
  | { kind: "batch"; id: string; batch: InboundBatch; sortAt: number }
  | { kind: "request"; id: string; request: InventoryRequest; sortAt: number };

function toMillis(value: unknown): number {
  if (!value) return 0;
  if (typeof value === "string") {
    const t = Date.parse(value);
    return Number.isFinite(t) ? t : 0;
  }
  if (value instanceof Date) return value.getTime();
  if (typeof value === "object" && value !== null && "seconds" in value) {
    const sec = Number((value as { seconds?: number }).seconds || 0);
    return sec > 0 ? sec * 1000 : 0;
  }
  return 0;
}

function formatWhen(value: unknown): string {
  const ms = toMillis(value);
  if (!ms) return "—";
  try {
    return format(new Date(ms), "MMM d, yyyy");
  } catch {
    return "—";
  }
}

function trackingsLabel(request: InventoryRequest): string {
  const trackings = resolveInboundTrackings(
    request as InventoryRequest & { trackingNumber?: string; carrier?: string }
  );
  if (!trackings.length) return "—";
  return trackings
    .map((t) => String(t.trackingNumber || "").trim())
    .filter(Boolean)
    .join(", ");
}

function trackingsForBatch(
  batchId: string,
  requests: InventoryRequest[]
): string {
  const nums = new Set<string>();
  for (const req of requests) {
    if (String((req as InventoryRequest & { batchId?: string }).batchId || "") !== batchId) {
      continue;
    }
    for (const t of resolveInboundTrackings(
      req as InventoryRequest & { trackingNumber?: string; carrier?: string }
    )) {
      const n = String(t.trackingNumber || "").trim();
      if (n) nums.add(n);
    }
  }
  return nums.size ? Array.from(nums).join(", ") : "—";
}

export function InboundRequestsPanel({
  clientUserId,
  clientDisplayName,
  requests,
  batches,
  loading = false,
  canUpload = false,
}: InboundRequestsPanelProps) {
  const [selectedBatch, setSelectedBatch] = useState<InboundBatch | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<
    "all" | "pending" | "pending_receive" | "complete" | "rejected" | "cancelled"
  >("all");

  const rows = useMemo(() => {
    const batchIds = new Set(batches.map((b) => b.id));
    const list: ListRow[] = [];

    for (const batch of batches) {
      list.push({
        kind: "batch",
        id: `batch-${batch.id}`,
        batch,
        sortAt: toMillis(batch.requestedAt || batch.addDate),
      });
    }

    for (const request of requests) {
      const batchId = String(
        (request as InventoryRequest & { batchId?: string }).batchId || ""
      ).trim();
      // Lines that belong to a listed batch are shown under that batch row.
      if (batchId && batchIds.has(batchId)) continue;
      list.push({
        kind: "request",
        id: `req-${request.id}`,
        request,
        sortAt: toMillis(request.requestedAt || request.addDate),
      });
    }

    list.sort((a, b) => b.sortAt - a.sortAt);

    if (statusFilter === "all") return list;

    return list.filter((row) => {
      if (row.kind === "batch") {
        if (statusFilter === "pending") {
          return row.batch.status === "pending" || row.batch.status === "partial";
        }
        if (statusFilter === "complete") return row.batch.status === "completed";
        if (statusFilter === "cancelled") return row.batch.status === "cancelled";
        if (statusFilter === "pending_receive") return row.batch.status === "partial";
        return false;
      }
      return adminInboundRequestDisplayStatus(row.request) === statusFilter;
    });
  }, [batches, requests, statusFilter]);

  useEffect(() => {
    setCurrentPage(1);
  }, [statusFilter]);

  const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * PAGE_SIZE;
  const endIndex = startIndex + PAGE_SIZE;
  const pageRows = rows.slice(startIndex, endIndex);

  const filters: Array<{
    id: typeof statusFilter;
    label: string;
  }> = [
    { id: "all", label: "All" },
    { id: "pending", label: "Pending" },
    { id: "pending_receive", label: "Receiving" },
    { id: "complete", label: "Complete" },
    { id: "rejected", label: "Rejected" },
    { id: "cancelled", label: "Cancelled" },
  ];

  return (
    <>
      <Card>
        <CardHeader className="space-y-3">
          <div>
            <CardTitle>Inbound Requests</CardTitle>
            <CardDescription>
              Your inbound shipments. Open Evidence to view warehouse photos and videos for the
              whole request
              {canUpload ? " (upload once for multi-SKU batches)" : ""}.
            </CardDescription>
          </div>
          <div className="flex flex-wrap gap-2">
            {filters.map((f) => (
              <Button
                key={f.id}
                type="button"
                size="sm"
                variant={statusFilter === f.id ? "default" : "outline"}
                className="h-8"
                onClick={() => setStatusFilter(f.id)}
              >
                {f.label}
              </Button>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading inbound requests…</p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">No inbound requests yet.</p>
          ) : (
            <>
              <div className="space-y-3 md:hidden">
                {pageRows.map((row) => {
                  if (row.kind === "batch") {
                    const batch = row.batch;
                    return (
                      <div key={row.id} className="rounded-lg border p-3 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium flex items-center gap-1.5">
                              <Layers className="h-4 w-4 shrink-0" />
                              Batch · {batch.totalLines} SKU
                              {batch.totalLines === 1 ? "" : "s"}
                            </p>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {formatShipmentTypeLabel(batch.shipmentType)}
                              {batch.loadContents
                                ? ` · ${formatLoadContentsLabel(batch.loadContents)}`
                                : ""}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {formatWhen(batch.requestedAt || batch.addDate)}
                            </p>
                          </div>
                          <Badge variant="secondary">{batch.status}</Badge>
                        </div>
                        <p className="text-xs text-muted-foreground truncate">
                          Tracking: {trackingsForBatch(batch.id, requests)}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => setSelectedBatch(batch)}
                          >
                            View lines
                          </Button>
                          <InboundEvidenceDialog
                            clientUserId={clientUserId}
                            clientDisplayName={clientDisplayName}
                            inboundBatchId={batch.id}
                            inventoryRequestId={null}
                            inventoryItemId={null}
                            productLabel={`Inbound batch · ${batch.totalLines} item${
                              batch.totalLines === 1 ? "" : "s"
                            }`}
                            canUpload={canUpload}
                            triggerLabel="Evidence"
                          />
                        </div>
                      </div>
                    );
                  }

                  const request = row.request;
                  const display = adminInboundRequestDisplayStatus(request);
                  return (
                    <div key={row.id} className="rounded-lg border p-3 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-medium flex items-center gap-1.5 truncate">
                            <Package className="h-4 w-4 shrink-0" />
                            {request.productName || "Inbound request"}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {request.sku ? `SKU ${request.sku}` : "No SKU"} · Qty{" "}
                            {formatAdminInboundRequestQuantity(request)}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {formatWhen(request.requestedAt || request.addDate)}
                          </p>
                        </div>
                        <Badge variant="secondary">
                          {adminInboundRequestStatusLabel(display)}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground truncate">
                        Tracking: {trackingsLabel(request)}
                      </p>
                      <InboundEvidenceDialog
                        clientUserId={clientUserId}
                        clientDisplayName={clientDisplayName}
                        inventoryRequestId={request.id}
                        inventoryItemId={null}
                        inboundBatchId={
                          String(
                            (request as InventoryRequest & { batchId?: string }).batchId || ""
                          ).trim() || null
                        }
                        productLabel={request.productName || "Inbound request"}
                        canUpload={canUpload}
                        triggerLabel="Evidence"
                      />
                    </div>
                  );
                })}
              </div>

              <div className="hidden md:block">
                <Table containerClassName="overflow-x-auto mouse-h-scroll">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Request</TableHead>
                      <TableHead>Qty / lines</TableHead>
                      <TableHead>Submitted</TableHead>
                      <TableHead>Tracking</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Evidence</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {pageRows.map((row) => {
                      if (row.kind === "batch") {
                        const batch = row.batch;
                        return (
                          <TableRow key={row.id} className="bg-primary/5">
                            <TableCell>
                              <div className="font-medium">
                                Inbound batch · {batch.totalLines} SKU
                                {batch.totalLines === 1 ? "" : "s"}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                {formatShipmentTypeLabel(batch.shipmentType)}
                                {batch.loadContents
                                  ? ` · ${formatLoadContentsLabel(batch.loadContents)}`
                                  : ""}
                              </div>
                              <Button
                                type="button"
                                variant="link"
                                className="h-auto px-0 text-xs"
                                onClick={() => setSelectedBatch(batch)}
                              >
                                View product lines
                              </Button>
                            </TableCell>
                            <TableCell className="tabular-nums">{batch.totalLines}</TableCell>
                            <TableCell>
                              {formatWhen(batch.requestedAt || batch.addDate)}
                            </TableCell>
                            <TableCell className="max-w-[160px] truncate font-mono text-xs">
                              {trackingsForBatch(batch.id, requests)}
                            </TableCell>
                            <TableCell>
                              <Badge variant="secondary">{batch.status}</Badge>
                            </TableCell>
                            <TableCell className="text-right">
                              <InboundEvidenceDialog
                                clientUserId={clientUserId}
                                clientDisplayName={clientDisplayName}
                                inboundBatchId={batch.id}
                                inventoryRequestId={null}
                                inventoryItemId={null}
                                productLabel={`Inbound batch · ${batch.totalLines} item${
                                  batch.totalLines === 1 ? "" : "s"
                                }`}
                                canUpload={canUpload}
                                compact
                                triggerLabel="Evidence"
                              />
                            </TableCell>
                          </TableRow>
                        );
                      }

                      const request = row.request;
                      const display = adminInboundRequestDisplayStatus(request);
                      return (
                        <TableRow key={row.id}>
                          <TableCell>
                            <div className="font-medium">{request.productName || "—"}</div>
                            <div className="text-xs text-muted-foreground">
                              {request.sku ? `SKU ${request.sku}` : "No SKU"} ·{" "}
                              {request.inventoryType || "product"}
                            </div>
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {formatAdminInboundRequestQuantity(request)}
                            <span className="sr-only">
                              of {expectedApprovedInboundQty(request)}
                            </span>
                          </TableCell>
                          <TableCell>
                            {formatWhen(request.requestedAt || request.addDate)}
                          </TableCell>
                          <TableCell className="max-w-[160px] truncate font-mono text-xs">
                            {trackingsLabel(request)}
                          </TableCell>
                          <TableCell>
                            <Badge variant="secondary">
                              {adminInboundRequestStatusLabel(display)}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-right">
                            <InboundEvidenceDialog
                              clientUserId={clientUserId}
                              clientDisplayName={clientDisplayName}
                              inventoryRequestId={request.id}
                              inventoryItemId={null}
                              inboundBatchId={
                                String(
                                  (request as InventoryRequest & { batchId?: string }).batchId ||
                                    ""
                                ).trim() || null
                              }
                              productLabel={request.productName || "Inbound request"}
                              canUpload={canUpload}
                              compact
                              triggerLabel="Evidence"
                            />
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              {rows.length > PAGE_SIZE ? (
                <div className="mt-4 flex flex-col items-center justify-between gap-2 border-t pt-3 sm:flex-row sm:gap-3 sm:pt-4">
                  <div className="text-center text-xs text-muted-foreground sm:text-left sm:text-sm">
                    Showing {startIndex + 1} to {Math.min(endIndex, rows.length)} of{" "}
                    {rows.length} requests
                  </div>
                  <div className="flex w-full items-center justify-center gap-2 sm:w-auto">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-[44px] flex-1 sm:min-h-9 sm:flex-none"
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={safePage <= 1}
                    >
                      Prev
                    </Button>
                    <span className="shrink-0 text-sm tabular-nums">
                      {safePage} / {totalPages}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="min-h-[44px] flex-1 sm:min-h-9 sm:flex-none"
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                      disabled={safePage >= totalPages}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>

      <InboundBatchUserDialog
        batch={selectedBatch}
        userId={clientUserId}
        onClose={() => setSelectedBatch(null)}
      />
    </>
  );
}
