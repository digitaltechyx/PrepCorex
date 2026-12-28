"use client";

import { useState, useMemo, useEffect } from "react";
import React from "react";
import type { InventoryRequest, UserProfile, InboundTrackingEntry } from "@/types";

type InventoryRequestProcessOpts = {
  quiet?: boolean;
  skipBatchSync?: boolean;
  /** Product inbound only. Default `normal` = standard warehouse receive/putaway; `partial` = multi-lot. */
  inboundReceiveMode?: "normal" | "partial";
};

interface InventoryItemLite {
  id: string;
  productName?: string;
  sku?: string;
  locationId?: string;
}
import type { InboundBatch, InboundBatchLine } from "@/types";
import {
  ensureInventoryRequestForBatchLine,
  batchLineToInventoryRequest,
  formatLoadContentsLabel,
  formatShipmentTypeLabel,
  inboundBatchesPath,
  inboundBatchLinesPath,
  refreshInboundBatchCounts,
  syncBatchLineStatus,
} from "@/lib/inbound-batch";
import { InboundBatchAdminDialog } from "@/components/admin/inbound-batch-admin-dialog";
import { InboundEvidenceDialog } from "@/components/dashboard/inbound-evidence-dialog";
import { InboundTrackingDetailDialog } from "@/components/inventory/inbound-tracking-detail-dialog";
import { InboundTrackingStatusCell } from "@/components/inventory/inbound-tracking-status-cell";
import {
  resolveInboundTrackings,
} from "@/lib/inbound-tracking";
import { useCollection } from "@/hooks/use-collection";
import { useAuth } from "@/hooks/use-auth";
import { applyClientInvoiceLifecycleFields } from "@/lib/client-invoice-lifecycle";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DatePicker } from "@/components/ui/date-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { db, storage } from "@/lib/firebase";
import { doc, updateDoc, addDoc, collection, Timestamp, runTransaction, query, where, getDocs, getDoc } from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL, deleteObject } from "firebase/storage";
import { format } from "date-fns";
import { Archive, Boxes, Check, Clock, Eye, Filter, Loader2, Package, PackageCheck, Search, Truck, Upload, X, ImageOff } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import imageCompression from "browser-image-compression";
import { getRequestedQuantity } from "@/lib/inventory-qty-display";
import { AdminWarehouseActionsPanel } from "@/components/admin/admin-warehouse-actions-panel";
import { AdminLegacyInboundFulfillPanel } from "@/components/admin/admin-legacy-inbound-fulfill-panel";
import { clientUsesWarehouseOps } from "@/lib/org-warehouse-scope";
import {
  compareQueueSortKeys,
  isInboundBatchActionable,
  isInventoryRequestActionable,
  queueSortKey,
} from "@/lib/user-request-queue-sort";
import {
  adminInboundRequestDisplayStatus,
  adminInboundRequestStatusLabel,
  expectedApprovedInboundQty,
  formatAdminInboundRequestQuantity,
  warehouseGoodReceivedQty,
} from "@/lib/inventory-inbound-display";
import { healInboundReceivedQtyFromPutawayLogs } from "@/lib/client-inventory-inbound-sync";

function formatDate(date: InventoryRequest["addDate"] | InventoryRequest["requestedAt"] | InventoryRequest["receivingDate"]) {
  if (!date) return "N/A";
  if (typeof date === 'string') {
    return format(new Date(date), "PPP");
  }
  if (date && typeof date === 'object' && 'seconds' in date) {
    return format(new Date(date.seconds * 1000), "PPP");
  }
  return "N/A";
}

function formatOptionalDate(date: unknown) {
  if (!date) return "N/A";
  if (typeof date === "string") {
    const d = new Date(date);
    if (Number.isNaN(d.getTime())) return "N/A";
    return format(d, "MMM d, yyyy");
  }
  if (date && typeof date === "object" && "seconds" in (date as any)) {
    return format(new Date((date as any).seconds * 1000), "MMM d, yyyy");
  }
  return "N/A";
}

function getImageUrls(data: { imageUrl?: string; imageUrls?: string[] } | undefined): string[] {
  if (!data) return [];
  if (Array.isArray(data.imageUrls) && data.imageUrls.length > 0) return data.imageUrls;
  if (typeof data.imageUrl === "string" && data.imageUrl.length > 0) return [data.imageUrl];
  return [];
}

function InventoryTypePill({ type }: { type: InventoryRequest["inventoryType"] }) {
  const icon =
    type === "box" ? <Archive className="h-3.5 w-3.5" /> :
    type === "pallet" ? <Boxes className="h-3.5 w-3.5" /> :
    type === "container" ? <Truck className="h-3.5 w-3.5" /> :
    <Package className="h-3.5 w-3.5" />;
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs capitalize">
      {icon}
      {type}
    </span>
  );
}

function InventoryAvatar({ request }: { request: InventoryRequest }) {
  const imageUrl = getImageUrls(request as any)[0];
  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt={request.productName}
        className="h-8 w-8 rounded-md border object-cover"
      />
    );
  }

  if (request.inventoryType === "box") return <Archive className="h-8 w-8 rounded-md border p-2 text-muted-foreground" />;
  if (request.inventoryType === "pallet") return <Boxes className="h-8 w-8 rounded-md border p-2 text-muted-foreground" />;
  if (request.inventoryType === "container") return <Truck className="h-8 w-8 rounded-md border p-2 text-muted-foreground" />;
  return <ImageOff className="h-8 w-8 rounded-md border p-2 text-muted-foreground" />;
}

/** Dedupe tracking entries across batch-mirrored inventory requests. */
function trackingsForBatchId(
  batchId: string,
  allRequests: InventoryRequest[]
): InboundTrackingEntry[] {
  const seen = new Set<string>();
  const out: InboundTrackingEntry[] = [];
  for (const req of allRequests) {
    if (String((req as InventoryRequest & { batchId?: string }).batchId || "") !== batchId) {
      continue;
    }
    for (const t of resolveInboundTrackings(
      req as InventoryRequest & { trackingNumber?: string; carrier?: string }
    )) {
      const key = String(t.trackingNumber || "")
        .trim()
        .toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(t);
    }
  }
  return out;
}

function formatTrackingNumbersDisplay(trackings: InboundTrackingEntry[]): string {
  if (!trackings.length) return "—";
  if (trackings.length === 1) return trackings[0].trackingNumber;
  return `${trackings[0].trackingNumber} (+${trackings.length - 1})`;
}

export function InventoryRequestsManagement({ 
  selectedUser,
  initialRequestId,
  standaloneMode = false,
  onStandaloneClose,
  onStandaloneResolved,
}: { 
  selectedUser: UserProfile | null;
  initialRequestId?: string;
  /** When true, only the review/receive dialog is shown (e.g. from Admin Notifications). */
  standaloneMode?: boolean;
  onStandaloneClose?: () => void;
  onStandaloneResolved?: () => void;
}) {
  const { toast } = useToast();
  const { userProfile: adminProfile, user: authUser } = useAuth();
  const [selectedRequest, setSelectedRequest] = useState<InventoryRequest | null>(null);
  const [selectedBatch, setSelectedBatch] = useState<InboundBatch | null>(null);
  const [trackingDetail, setTrackingDetail] = useState<{
    productName: string;
    trackings: InboundTrackingEntry[];
    requestIds?: string[];
  } | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;

  // Normalize user ID - use uid
  const userId = selectedUser?.uid;
  const isValidUserId = userId && typeof userId === 'string' && userId.trim() !== '';
  
  const { data: requests, loading, error } = useCollection<InventoryRequest>(
    isValidUserId ? `users/${userId}/inventoryRequests` : ""
  );
  const { data: inboundBatches, loading: batchesLoading } = useCollection<InboundBatch>(
    isValidUserId ? inboundBatchesPath(userId) : ""
  );
  const liveSelectedBatch = useMemo(
    () =>
      selectedBatch
        ? inboundBatches.find((b) => b.id === selectedBatch.id) ?? selectedBatch
        : null,
    [selectedBatch, inboundBatches]
  );
  const { data: currentInventory } = useCollection<InventoryItemLite>(
    isValidUserId ? `users/${userId}/inventory` : ""
  );

  // One-time per client: align warehouseGoodReceivedQty with putaway logs (fixes 100/100 vs 60).
  const healedReceivedQtyUserRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!isValidUserId || !userId || loading || requests.length === 0) return;
    if (healedReceivedQtyUserRef.current === userId) return;
    healedReceivedQtyUserRef.current = userId;
    const targets = requests
      .filter((req) => {
        if (req.status !== "approved") return false;
        if (req.inventoryType && req.inventoryType !== "product") return false;
        return (
          Number(req.inboundWorkflowVersion ?? 0) >= 2 ||
          req.fulfillmentStatus === "open" ||
          req.fulfillmentStatus === "closed" ||
          typeof req.warehouseGoodReceivedQty === "number"
        );
      })
      .slice(0, 50);
    void Promise.allSettled(
      targets.map((req) =>
        healInboundReceivedQtyFromPutawayLogs({
          clientUserId: userId,
          requestId: req.id,
        })
      )
    );
  }, [isValidUserId, userId, loading, requests]);

  // Auto-open a request when coming from Notifications
  const [didAutoOpen, setDidAutoOpen] = useState(false);
  React.useEffect(() => {
    if (didAutoOpen) return;
    if (!initialRequestId) return;
    const match = requests.find((r: any) => r.id === initialRequestId);
    if (match) {
      setSelectedRequest(match);
      setDidAutoOpen(true);
      return;
    }
    const batchMatch = inboundBatches.find((b: any) => b.id === initialRequestId);
    if (batchMatch) {
      setSelectedBatch(batchMatch);
      setDidAutoOpen(true);
    }
  }, [didAutoOpen, inboundBatches, initialRequestId, requests]);

  // Debug logging
  React.useEffect(() => {
    if (selectedUser) {
      console.log("Inventory Requests Debug:", {
        selectedUser: userId,
        selectedUserName: selectedUser.name,
        requestsCount: requests.length,
        requests: requests,
        loading,
        error: error?.message,
      });
    }
  }, [selectedUser, requests, loading, error]);

  // Sort and filter requests - latest first
  const filteredRequests = useMemo(() => {
    const query = searchTerm.trim().toLowerCase();
    let filtered =
      statusFilter === "all"
        ? requests
        : requests.filter((req) => {
            const display = adminInboundRequestDisplayStatus(req);
            if (statusFilter === "pending_receive") return display === "pending_receive";
            if (statusFilter === "complete") return display === "complete";
            if (statusFilter === "approved") return req.status === "approved";
            return display === statusFilter || req.status === statusFilter;
          });
    // Hide pending/settled batch mirrors (those are managed in batch preview).
    // Keep approved open product/container lines visible so admin can receive & put away.
    filtered = filtered.filter((req) => {
      const batchId = (req as InventoryRequest & { batchId?: string }).batchId;
      if (!batchId) return true;
      const type = String(req.inventoryType ?? "").trim().toLowerCase();
      const isWarehouseType = type === "product" || type === "container" || !type;
      const isOpen =
        req.status === "approved" &&
        String((req as InventoryRequest & { fulfillmentStatus?: string }).fulfillmentStatus ?? "")
          .trim()
          .toLowerCase() === "open";
      return isWarehouseType && isOpen;
    });
    filtered = filtered.filter((req) => {
      if (!query) return true;
      const productName = (req.productName || "").toLowerCase();
      const sku = String((req as any).sku || "").toLowerCase();
      const variantLabel = String((req as any).variantLabel || "").toLowerCase();
      const retailIdentifier = String((req as any).retailIdentifier || "").toLowerCase();
      const trackingBlob = resolveInboundTrackings(
        req as InventoryRequest & { trackingNumber?: string; carrier?: string }
      )
        .map((t) => `${t.trackingNumber} ${t.lastStatusLabel || ""} ${t.lastStatus || ""}`)
        .join(" ")
        .toLowerCase();
      return (
        productName.includes(query) ||
        sku.includes(query) ||
        variantLabel.includes(query) ||
        retailIdentifier.includes(query) ||
        trackingBlob.includes(query)
      );
    });
    // Actionable (pending / approved open) on top; completed fall back to requested date.
    filtered = [...filtered].sort((a, b) => {
      const key = (req: InventoryRequest) =>
        queueSortKey({
          actionable: isInventoryRequestActionable(req),
          actionDate: req.approvedAt,
          requestDate: req.requestedAt ?? req.addDate,
        });
      return compareQueueSortKeys(key(a), key(b));
    });
    
    return filtered;
  }, [requests, statusFilter, searchTerm]);

  const filteredBatches = useMemo(() => {
    let batches = [...inboundBatches];
    if (statusFilter === "pending") {
      batches = batches.filter((b) => b.status === "pending" || b.status === "partial");
    } else if (statusFilter === "pending_receive") {
      batches = batches.filter((b) => b.status === "partial");
    } else if (statusFilter === "complete") {
      batches = batches.filter((b) => b.status === "completed");
    } else if (statusFilter !== "all") {
      batches = batches.filter((b) => b.status === statusFilter);
    }
    const q = searchTerm.trim().toLowerCase();
    if (q) {
      batches = batches.filter((b) => {
        const notes = (b.productNotes || "").toLowerCase();
        const shipment = String(b.shipmentType || "").toLowerCase();
        return notes.includes(q) || shipment.includes(q) || b.status.toLowerCase().includes(q);
      });
    }
    return batches;
  }, [inboundBatches, statusFilter, searchTerm]);

  type InventoryTableRow =
    | { kind: "batch"; id: string; batch: InboundBatch }
    | { kind: "request"; id: string; request: InventoryRequest };

  // Merge batches + single requests so completed batches fall into date order (not always on top).
  const inventoryTableRows = useMemo(() => {
    const rows: Array<InventoryTableRow & { sort: ReturnType<typeof queueSortKey> }> = [
      ...filteredBatches.map((batch) => ({
        kind: "batch" as const,
        id: `batch-${batch.id}`,
        batch,
        sort: queueSortKey({
          actionable: isInboundBatchActionable(batch),
          requestDate: batch.requestedAt ?? batch.addDate,
        }),
      })),
      ...filteredRequests.map((request) => ({
        kind: "request" as const,
        id: request.id,
        request,
        sort: queueSortKey({
          actionable: isInventoryRequestActionable(request),
          actionDate: request.approvedAt,
          requestDate: request.requestedAt ?? request.addDate,
        }),
      })),
    ];
    return rows.sort((a, b) => compareQueueSortKeys(a.sort, b.sort));
  }, [filteredBatches, filteredRequests]);

  // Pagination
  const totalPages = Math.ceil(inventoryTableRows.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = startIndex + itemsPerPage;
  const paginatedRows = inventoryTableRows.slice(startIndex, endIndex);

  React.useEffect(() => {
    setCurrentPage(1);
  }, [statusFilter, searchTerm]);

  const pendingCount =
    requests.filter((req) => req.status === "pending" && !(req as InventoryRequest & { batchId?: string }).batchId).length +
    inboundBatches.filter((b) => b.status === "pending" || b.status === "partial").length;
  const pendingReceiveCount = requests.filter(
    (req) => adminInboundRequestDisplayStatus(req) === "pending_receive"
  ).length;
  const completeCount = requests.filter(
    (req) => adminInboundRequestDisplayStatus(req) === "complete"
  ).length;
  const rejectedCount = requests.filter(req => req.status === "rejected").length;
  const cancelledCount = requests.filter(req => req.status === "cancelled").length;

  const getCurrentLocation = (request: InventoryRequest): string => {
    const requestSku = String((request as any).sku || "").trim().toLowerCase();
    if (requestSku) {
      const bySku = currentInventory.find((inv) => String(inv.sku || "").trim().toLowerCase() === requestSku);
      if (bySku?.locationId) return bySku.locationId;
    }
    const byName = currentInventory.find(
      (inv) => String(inv.productName || "").trim().toLowerCase() === String(request.productName || "").trim().toLowerCase()
    );
    return byName?.locationId || "N/A";
  };

  const refreshBatchCounts = async (batchId: string) => {
    if (!userId) return;
    const linesSnap = await getDocs(collection(db, inboundBatchLinesPath(userId, batchId)));
    const counts = { pending: 0, approved: 0, rejected: 0, cancelled: 0, total: linesSnap.size };
    linesSnap.forEach((snap) => {
      const lineStatus = String(snap.data().status || "pending");
      if (lineStatus === "approved") counts.approved++;
      else if (lineStatus === "rejected") counts.rejected++;
      else if (lineStatus === "cancelled") counts.cancelled++;
      else counts.pending++;
    });
    await refreshInboundBatchCounts(userId, batchId, counts);
  };
  const handleReviewBatchLine = async (request: InventoryRequest) => {
    if (!selectedBatch || !userId) {
      setSelectedRequest(request);
      return;
    }
    const batchLineId = (request as InventoryRequest & { batchLineId?: string }).batchLineId;
    if (!batchLineId) {
      setSelectedRequest(request);
      return;
    }
    try {
      const mirroredRequestId =
        request.id && request.id !== batchLineId ? request.id : undefined;
      const requestId = await ensureInventoryRequestForBatchLine(userId, selectedBatch, {
        id: batchLineId,
        batchId: selectedBatch.id,
        lineNumber: 0,
        inventoryType: request.inventoryType,
        productName: request.productName,
        quantity: request.quantity,
        requestedQuantity: request.requestedQuantity ?? request.quantity,
        sku: (request as InventoryRequest & { sku?: string }).sku,
        retailIdentifier: (request as InventoryRequest & { retailIdentifier?: string }).retailIdentifier,
        expiryDate: (request as InventoryRequest & { expiryDate?: InventoryRequest["expiryDate"] }).expiryDate,
        productSubType: (request as InventoryRequest & { productSubType?: "new" | "restock" }).productSubType,
        productId: (request as InventoryRequest & { productId?: string }).productId,
        productEntryMode: (request as InventoryRequest & { productEntryMode?: "single" | "variants" }).productEntryMode,
        color: (request as InventoryRequest & { color?: string }).color,
        size: (request as InventoryRequest & { size?: string }).size,
        variantLabel: (request as InventoryRequest & { variantLabel?: string }).variantLabel,
        parentProductName: (request as InventoryRequest & { parentProductName?: string }).parentProductName,
        status:
          request.status === "approved" ||
          request.status === "rejected" ||
          request.status === "cancelled"
            ? request.status
            : "pending",
        remarks: request.remarks,
        imageUrl: request.imageUrl,
        imageUrls: request.imageUrls,
        inventoryRequestId: mirroredRequestId,
      });

      // Load the live mirrored request so approved+open lines get Admin receive/putaway.
      const liveSnap = await getDoc(doc(db, `users/${userId}/inventoryRequests`, requestId));
      if (liveSnap.exists()) {
        setSelectedRequest({
          id: liveSnap.id,
          ...(liveSnap.data() as Omit<InventoryRequest, "id">),
        } as InventoryRequest);
        return;
      }

      setSelectedRequest({ ...request, id: requestId, batchId: selectedBatch.id, batchLineId });
    } catch (error: unknown) {
      toast({
        variant: "destructive",
        title: "Could not open review",
        description: error instanceof Error ? error.message : "Failed to prepare line for review.",
      });
    }
  };

  const handleApprove = async (
    request: InventoryRequest,
    receivingDate: Date,
    status: "In Stock" | "Out of Stock",
    remarks?: string,
    editedQuantity?: number,
    editedProductName?: string,
    editedSku?: string,
    imageUrls?: string[],
    opts?: InventoryRequestProcessOpts
  ) => {
    if (!selectedUser || !adminProfile) return;
    const userId = selectedUser.uid;
    if (request.status !== "pending") {
      if (!opts?.quiet) {
      toast({
        variant: "destructive",
        title: "Request unavailable",
        description: "This request is no longer pending and cannot be approved.",
      });
      }
      throw new Error("Request is not pending.");
    }

    if (!opts?.quiet) setIsProcessing(true);
    try {
      // Prepare remarks - trim whitespace
      const remarksToSave = remarks ? remarks.trim() : "";
      console.log("=== APPROVAL DEBUG ===");
      console.log("Original remarks parameter:", remarks);
      console.log("Remarks type:", typeof remarks);
      console.log("Remarks value:", remarks);
      console.log("Remarks trimmed:", remarksToSave);
      console.log("Remarks length:", remarksToSave.length);
      
      // Calculate final values outside transaction for use in invoice generation
      const requestedQty = getRequestedQuantity(request as any);
      const finalQuantity = editedQuantity !== undefined ? editedQuantity : requestedQty;
      const finalProductName = editedProductName && editedProductName.trim() ? editedProductName.trim() : request.productName;
      const finalSku = request.inventoryType === "product" 
        ? (editedSku && editedSku.trim() ? editedSku.trim() : ((request as any).sku || ""))
        : undefined;
      
      // Normalize imageUrls - preserve request image if admin does not upload a new one
      const requestImageUrls = getImageUrls(request as any);
      const finalImageUrls = imageUrls && imageUrls.length > 0 ? imageUrls : requestImageUrls;
      
      let createdInventoryDocId: string | null = null;
      await runTransaction(db, async (transaction) => {
        // STEP 1: ALL READS FIRST (before any writes)
        const requestRef = doc(db, `users/${userId}/inventoryRequests`, request.id);
        const approvedAt = Timestamp.now();
        const receivingDateTimestamp = Timestamp.fromDate(receivingDate);
        
        // Check if this is a restock request
        const isRestock = (request as any).productSubType === "restock" && (request as any).productId;
        
        // Read existing product if restock (MUST BE BEFORE ANY WRITES)
        let existingProductDoc = null;
        let existingProductRef = null;
        if (isRestock) {
          existingProductRef = doc(db, `users/${userId}/inventory`, (request as any).productId);
          existingProductDoc = await transaction.get(existingProductRef);
        }

        // STEP 2: ALL WRITES AFTER ALL READS
        // Prepare request update data (combine all updates into one)
        const requestUpdateData: any = {
          status: "approved",
          approvedBy: adminProfile.uid,
          approvedAt,
          approvalSource: "admin_dashboard",
          receivingDate: receivingDateTimestamp,
          remarks: remarksToSave,
          imageUrls: finalImageUrls,
        };
        
        requestUpdateData.requestedQuantity = requestedQty;
        requestUpdateData.receivedQuantity = finalQuantity;
        if (editedProductName && editedProductName.trim()) {
          requestUpdateData.productName = finalProductName;
        }
        if (request.inventoryType === "product" && editedSku && editedSku.trim()) {
          requestUpdateData.sku = finalSku;
        }

        const isProductInbound = request.inventoryType === "product";
        const receiveMode: "normal" | "partial" =
          isProductInbound && opts?.inboundReceiveMode === "partial" ? "partial" : "normal";
        // Both Normal and Partial use warehouse receive + putaway.
        // Normal = expected full receive in the standard dock/putaway flow.
        // Partial = same workflow when stock may arrive across multiple lots.
        const useWarehouseReceivePutaway =
          isProductInbound && clientUsesWarehouseOps(selectedUser);

        if (useWarehouseReceivePutaway) {
          requestUpdateData.inboundReceiveMode = receiveMode;
          requestUpdateData.fulfillmentStatus = "open";
          requestUpdateData.warehouseGoodReceivedQty = 0;
          requestUpdateData.warehouseDamagedReceivedQty = 0;
          requestUpdateData.inboundWorkflowVersion = 2;
        } else if (isProductInbound) {
          requestUpdateData.fulfillmentStatus = "closed";
          requestUpdateData.inboundWorkflowVersion = 1;
        }

        // Update request status (single update with all changes)
        transaction.update(requestRef, requestUpdateData);

        // Inventory create/update for non-products only.
        // Products wait for warehouse receive + putaway to create/link stock.
        if (!useWarehouseReceivePutaway) {
          if (isRestock && existingProductDoc && existingProductDoc.exists()) {
            // For restock: Update existing inventory item
            const existingData = existingProductDoc.data();
            const currentQuantity = existingData.quantity || 0;
            const newQuantity = currentQuantity + finalQuantity;

            const restockUpdate: Record<string, unknown> = {
              quantity: newQuantity,
              requestedQuantity: requestedQty,
              receivedQuantity: finalQuantity,
              receivingDate: receivingDateTimestamp,
              approvedBy: adminProfile.uid,
              approvedAt,
              updatedAt: Timestamp.now(),
              remarks: remarksToSave,
              imageUrls: finalImageUrls,
              sourceRequestId: request.id,
              status,
            };
            if (Array.isArray((request as any).inboundTrackings) && (request as any).inboundTrackings.length > 0) {
              restockUpdate.inboundTrackings = (request as any).inboundTrackings;
            }
            transaction.update(existingProductRef!, restockUpdate);
          } else {
            // For box/pallet OR restock with product not found: Create new inventory item
            const inventoryRef = collection(db, `users/${userId}/inventory`);
            const addDate =
              request.addDate && typeof request.addDate === "object" && "seconds" in request.addDate
                ? Timestamp.fromMillis(request.addDate.seconds * 1000)
                : Timestamp.now();

            const finalData: any = {
              productName: finalProductName,
              quantity: finalQuantity,
              requestedQuantity: requestedQty,
              receivedQuantity: finalQuantity,
              sourceRequestId: request.id,
              dateAdded: addDate,
              receivingDate: receivingDateTimestamp,
              status,
              inventoryType: request.inventoryType,
              requestedBy: request.requestedBy,
              approvedBy: adminProfile.uid,
              approvedAt,
              remarks: remarksToSave,
              imageUrls: finalImageUrls,
            };
            if (Array.isArray((request as any).inboundTrackings) && (request as any).inboundTrackings.length > 0) {
              finalData.inboundTrackings = (request as any).inboundTrackings;
            }

            if (request.inventoryType === "product" && finalSku) {
              finalData.sku = finalSku;
            }

            const newInventoryDocRef = doc(inventoryRef);
            createdInventoryDocId = newInventoryDocRef.id;
            transaction.set(newInventoryDocRef, finalData);
          }
        }
      });

      // Track pallet storage lifecycle as individual 30-day billing cycles.
      if (request.inventoryType === "pallet" && status === "In Stock" && finalQuantity > 0) {
        const assignedAt = Timestamp.fromDate(receivingDate);
        const freeUntil = Timestamp.fromDate(
          new Date(receivingDate.getTime() + 7 * 24 * 60 * 60 * 1000)
        );
        const nextInvoiceDate = Timestamp.fromDate(
          new Date(receivingDate.getTime() + 7 * 24 * 60 * 60 * 1000)
        );
        for (let i = 0; i < finalQuantity; i += 1) {
          await addDoc(collection(db, `users/${userId}/palletStorageCycles`), {
            status: "active",
            source: "inventory_request_approval",
            sourceRequestId: request.id,
            sourceInventoryId: createdInventoryDocId,
            palletSequence: i + 1,
            assignedAt,
            freeUntil,
            nextInvoiceDate,
            paidCycleCount: 0,
            createdAt: Timestamp.now(),
            updatedAt: Timestamp.now(),
            assignedBy: adminProfile.uid,
            note: `Pallet approved from request ${request.id}`,
          });
        }
      }

      // Generate invoice for container handling requests
      if (request.inventoryType === "container") {
        try {
          const containerSize = (request as any).containerSize as string;
          if (containerSize) {
            // Fetch container handling pricing
            const containerPricingRef = collection(db, `users/${userId}/containerHandlingPricing`);
            const containerPricingQuery = query(
              containerPricingRef,
              where("containerSize", "==", containerSize)
            );
            const containerPricingSnapshot = await getDocs(containerPricingQuery);
            
            if (!containerPricingSnapshot.empty) {
              const latestPricing = containerPricingSnapshot.docs
                .sort((a, b) => {
                  const aUpdated = a.data().updatedAt?.seconds || 0;
                  const bUpdated = b.data().updatedAt?.seconds || 0;
                  return bUpdated - aUpdated;
                })[0];
              
              const pricing = latestPricing.data();
              const unitPrice = pricing.price;
              const totalAmount = unitPrice * finalQuantity;
              
              // Generate invoice number
              const today = new Date();
              const invoiceNumber = `INV-${format(today, 'yyyyMMdd')}-${Date.now().toString().slice(-8)}`;
              const orderNumber = `ORD-${format(today, 'yyyyMMdd')}-${Date.now().toString().slice(-4)}`;
              
              // Create invoice with standard format
              const invoiceData = applyClientInvoiceLifecycleFields({
                invoiceNumber,
                date: format(today, 'dd/MM/yyyy'),
                orderNumber,
                soldTo: {
                  name: selectedUser.name || 'Unknown User',
                  email: selectedUser.email || '',
                  phone: selectedUser.phone || '',
                  address: selectedUser.address || '',
                },
                fbm: 'Container Handling',
                items: [{
                  quantity: finalQuantity,
                  productName: `Container Handling - ${containerSize}`,
                  receivingDate: format(receivingDate, 'dd/MM/yyyy'),
                  shipDate: format(receivingDate, 'dd/MM/yyyy'), // Keep for backward compatibility
                  packaging: 'N/A',
                  shipTo: '',
                  unitPrice: unitPrice,
                  amount: totalAmount,
                }],
                isContainerHandling: true, // Flag to identify container handling invoices
                subtotal: totalAmount,
                grandTotal: totalAmount,
                status: 'pending' as const,
                createdAt: new Date(),
                userId: userId,
                type: "container_handling", // Keep for reference
                containerSize: containerSize, // Keep for reference
              });
              
              await addDoc(collection(db, `users/${userId}/invoices`), invoiceData);
              
              console.log("Container handling invoice generated:", invoiceNumber);
            } else {
              console.warn("No container handling pricing found for size:", containerSize);
            }
          }
        } catch (error: any) {
          console.error("Error generating container handling invoice:", error);
          // Log detailed error information
          console.error("Error details:", {
            message: error?.message,
            code: error?.code,
            stack: error?.stack,
            userId: userId,
            containerSize: (request as any).containerSize,
            finalQuantity: finalQuantity,
          });
          // Don't fail the approval if invoice generation fails
          toast({
            variant: "destructive",
            title: "Warning",
            description: `Container handling request approved, but invoice generation failed: ${error?.message || "Unknown error"}. Please generate invoice manually.`,
          });
        }
      }

      if (!opts?.quiet) {
        const useWarehouseReceivePutaway =
          request.inventoryType === "product" && clientUsesWarehouseOps(selectedUser);
        await addDoc(collection(db, `users/${userId}/notifications`), {
          type: "inventory_request",
          title: "Inventory request approved",
          message:
            request.inventoryType === "container"
              ? "Your container handling request has been approved."
              : useWarehouseReceivePutaway
                ? "Your inventory request has been approved. Stock will appear after warehouse receiving and putaway."
                : "Your inventory request has been approved and added to inventory.",
          isRead: false,
          targetUrl: "/dashboard/inventory",
          relatedRequestId: request.id,
          createdAt: Timestamp.now(),
          createdBy: adminProfile.uid,
        });
      }

      const isRestock = (request as any).productSubType === "restock";
      const batchId = (request as InventoryRequest & { batchId?: string }).batchId;
      const batchLineId = (request as InventoryRequest & { batchLineId?: string }).batchLineId;
      if (!opts?.skipBatchSync && batchId && batchLineId) {
        await syncBatchLineStatus(userId, batchId, batchLineId, "approved");
        await refreshBatchCounts(batchId);
      }
      if (!opts?.quiet) {
        const useWarehouseReceivePutaway =
          request.inventoryType === "product" && clientUsesWarehouseOps(selectedUser);
        const receiveMode: "normal" | "partial" =
          useWarehouseReceivePutaway && opts?.inboundReceiveMode === "partial"
            ? "partial"
            : "normal";
        toast({
          title: "Success",
          description: isRestock
            ? useWarehouseReceivePutaway
              ? receiveMode === "partial"
                ? "Restock approved for partial receive — complete dock receive/putaway below (or later from Pending receive)."
                : "Restock approved — complete warehouse receive and putaway below (or later from Pending receive)."
              : "Restock approved. Quantity added to the existing product."
            : request.inventoryType === "container"
              ? "Container handling request approved and invoice generated."
              : useWarehouseReceivePutaway
                ? receiveMode === "partial"
                  ? "Approved for partial receive — complete dock receive/putaway below or from Pending receive."
                  : "Approved — complete warehouse receive and putaway below or from Pending receive."
                : "Inventory request approved and added to inventory.",
        });
        if (useWarehouseReceivePutaway) {
          setSelectedRequest({
            ...request,
            status: "approved",
            fulfillmentStatus: "open",
            warehouseGoodReceivedQty: 0,
            warehouseDamagedReceivedQty: 0,
            inboundWorkflowVersion: 2,
            inboundReceiveMode: receiveMode,
            receivedQuantity: finalQuantity,
            requestedQuantity: requestedQty,
            productName: finalProductName,
            ...(request.inventoryType === "product" && finalSku ? { sku: finalSku } : {}),
            approvedBy: adminProfile.uid,
            approvedAt: Timestamp.now() as InventoryRequest["approvedAt"],
            receivingDate: Timestamp.fromDate(receivingDate) as InventoryRequest["receivingDate"],
            remarks: remarksToSave,
            imageUrls: finalImageUrls,
          });
        } else {
          setSelectedRequest(null);
          if (standaloneMode) onStandaloneResolved?.();
        }
      }
    } catch (error: unknown) {
      if (!opts?.quiet) {
      toast({
        variant: "destructive",
        title: "Error",
          description: error instanceof Error ? error.message : "Failed to approve inventory request.",
      });
      }
      throw error;
    } finally {
      if (!opts?.quiet) setIsProcessing(false);
    }
  };

  const handleReject = async (
    request: InventoryRequest,
    reason: string,
    evidenceUrls: string[] = [],
    opts?: InventoryRequestProcessOpts
  ) => {
    if (!selectedUser || !adminProfile) return;

    const trimmedReason = reason.trim();
    const evidence = (evidenceUrls || []).map((u) => String(u || "").trim()).filter(Boolean);

    if (!opts?.quiet) setIsProcessing(true);
    try {
      const requestRef = doc(db, `users/${selectedUser.uid}/inventoryRequests`, request.id);
      const patch: Record<string, unknown> = {
        status: "rejected",
        rejectedBy: adminProfile.uid,
        rejectedAt: Timestamp.now(),
      };
      if (trimmedReason) {
        patch.rejectionReason = trimmedReason;
        patch.remarks = trimmedReason;
      }
      if (evidence.length > 0) {
        patch.rejectionEvidenceUrls = evidence;
      }
      await updateDoc(requestRef, patch);

      if (!opts?.quiet) {
      await addDoc(collection(db, `users/${selectedUser.uid}/notifications`), {
        type: "inventory_request",
        title: "Inventory request rejected",
        message: trimmedReason
          ? `Your inventory request was rejected. Reason: ${trimmedReason}`
          : "Your inventory request was rejected.",
        isRead: false,
        targetUrl: "/dashboard/inventory",
        relatedRequestId: request.id,
        createdAt: Timestamp.now(),
        createdBy: adminProfile.uid,
      });
      }

      const batchId = (request as InventoryRequest & { batchId?: string }).batchId;
      const batchLineId = (request as InventoryRequest & { batchLineId?: string }).batchLineId;
      if (!opts?.skipBatchSync && batchId && batchLineId) {
        const batchExtra: Record<string, unknown> = {};
        if (trimmedReason) batchExtra.rejectionReason = trimmedReason;
        if (evidence.length > 0) batchExtra.rejectionEvidenceUrls = evidence;
        await syncBatchLineStatus(selectedUser.uid, batchId, batchLineId, "rejected", batchExtra);
        await refreshBatchCounts(batchId);
      }

      if (!opts?.quiet) {
      toast({
        title: "Success",
        description: "Inventory request rejected.",
      });
      setSelectedRequest(null);
      if (standaloneMode) onStandaloneResolved?.();
      }
    } catch (error: unknown) {
      if (!opts?.quiet) {
      toast({
        variant: "destructive",
        title: "Error",
          description: error instanceof Error ? error.message : "Failed to reject inventory request.",
        });
      }
      throw error;
    } finally {
      if (!opts?.quiet) setIsProcessing(false);
    }
  };

  const closeSelectedRequest = () => {
    setSelectedRequest(null);
    if (standaloneMode) {
      onStandaloneResolved?.();
      onStandaloneClose?.();
    }
  };

  const runBulkBatchAction = async (
    lines: InboundBatchLine[],
    action: "approve" | "reject",
    options: { reason?: string; evidenceUrls?: string[]; receivingDate?: Date }
  ) => {
    if (!selectedBatch || !userId || !adminProfile) return;
    const pendingLines = lines.filter((line) => line.status === "pending");
    if (pendingLines.length === 0) {
      toast({
        variant: "destructive",
        title: "No pending lines",
        description: "Select pending lines to approve or reject.",
      });
      return;
    }

    setIsProcessing(true);
    let succeeded = 0;
    let failed = 0;

    try {
      for (const line of pendingLines) {
        try {
          const requestId = await ensureInventoryRequestForBatchLine(userId, selectedBatch, line);
          const request = batchLineToInventoryRequest(selectedBatch, {
            ...line,
            inventoryRequestId: requestId,
          });
          request.id = requestId;
          request.status = "pending";

          if (action === "approve") {
            await handleApprove(
              request,
              options.receivingDate ?? new Date(),
              "In Stock",
              undefined,
              undefined,
              undefined,
              undefined,
              undefined,
              { quiet: true, skipBatchSync: true }
            );
            await syncBatchLineStatus(userId, selectedBatch.id, line.id, "approved");
          } else {
            const bulkReason = options.reason?.trim() || "";
            const bulkEvidence = (options.evidenceUrls || [])
              .map((u) => String(u || "").trim())
              .filter(Boolean);
            await handleReject(request, bulkReason, bulkEvidence, {
              quiet: true,
              skipBatchSync: true,
            });
            const batchExtra: Record<string, unknown> = {};
            if (bulkReason) batchExtra.rejectionReason = bulkReason;
            if (bulkEvidence.length > 0) batchExtra.rejectionEvidenceUrls = bulkEvidence;
            await syncBatchLineStatus(userId, selectedBatch.id, line.id, "rejected", batchExtra);
          }
          succeeded += 1;
        } catch {
          failed += 1;
        }
      }

      await refreshBatchCounts(selectedBatch.id);

      if (succeeded > 0) {
        await addDoc(collection(db, `users/${userId}/notifications`), {
          type: "inventory_request",
          title:
            action === "approve"
              ? "Inbound batch lines approved"
              : "Inbound batch lines rejected",
          message:
            action === "approve"
              ? `${succeeded} line(s) from your inbound batch were approved.`
              : `${succeeded} line(s) from your inbound batch were rejected.`,
          isRead: false,
          targetUrl: "/dashboard/inventory",
          createdAt: Timestamp.now(),
          createdBy: adminProfile.uid,
        });
      }

      toast({
        title: action === "approve" ? "Bulk approve complete" : "Bulk reject complete",
        description: `${succeeded} succeeded${failed > 0 ? `, ${failed} failed` : ""}.`,
        variant: failed > 0 && succeeded === 0 ? "destructive" : "default",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  if (!selectedUser) {
    if (standaloneMode) return null;
    return (
      <Card>
        <CardContent className="p-6">
          <p className="text-muted-foreground text-center">Select a user to manage their inbound requests.</p>
        </CardContent>
      </Card>
    );
  }

  const reviewDialogs = (
    <>
      {liveSelectedBatch && userId && (
        <InboundBatchAdminDialog
          batch={liveSelectedBatch}
          userId={userId}
          isProcessing={isProcessing}
          onClose={() => {
            setSelectedBatch(null);
            if (standaloneMode) {
              onStandaloneResolved?.();
              onStandaloneClose?.();
            }
          }}
          onReviewLine={(request) => void handleReviewBatchLine(request)}
          onBulkApprove={(lines, receivingDate) => runBulkBatchAction(lines, "approve", { receivingDate })}
          onBulkReject={(lines, reason, evidenceUrls) =>
            runBulkBatchAction(lines, "reject", { reason, evidenceUrls })
          }
        />
      )}

      {selectedRequest && userId && (
        <ReviewRequestDialog
          request={selectedRequest}
          clientUserId={userId}
          clientProfile={selectedUser}
          clientDisplayName={selectedUser?.name ?? selectedUser?.email ?? null}
          onApprove={handleApprove}
          onReject={(req, reason, evidenceUrls) => handleReject(req, reason, evidenceUrls)}
          onClose={closeSelectedRequest}
          onReceiveComplete={
            standaloneMode
              ? () => {
                  onStandaloneResolved?.();
                  onStandaloneClose?.();
                }
              : undefined
          }
          isProcessing={isProcessing}
        />
      )}

      <InboundTrackingDetailDialog
        open={Boolean(trackingDetail)}
        onOpenChange={(open) => {
          if (!open) setTrackingDetail(null);
        }}
        productName={trackingDetail?.productName || ""}
        trackings={trackingDetail?.trackings}
        userId={userId || undefined}
        requestIds={trackingDetail?.requestIds}
        onTrackingsUpdated={(next) => {
          setTrackingDetail((prev) =>
            prev ? { ...prev, trackings: next } : prev
          );
        }}
      />
    </>
  );

  if (standaloneMode) {
    if (loading || batchesLoading) {
  return (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      );
    }
    if (didAutoOpen && !selectedRequest && !liveSelectedBatch) {
      return (
        <div className="py-8 text-center text-sm text-muted-foreground">
          Request not found or no longer available.
        </div>
      );
    }
    return reviewDialogs;
  }

  return (
    <div className="min-w-0 space-y-3 sm:space-y-4">
      {/* Stats */}
      <div className="grid grid-cols-2 gap-2 sm:gap-4 md:grid-cols-4">
        <Card className="min-w-0">
          <CardHeader className="p-3 pb-1 sm:p-6 sm:pb-2">
            <CardTitle className="text-[11px] font-medium sm:text-sm">Pending</CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0">
            <div className="text-xl font-bold sm:text-2xl">{pendingCount}</div>
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader className="p-3 pb-1 sm:p-6 sm:pb-2">
            <CardTitle className="text-[11px] font-medium sm:text-sm">Pending receive</CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0">
            <div className="text-xl font-bold text-amber-600 sm:text-2xl">{pendingReceiveCount}</div>
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader className="p-3 pb-1 sm:p-6 sm:pb-2">
            <CardTitle className="text-[11px] font-medium sm:text-sm">Complete</CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0">
            <div className="text-xl font-bold text-green-600 sm:text-2xl">{completeCount}</div>
          </CardContent>
        </Card>
        <Card className="min-w-0">
          <CardHeader className="p-3 pb-1 sm:p-6 sm:pb-2">
            <CardTitle className="text-[11px] font-medium sm:text-sm">Rejected</CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0">
            <div className="text-xl font-bold text-red-600 sm:text-2xl">{rejectedCount}</div>
          </CardContent>
        </Card>
      </div>

      {/* Search + Filter */}
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:gap-4">
        <div className="min-w-0 flex-1">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search product, SKU, variant, identifier, or tracking..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10"
            />
            {searchTerm && (
              <Button
                variant="ghost"
                size="sm"
                className="absolute right-2 top-1/2 h-6 w-6 -translate-y-1/2 p-0"
                onClick={() => setSearchTerm("")}
              >
                <X className="h-3 w-3" />
              </Button>
            )}
          </div>
        </div>
        <div className="min-w-0 w-full sm:w-56">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-full">
              <Filter className="h-4 w-4 mr-2" />
              <SelectValue placeholder="Filter by status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              <SelectItem value="pending">Pending</SelectItem>
              <SelectItem value="pending_receive">Pending receive</SelectItem>
              <SelectItem value="complete">Complete</SelectItem>
              <SelectItem value="rejected">Rejected</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Requests Table */}
      <Card>
        <CardHeader>
          <CardTitle>Inbound Requests</CardTitle>
          <CardDescription>
            Review and manage inbound requests from {selectedUser.name}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {error && (
            <div className="mb-4 p-4 bg-destructive/10 border border-destructive/20 rounded-lg">
              <p className="text-sm text-destructive font-medium">Error loading requests:</p>
              <p className="text-xs text-destructive/80 mt-1">{error.message}</p>
            </div>
          )}
          {loading || batchesLoading ? (
            <div className="space-y-4">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : filteredRequests.length === 0 && filteredBatches.length === 0 ? (
            <div className="text-center py-8">
              <p className="text-muted-foreground">No inbound requests found.</p>
              {selectedUser && requests.length === 0 && (
                <p className="text-xs text-muted-foreground mt-2">
                  User: {selectedUser.name} ({userId})
                </p>
              )}
            </div>
          ) : (
            <>
              <div className="space-y-1.5 md:hidden">
                {paginatedRows.map((row) => {
                  if (row.kind === "batch") {
                    const batch = row.batch;
                    const batchTrackings = trackingsForBatchId(batch.id, requests);
                    return (
                      <div
                        key={row.id}
                        className="min-w-0 rounded-lg border border-primary/20 bg-primary/5 p-2.5"
                      >
                        <div className="flex items-start gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1">
                              <Badge variant="outline" className="h-5 px-1.5 text-[10px]">
                                Batch
                              </Badge>
                              <Badge variant="secondary" className="h-5 px-1.5 text-[10px] capitalize">
                                {batch.status}
                              </Badge>
                            </div>
                            <p className="mt-1 truncate text-sm font-medium leading-tight">
                              {batch.totalLines} item{batch.totalLines === 1 ? "" : "s"} ·{" "}
                              {formatShipmentTypeLabel(batch.shipmentType)}
                            </p>
                            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                              {formatDate(batch.requestedAt)}
                              {batchTrackings.length
                                ? ` · ${formatTrackingNumbersDisplay(batchTrackings)}`
                                : ""}
                            </p>
                          </div>
                          <div className="flex shrink-0 flex-col gap-1">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8 px-2.5 text-xs"
                              onClick={() => setSelectedBatch(batch)}
                            >
                              Preview
                            </Button>
                            {userId ? (
                              <InboundEvidenceDialog
                                clientUserId={userId}
                                clientDisplayName={
                                  selectedUser?.name || selectedUser?.email || userId
                                }
                                inboundBatchId={batch.id}
                                inventoryRequestId={null}
                                inventoryItemId={null}
                                productLabel={`Inbound batch · ${batch.totalLines} item${
                                  batch.totalLines === 1 ? "" : "s"
                                }`}
                                canUpload
                                compact
                                triggerLabel="Evidence"
                              />
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  }

                  const request = row.request;
                  const requestTrackings = resolveInboundTrackings(
                    request as InventoryRequest & { trackingNumber?: string; carrier?: string }
                  );
                  const displayStatus = adminInboundRequestDisplayStatus(request);
                  const label = adminInboundRequestStatusLabel(displayStatus);
                  const qtyLabel = formatAdminInboundRequestQuantity(request);
                  const metaBits = [
                    `Qty ${qtyLabel}`,
                    request.receivingDate ? formatDate(request.receivingDate) : null,
                    (request as any).expiryDate
                      ? `Exp ${formatOptionalDate((request as any).expiryDate)}`
                      : null,
                    requestTrackings.length
                      ? formatTrackingNumbersDisplay(requestTrackings)
                      : null,
                  ].filter(Boolean);
                  return (
                    <div key={row.id} className="min-w-0 rounded-lg border bg-card p-2.5">
                      <div className="flex items-start gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1">
                            <InventoryTypePill type={request.inventoryType} />
                            <Badge
                              variant={
                                displayStatus === "complete"
                                  ? "default"
                                  : displayStatus === "rejected"
                                    ? "destructive"
                                    : displayStatus === "pending_receive"
                                      ? "outline"
                                      : "secondary"
                              }
                              className={
                                displayStatus === "pending_receive"
                                  ? "h-5 shrink-0 border-amber-500/50 bg-amber-50 px-1.5 text-[10px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                                  : displayStatus === "complete"
                                    ? "h-5 shrink-0 bg-emerald-600 px-1.5 text-[10px] hover:bg-emerald-600"
                                    : "h-5 shrink-0 px-1.5 text-[10px]"
                              }
                            >
                              {displayStatus === "pending" ? (
                                <span className="inline-flex items-center gap-0.5">
                                  <Clock className="h-3 w-3" />
                                  {label}
                                </span>
                              ) : (
                                label
                              )}
                            </Badge>
                          </div>
                          <p className="mt-1 truncate text-sm font-medium leading-tight">
                            {request.productName}
                          </p>
                          <p className="truncate text-[11px] text-muted-foreground">
                            {(request as any).sku ? `SKU ${(request as any).sku}` : "No SKU"}
                            {(request as any).variantLabel
                              ? ` · ${(request as any).variantLabel}`
                              : ""}
                          </p>
                          <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                            {metaBits.join(" · ")}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-col gap-1">
                          {request.status === "pending" ? (
                            <Button
                              variant="default"
                              size="sm"
                              className="h-8 px-2.5 text-xs"
                              onClick={() => setSelectedRequest(request)}
                            >
                              <Eye className="mr-1 h-3.5 w-3.5" />
                              Review
                            </Button>
                          ) : (
                            <>
                              {displayStatus === "pending_receive" ? (
                                <Button
                                  variant="default"
                                  size="sm"
                                  className="h-8 px-2.5 text-xs"
                                  onClick={() => setSelectedRequest(request)}
                                >
                                  <PackageCheck className="mr-1 h-3.5 w-3.5" />
                                  Receive
                                </Button>
                              ) : null}
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-8 px-2.5 text-xs"
                                onClick={() => setSelectedRequest(request)}
                              >
                                <Eye className="mr-1 h-3.5 w-3.5" />
                                View
                              </Button>
                            </>
                          )}
                          {userId ? (
                            <InboundEvidenceDialog
                              clientUserId={userId}
                              clientDisplayName={
                                selectedUser?.name || selectedUser?.email || userId
                              }
                              inventoryRequestId={request.id}
                              inventoryItemId={null}
                              inboundBatchId={
                                String(
                                  (request as InventoryRequest & { batchId?: string }).batchId ||
                                    ""
                                ).trim() || null
                              }
                              productLabel={request.productName || "Inbound request"}
                              canUpload
                              compact
                              triggerLabel="Evidence"
                            />
                          ) : null}
                        </div>
                      </div>
                      {requestTrackings.length > 0 ? (
                        <div className="mt-1.5">
                          <InboundTrackingStatusCell
                            trackings={requestTrackings}
                            canAddTracking={false}
                            onViewTracking={() =>
                              setTrackingDetail({
                                productName: request.productName || "Inbound request",
                                trackings: requestTrackings,
                                requestIds: request.id ? [request.id] : undefined,
                              })
                            }
                          />
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <div className="hidden md:block">
                <Table containerClassName="overflow-x-auto mouse-h-scroll">
                <TableHeader>
                  <TableRow>
                    <TableHead>Type</TableHead>
                    <TableHead>Name</TableHead>
                    <TableHead>SKU</TableHead>
                    <TableHead className="hidden md:table-cell">Identifier</TableHead>
                    <TableHead className="hidden lg:table-cell">Expiry</TableHead>
                    <TableHead>Quantity</TableHead>
                    <TableHead>Requested Date</TableHead>
                    <TableHead>Receiving Date</TableHead>
                    <TableHead className="hidden lg:table-cell">Current Location</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="min-w-[120px]">Tracking</TableHead>
                    <TableHead className="text-center min-w-[100px]">Tracking Status</TableHead>
                    <TableHead>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedRows.map((row) => {
                    if (row.kind === "batch") {
                      const batch = row.batch;
                      const batchTrackings = trackingsForBatchId(batch.id, requests);
                      return (
                    <TableRow key={row.id} className="bg-primary/5">
                      <TableCell>
                        <Badge variant="outline">Batch</Badge>
                      </TableCell>
                      <TableCell className="font-medium" colSpan={2}>
                        Inbound {batch.totalLines > 1 ? "batch" : "request"} · {batch.totalLines} item
                        {batch.totalLines === 1 ? "" : "s"}
                        <span className="block text-xs text-muted-foreground">
                          Shipment: {formatShipmentTypeLabel(batch.shipmentType)}
                          {batch.loadContents
                            ? ` · Inside: ${formatLoadContentsLabel(batch.loadContents)}`
                            : ""}
                        </span>
                        {batch.productNotes?.trim() ? (
                          <span className="block text-xs text-muted-foreground line-clamp-2">
                            Description: {batch.productNotes.trim()}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell className="hidden md:table-cell">—</TableCell>
                      <TableCell className="hidden lg:table-cell">—</TableCell>
                      <TableCell className="font-medium tabular-nums">{batch.totalLines}</TableCell>
                      <TableCell>{formatDate(batch.requestedAt)}</TableCell>
                      <TableCell>—</TableCell>
                      <TableCell className="hidden lg:table-cell">—</TableCell>
                      <TableCell>
                        <Badge variant={batch.status === "partial" ? "secondary" : "secondary"}>
                          {batch.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs max-w-[140px] truncate" title={formatTrackingNumbersDisplay(batchTrackings)}>
                        {formatTrackingNumbersDisplay(batchTrackings)}
                      </TableCell>
                      <TableCell>
                        <InboundTrackingStatusCell
                          trackings={batchTrackings}
                          canAddTracking={false}
                          onViewTracking={
                            batchTrackings.length
                              ? () =>
                                  setTrackingDetail({
                                    productName: `Inbound batch · ${batch.totalLines} item${
                                      batch.totalLines === 1 ? "" : "s"
                                    }`,
                                    trackings: batchTrackings,
                                    requestIds: requests
                                      .filter(
                                        (r) =>
                                          String(
                                            (r as InventoryRequest & { batchId?: string })
                                              .batchId || ""
                                          ) === batch.id && r.id
                                      )
                                      .map((r) => r.id as string),
                                  })
                              : undefined
                          }
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1">
                          <Button type="button" size="sm" variant="outline" onClick={() => setSelectedBatch(batch)}>
                            Preview
                          </Button>
                          {userId ? (
                            <InboundEvidenceDialog
                              clientUserId={userId}
                              clientDisplayName={
                                selectedUser?.name || selectedUser?.email || userId
                              }
                              inboundBatchId={batch.id}
                              inventoryRequestId={null}
                              inventoryItemId={null}
                              productLabel={`Inbound batch · ${batch.totalLines} item${
                                batch.totalLines === 1 ? "" : "s"
                              }`}
                              canUpload
                              compact
                              triggerLabel="Evidence"
                            />
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                      );
                    }

                    const request = row.request;
                    const requestTrackings = resolveInboundTrackings(
                      request as InventoryRequest & { trackingNumber?: string; carrier?: string }
                    );
                    return (
                    <TableRow key={row.id}>
                      <TableCell><InventoryTypePill type={request.inventoryType} /></TableCell>
                      <TableCell className="font-medium">
                        <div className="flex items-center gap-2">
                          <InventoryAvatar request={request} />
                          <div className="flex flex-col">
                            <span>{request.productName}</span>
                            {(request as any).variantLabel && (
                              <span className="text-xs text-muted-foreground">
                                {(request as any).variantLabel}
                              </span>
                            )}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>{(request as any).sku || "N/A"}</TableCell>
                      <TableCell className="hidden md:table-cell">
                        {(request as any).retailIdentifier || "N/A"}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell">
                        {(request as any).expiryDate ? formatOptionalDate((request as any).expiryDate) : "N/A"}
                      </TableCell>
                      <TableCell className="font-medium tabular-nums">
                        {formatAdminInboundRequestQuantity(request)}
                      </TableCell>
                      <TableCell>{formatDate(request.requestedAt)}</TableCell>
                      <TableCell>
                        {request.receivingDate ? formatDate(request.receivingDate) : "N/A"}
                      </TableCell>
                      <TableCell className="hidden lg:table-cell">
                        {getCurrentLocation(request)}
                      </TableCell>
                      <TableCell>
                        {(() => {
                          const displayStatus = adminInboundRequestDisplayStatus(request);
                          const label = adminInboundRequestStatusLabel(displayStatus);
                          return (
                        <Badge
                          variant={
                                displayStatus === "complete"
                              ? "default"
                                  : displayStatus === "rejected"
                              ? "destructive"
                                    : displayStatus === "pending_receive"
                                      ? "outline"
                              : "secondary"
                          }
                              className={
                                displayStatus === "pending_receive"
                                  ? "border-amber-500/50 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                                  : displayStatus === "complete"
                                    ? "bg-emerald-600 hover:bg-emerald-600"
                                    : undefined
                              }
                            >
                              {displayStatus === "pending" ? (
                            <span className="inline-flex items-center gap-1">
                              <Clock className="h-3 w-3" />
                                  {label}
                            </span>
                          ) : (
                                label
                          )}
                        </Badge>
                          );
                        })()}
                      </TableCell>
                      <TableCell className="font-mono text-xs max-w-[140px] truncate" title={formatTrackingNumbersDisplay(requestTrackings)}>
                        {formatTrackingNumbersDisplay(requestTrackings)}
                      </TableCell>
                      <TableCell>
                        <InboundTrackingStatusCell
                          trackings={requestTrackings}
                          canAddTracking={false}
                          onViewTracking={
                            requestTrackings.length
                              ? () =>
                                  setTrackingDetail({
                                    productName: request.productName || "Inbound request",
                                    trackings: requestTrackings,
                                    requestIds: request.id ? [request.id] : undefined,
                                  })
                              : undefined
                          }
                        />
                      </TableCell>
                      <TableCell>
                        {request.status === "pending" ? (
                          <div className="flex flex-wrap items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setSelectedRequest(request)}
                            >
                              <Eye className="h-4 w-4 mr-1" />
                              Review
                            </Button>
                            {userId ? (
                              <InboundEvidenceDialog
                                clientUserId={userId}
                                clientDisplayName={
                                  selectedUser?.name || selectedUser?.email || userId
                                }
                                inventoryRequestId={request.id}
                                inventoryItemId={null}
                                inboundBatchId={
                                  String(
                                    (request as InventoryRequest & { batchId?: string }).batchId ||
                                      ""
                                  ).trim() || null
                                }
                                productLabel={request.productName || "Inbound request"}
                                canUpload
                                compact
                                triggerLabel="Evidence"
                              />
                            ) : null}
                          </div>
                        ) : (
                          <div className="flex flex-col gap-1">
                            <span className="text-muted-foreground text-sm">
                              {adminInboundRequestDisplayStatus(request) === "pending_receive"
                                ? `Pending receive · approved ${
                                    request.approvedAt ? formatDate(request.approvedAt) : ""
                                  }`
                                : adminInboundRequestDisplayStatus(request) === "complete"
                                ? `Complete · approved ${
                                    request.approvedAt ? formatDate(request.approvedAt) : ""
                                  }`
                                : request.status === "cancelled"
                                ? `Cancelled ${(request as any).cancelledAt ? formatDate((request as any).cancelledAt) : ""}${
                                    (request as any).cancellationReason
                                      ? ` — ${(request as any).cancellationReason}`
                                      : ""
                                  }`
                                : `Rejected ${request.rejectedAt ? formatDate(request.rejectedAt) : ""}`}
                            </span>
                            <div className="flex flex-wrap gap-1">
                              {adminInboundRequestDisplayStatus(request) === "pending_receive" ? (
                              <Button
                                  variant="default"
                                size="sm"
                                  className="h-7 w-fit px-2 text-xs"
                                  onClick={() => setSelectedRequest(request)}
                              >
                                  <PackageCheck className="h-3.5 w-3.5 mr-1" />
                                  Receive
                              </Button>
                            ) : null}
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 w-fit px-2 text-xs"
                                onClick={() => setSelectedRequest(request)}
                              >
                                <Eye className="h-3.5 w-3.5 mr-1" />
                                View
                              </Button>
                              {userId ? (
                                <InboundEvidenceDialog
                                  clientUserId={userId}
                                  clientDisplayName={
                                    selectedUser?.name || selectedUser?.email || userId
                                  }
                                  inventoryRequestId={request.id}
                                  inventoryItemId={null}
                                  inboundBatchId={
                                    String(
                                      (request as InventoryRequest & { batchId?: string })
                                        .batchId || ""
                                    ).trim() || null
                                  }
                                  productLabel={request.productName || "Inbound request"}
                                  canUpload
                                  compact
                                  triggerLabel="Evidence"
                                />
                              ) : null}
                            </div>
                          </div>
                        )}
                      </TableCell>
                    </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              </div>
              
              {/* Pagination Controls */}
              {totalPages > 1 && (
                <div className="flex flex-col gap-3 mt-4 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="text-sm text-muted-foreground">
                    Showing {startIndex + 1} to {Math.min(endIndex, inventoryTableRows.length)} of {inventoryTableRows.length} requests
                  </div>
                  <div className="flex items-center justify-center gap-2 sm:justify-end">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                      disabled={currentPage === 1}
                    >
                      Previous
                    </Button>
                    <span className="text-sm">
                      Page {currentPage} of {totalPages}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                      disabled={currentPage === totalPages}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {reviewDialogs}
    </div>
  );
}

function ReviewRequestDialog({
  request,
  clientUserId,
  clientProfile,
  clientDisplayName,
  onApprove,
  onReject,
  onClose,
  onReceiveComplete,
  isProcessing,
}: {
  request: InventoryRequest;
  clientUserId: string;
  clientProfile?: UserProfile | null;
  clientDisplayName?: string | null;
  onApprove: (
    request: InventoryRequest,
    receivingDate: Date,
    status: "In Stock" | "Out of Stock",
    remarks?: string,
    editedQuantity?: number,
    editedProductName?: string,
    editedSku?: string,
    imageUrls?: string[],
    opts?: InventoryRequestProcessOpts
  ) => void;
  onReject: (request: InventoryRequest, reason: string, evidenceUrls: string[]) => void | Promise<void>;
  onClose: () => void;
  onReceiveComplete?: () => void;
  isProcessing: boolean;
}) {
  const { toast } = useToast();
  const { userProfile: adminProfile } = useAuth();
  const [receivingDate, setReceivingDate] = useState<Date>(new Date());
  const [status, setStatus] = useState<"In Stock" | "Out of Stock">("In Stock");
  const [remarks, setRemarks] = useState("");
  const [rejectionReason, setRejectionReason] = useState("");
  const [action, setAction] = useState<"approve" | "reject" | null>(null);
  /** Default Normal for all product inbound / restock. Partial only when admin selects it. */
  const [inboundReceiveMode, setInboundReceiveMode] = useState<"normal" | "partial">("normal");
  const requestedQty = getRequestedQuantity(request as any);
  const [editedQuantity, setEditedQuantity] = useState<number>(
    (request as any).receivedQuantity ?? requestedQty
  );
  const [editedProductName, setEditedProductName] = useState<string>(request.productName);
  const [editedSku, setEditedSku] = useState<string>((request as any).sku || "");
  const [selectedImages, setSelectedImages] = useState<File[]>([]);
  const [imagePreviews, setImagePreviews] = useState<{ file: File; preview: string }[]>([]);
  const [isUploadingImage, setIsUploadingImage] = useState(false);
  const [uploadedImageUrls, setUploadedImageUrls] = useState<string[]>(getImageUrls(request as any));
  const [rejectionEvidenceFiles, setRejectionEvidenceFiles] = useState<File[]>([]);
  const [rejectionEvidencePreviews, setRejectionEvidencePreviews] = useState<
    { file: File; preview: string }[]
  >([]);
  const [rejectionEvidenceUrls, setRejectionEvidenceUrls] = useState<string[]>(
    Array.isArray(request.rejectionEvidenceUrls)
      ? request.rejectionEvidenceUrls.map((u) => String(u || "").trim()).filter(Boolean)
      : []
  );
  const [isUploadingRejectionEvidence, setIsUploadingRejectionEvidence] = useState(false);
  const readOnly = request.status !== "pending";
  const usesWarehouseOps = clientUsesWarehouseOps(clientProfile);
  const displayStatus = adminInboundRequestDisplayStatus(request);
  const isPendingReceive = displayStatus === "pending_receive";
  const [healedWarehouseGoodQty, setHealedWarehouseGoodQty] = useState<number | null>(null);

  useEffect(() => {
    setAction(null);
    setInboundReceiveMode("normal");
  }, [request.id, request.status, request.fulfillmentStatus]);

  // Heal inflated warehouseGoodReceivedQty from putaway logs so detail shows 60/100 not 100/100.
  useEffect(() => {
    if (request.status !== "approved" || !clientUserId) {
      setHealedWarehouseGoodQty(null);
      return;
    }
    const v2 =
      Number(request.inboundWorkflowVersion ?? 0) >= 2 ||
      request.fulfillmentStatus === "open" ||
      request.fulfillmentStatus === "closed" ||
      typeof request.warehouseGoodReceivedQty === "number";
    if (!v2) {
      setHealedWarehouseGoodQty(null);
      return;
    }
    let cancelled = false;
    setHealedWarehouseGoodQty(null);
    void healInboundReceivedQtyFromPutawayLogs({
      clientUserId,
      requestId: request.id,
    })
      .then((totals) => {
        if (!cancelled) setHealedWarehouseGoodQty(totals.good);
      })
      .catch((err) => {
        console.warn("[inbound request detail] received-qty heal skipped", err);
      });
    return () => {
      cancelled = true;
    };
  }, [
    clientUserId,
    request.id,
    request.status,
    request.fulfillmentStatus,
    request.inboundWorkflowVersion,
    request.warehouseGoodReceivedQty,
  ]);

  const displayReceivedQty =
    healedWarehouseGoodQty != null
      ? healedWarehouseGoodQty
      : warehouseGoodReceivedQty(request);
  const displayRequestedQty = expectedApprovedInboundQty(request);

  const compressImage = async (file: File): Promise<File> => {
    const options = {
      maxSizeMB: 1, // Maximum file size in MB
      maxWidthOrHeight: 1920, // Maximum width or height
      useWebWorker: true,
      fileType: file.type,
    };

    try {
      const compressedFile = await imageCompression(file, options);
      return compressedFile;
    } catch (error) {
      console.error("Error compressing image:", error);
      throw error;
    }
  };

  const handleImageSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    const validFiles: File[] = [];
    const newPreviews: { file: File; preview: string }[] = [];

    // Validate all selected files
    for (let i = 0; i < files.length; i++) {
      const file = files[i];

      // Validate file type
      if (!file.type.startsWith("image/")) {
        toast({
          variant: "destructive",
          title: "Invalid File",
          description: `${file.name} is not an image file. Skipping.`,
        });
        continue;
      }

      // Check initial file size (before compression)
      const maxSizeBytes = 10 * 1024 * 1024; // 10 MB initial limit
      if (file.size > maxSizeBytes) {
        toast({
          variant: "destructive",
          title: "File Too Large",
          description: `${file.name} is too large (max 10 MB). It will be compressed automatically.`,
        });
        continue;
      }

      validFiles.push(file);
      
      // Create preview
      const reader = new FileReader();
      reader.onloadend = () => {
        newPreviews.push({ file, preview: reader.result as string });
        if (newPreviews.length === validFiles.length) {
          setSelectedImages(prev => [...prev, ...validFiles]);
          setImagePreviews(prev => [...prev, ...newPreviews]);
        }
      };
      reader.readAsDataURL(file);
    }

    // Reset input
    event.target.value = "";
  };

  const handleImageUpload = async (): Promise<string[]> => {
    if (selectedImages.length === 0 || !adminProfile) return uploadedImageUrls;

    try {
      setIsUploadingImage(true);
      const userId = (request as any).requestedBy || adminProfile.uid;
      const uploadedUrls: string[] = [...uploadedImageUrls];

      // Upload all selected images
      for (const file of selectedImages) {
        try {
          // Compress the image
          const compressedFile = await compressImage(file);

          // Check if compressed file is still over 1 MB
          if (compressedFile.size > 1024 * 1024) {
            toast({
              variant: "destructive",
              title: "Compression Failed",
              description: `Unable to compress ${file.name} below 1 MB. Skipping.`,
            });
            continue;
          }

          // Upload to Firebase Storage
          const storagePath = `inventory-images/${userId}/${Date.now()}_${compressedFile.name}`;
          const storageRef = ref(storage, storagePath);
          await uploadBytes(storageRef, compressedFile);

          // Get download URL
          const downloadURL = await getDownloadURL(storageRef);
          uploadedUrls.push(downloadURL);
        } catch (error: any) {
          console.error(`Error uploading ${file.name}:`, error);
          toast({
            variant: "destructive",
            title: "Upload Failed",
            description: `Failed to upload ${file.name}: ${error.message || "Unknown error"}`,
          });
        }
      }

      setUploadedImageUrls(uploadedUrls);
      setSelectedImages([]);
      setImagePreviews([]);
      
      if (uploadedUrls.length > uploadedImageUrls.length) {
        toast({
          title: "Success",
          description: `${uploadedUrls.length - uploadedImageUrls.length} image(s) uploaded successfully!`,
        });
      }

      return uploadedUrls;
    } catch (error: any) {
      console.error("Error uploading images:", error);
      toast({
        variant: "destructive",
        title: "Upload Failed",
        description: error.message || "Failed to upload images. Please try again.",
      });
      return uploadedImageUrls;
    } finally {
      setIsUploadingImage(false);
    }
  };

  const handleRemoveImage = (index: number, isUploaded: boolean) => {
    if (isUploaded) {
      setUploadedImageUrls(prev => prev.filter((_, i) => i !== index));
    } else {
      setSelectedImages(prev => prev.filter((_, i) => i !== index));
      setImagePreviews(prev => prev.filter((_, i) => i !== index));
    }
  };

  const handleRejectEvidenceSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    const validFiles: File[] = [];
    const newPreviews: { file: File; preview: string }[] = [];

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file.type.startsWith("image/")) {
        toast({
          variant: "destructive",
          title: "Invalid File",
          description: `${file.name} is not an image file. Skipping.`,
        });
        continue;
      }
      const maxSizeBytes = 10 * 1024 * 1024;
      if (file.size > maxSizeBytes) {
        toast({
          variant: "destructive",
          title: "File Too Large",
          description: `${file.name} is too large (max 10 MB).`,
        });
        continue;
      }
      validFiles.push(file);
      const reader = new FileReader();
      reader.onloadend = () => {
        newPreviews.push({ file, preview: reader.result as string });
        if (newPreviews.length === validFiles.length) {
          setRejectionEvidenceFiles((prev) => [...prev, ...validFiles]);
          setRejectionEvidencePreviews((prev) => [...prev, ...newPreviews]);
        }
      };
      reader.readAsDataURL(file);
    }
    event.target.value = "";
  };

  const uploadRejectionEvidence = async (): Promise<string[]> => {
    if (rejectionEvidenceFiles.length === 0 || !adminProfile) return rejectionEvidenceUrls;

    try {
      setIsUploadingRejectionEvidence(true);
      const userId = (request as any).requestedBy || clientUserId || adminProfile.uid;
      const uploadedUrls: string[] = [...rejectionEvidenceUrls];

      for (const file of rejectionEvidenceFiles) {
        try {
          const compressedFile = await compressImage(file);
          if (compressedFile.size > 1024 * 1024) {
            toast({
              variant: "destructive",
              title: "Compression Failed",
              description: `Unable to compress ${file.name} below 1 MB. Skipping.`,
            });
            continue;
          }
          const storagePath = `inbound-rejection-evidence/${userId}/${request.id}/${Date.now()}_${compressedFile.name}`;
          const storageRef = ref(storage, storagePath);
          await uploadBytes(storageRef, compressedFile);
          uploadedUrls.push(await getDownloadURL(storageRef));
        } catch (error: any) {
          console.error(`Error uploading rejection evidence ${file.name}:`, error);
          toast({
            variant: "destructive",
            title: "Upload Failed",
            description: `Failed to upload ${file.name}: ${error.message || "Unknown error"}`,
          });
        }
      }

      setRejectionEvidenceUrls(uploadedUrls);
      setRejectionEvidenceFiles([]);
      setRejectionEvidencePreviews([]);
      return uploadedUrls;
    } catch (error: any) {
      console.error("Error uploading rejection evidence:", error);
      toast({
        variant: "destructive",
        title: "Upload Failed",
        description: error.message || "Failed to upload evidence. Please try again.",
      });
      return rejectionEvidenceUrls;
    } finally {
      setIsUploadingRejectionEvidence(false);
    }
  };

  const handleApproveClick = async () => {
    // Validate edited quantity
    if (editedQuantity <= 0) {
      return;
    }

    // Upload images if selected
    let imageUrls = uploadedImageUrls;
    if (selectedImages.length > 0) {
      const uploaded = await handleImageUpload();
      imageUrls = uploaded;
    }

    // Pass remarks, edited quantity, edited product name, edited SKU, image URLs, and receive mode
    onApprove(
      request,
      receivingDate,
      status,
      remarks,
      editedQuantity,
      editedProductName,
      editedSku,
      imageUrls.length > 0 ? imageUrls : undefined,
      {
        inboundReceiveMode:
          request.inventoryType === "product" ? inboundReceiveMode : "normal",
      }
    );
  };

  const handleRejectClick = async () => {
    let evidenceUrls = rejectionEvidenceUrls;
    if (rejectionEvidenceFiles.length > 0) {
      evidenceUrls = await uploadRejectionEvidence();
    }
    await onReject(request, rejectionReason.trim(), evidenceUrls);
  };

  return (
    <Dialog open={true} onOpenChange={onClose}>
      <DialogContent className="w-[calc(100%-1rem)] max-h-[min(90dvh,90vh)] overflow-y-auto overscroll-contain p-4 sm:max-w-[600px] sm:p-6">
        <DialogHeader className="pr-6 text-left">
          <DialogTitle className="text-base sm:text-lg">
            {readOnly
              ? isPendingReceive
                ? "Receive inventory"
                : "Request Details"
              : "Review & receive inventory request"}
          </DialogTitle>
          <DialogDescription className="text-xs sm:text-sm">
            {readOnly
              ? isPendingReceive
                ? usesWarehouseOps
                  ? "This request is approved. Complete warehouse receiving and putaway below, or close and finish later from Pending receive."
                  : "This request is approved. Add the remaining quantity to client inventory below."
                : "Read-only view of this inventory request and how it was processed."
              : "Approve or reject this request. After approval you can receive stock in this same dialog."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Request Details */}
          <div className="grid gap-4 py-4">
            {readOnly && (
              <div className="rounded-lg border bg-muted/30 p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Label className="text-xs uppercase text-muted-foreground">Status</Label>
                  <Badge
                    variant="outline"
                    className={
                      adminInboundRequestDisplayStatus(request) === "pending_receive"
                        ? "border-amber-500/50 bg-amber-50 text-amber-800"
                        : undefined
                    }
                  >
                    {adminInboundRequestStatusLabel(adminInboundRequestDisplayStatus(request))}
                  </Badge>
                </div>
                {request.status === "approved" && (
                  <div className="mt-2 grid gap-1 text-sm">
                    <p>
                      <span className="text-muted-foreground">Received / requested:</span>{" "}
                      <span className="font-medium tabular-nums">
                        {displayReceivedQty}/{displayRequestedQty}
                      </span>
                    </p>
                    {request.receivingDate && (
                      <p>
                        <span className="text-muted-foreground">Receiving date:</span>{" "}
                        {formatDate(request.receivingDate)}
                      </p>
                    )}
                    {request.approvedAt && (
                      <p>
                        <span className="text-muted-foreground">Approved:</span> {formatDate(request.approvedAt)}
                      </p>
                    )}
                    {request.closeReason ? (
                      <p>
                        <span className="text-muted-foreground">Close reason:</span>{" "}
                        {request.closeReason}
                      </p>
                    ) : null}
                    {request.closeRemarks?.trim() ? (
                      <p>
                        <span className="text-muted-foreground">Close remarks:</span>{" "}
                        <span className="whitespace-pre-wrap break-words">
                          {request.closeRemarks.trim()}
                        </span>
                      </p>
                    ) : null}
                  </div>
                )}
                {request.status === "rejected" && (request.rejectionReason || request.remarks) && (
                  <div className="mt-2">
                    <p className="text-muted-foreground text-xs uppercase">Rejection reason</p>
                    <p className="mt-1 whitespace-pre-wrap break-words">
                      {request.rejectionReason || request.remarks}
                    </p>
                  </div>
                )}
                {request.status === "rejected" &&
                  Array.isArray(request.rejectionEvidenceUrls) &&
                  request.rejectionEvidenceUrls.length > 0 && (
                    <div className="mt-3">
                      <p className="text-muted-foreground text-xs uppercase">Rejection evidence</p>
                      <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {request.rejectionEvidenceUrls.map((url, index) => (
                          <a
                            key={`reject-evidence-${index}`}
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            <img
                              src={url}
                              alt={`Rejection evidence ${index + 1}`}
                              className="h-24 w-full rounded-md border object-cover"
                            />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}
                {request.status === "cancelled" && (request as any).cancellationReason && (
                  <div className="mt-2">
                    <p className="text-muted-foreground text-xs uppercase">Cancellation reason</p>
                    <p className="mt-1 whitespace-pre-wrap break-words">
                      {(request as any).cancellationReason}
                    </p>
                  </div>
                )}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              <div className="min-w-0">
                <Label>Type</Label>
                <p className="text-sm font-medium capitalize break-words">{request.inventoryType}</p>
              </div>
              <div className="min-w-0">
                <Label>Requested Quantity</Label>
                <p className="text-sm font-medium tabular-nums">{requestedQty}</p>
              </div>
            </div>
            <div className="min-w-0">
              <Label>Requested Product Name</Label>
              <p className="break-words text-sm font-medium">{request.productName}</p>
            </div>
            <div>
              <Label>Requested Date</Label>
              <p className="text-sm font-medium">{formatDate(request.requestedAt)}</p>
            </div>
            <div>
              <Label>Add Date (User Submitted)</Label>
              <p className="text-sm font-medium">{formatDate(request.addDate)}</p>
            </div>
            {(request as any).remarks && (request as any).remarks.trim() && (
              <div>
                <Label>User Remarks</Label>
                <div className="p-3 bg-gray-50 border rounded-lg mt-1">
                  <p className="text-sm whitespace-pre-wrap break-words">
                    {(request as any).remarks}
                  </p>
                </div>
              </div>
            )}
            {uploadedImageUrls.length > 0 && (
              <div>
                <Label>Product Pictures</Label>
                <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {uploadedImageUrls.map((url, index) => (
                    <img
                      key={`request-img-${index}`}
                      src={url}
                      alt={`Requested inventory ${index + 1}`}
                      className="h-24 w-full rounded-md border object-cover"
                    />
                  ))}
                </div>
              </div>
            )}
            {(request as any).sku && (
              <div>
                <Label>SKU</Label>
                <p className="text-sm font-medium">{(request as any).sku}</p>
              </div>
            )}
          </div>

          {!readOnly && (
          <>
          {/* Action Buttons */}
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              variant="outline"
              onClick={() => setAction("approve")}
              className="min-h-[44px] flex-1 sm:min-h-9"
            >
              <Check className="mr-2 h-4 w-4" />
              Approve
            </Button>
            <Button
              variant="outline"
              onClick={() => setAction("reject")}
              className="min-h-[44px] flex-1 sm:min-h-9"
            >
              <X className="mr-2 h-4 w-4" />
              Reject
            </Button>
          </div>

          {/* Approve Form */}
          {action === "approve" && (
            <div className="space-y-4 border-t pt-4">
              <h3 className="font-semibold">Approve Request</h3>
              
              {/* Show restock indicator */}
              {(request as any).productSubType === "restock" && (
                <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg mb-4">
                  <p className="text-sm font-medium text-blue-900">Restock Request</p>
                  <p className="text-xs text-blue-700 mt-1">
                    This will add quantity to the existing product: <strong>{request.productName}</strong>
                  </p>
                </div>
              )}
              
              {/* Editable Product Name - Hide for restock */}
              {(request as any).productSubType !== "restock" && (
                <div>
                  <Label>Product Name *</Label>
                  <Input
                    value={editedProductName}
                    onChange={(e) => setEditedProductName(e.target.value)}
                    placeholder="Enter product name"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    Original: {request.productName}
                  </p>
                </div>
              )}
              
              {/* Show product name as read-only for restock */}
              {(request as any).productSubType === "restock" && (
                <div>
                  <Label>Product Name</Label>
                  <Input
                    value={request.productName}
                    readOnly
                    className="bg-muted"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    Restock request - Product name cannot be changed
                  </p>
                </div>
              )}

              {/* Editable SKU - Only for product type */}
              {request.inventoryType === "product" && (
                <div>
                  <Label>SKU (optional)</Label>
                  <Input
                    value={editedSku}
                    onChange={(e) => setEditedSku(e.target.value)}
                    placeholder="Leave blank — client can add later from Inventory"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    Original: {(request as any).sku || "N/A"}
                  </p>
                </div>
              )}

              {/* Editable Quantity */}
              <div>
                <Label>Received Quantity *</Label>
                <Input
                  type="number"
                  min="1"
                  value={editedQuantity}
                  onChange={(e) => setEditedQuantity(parseInt(e.target.value) || 0)}
                  placeholder="Enter received quantity"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Requested: {requestedQty} | Difference: {editedQuantity - requestedQty}
                </p>
              </div>

              {request.inventoryType === "product" && usesWarehouseOps && (
                <div className="space-y-2">
                  <Label>Receive workflow *</Label>
                  <Select
                    value={inboundReceiveMode}
                    onValueChange={(value: "normal" | "partial") => setInboundReceiveMode(value)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="normal">
                        Normal (default) — closes after receive &amp; putaway
                      </SelectItem>
                      <SelectItem value="partial">
                        Partial — stays open until closed manually
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">
                    {inboundReceiveMode === "partial"
                      ? "Multi-lot receive & putaway. Request stays open so more lots can arrive; admin closes it when done."
                      : "Single receive & putaway. Request closes automatically after putaway. SKU is optional — client can add it once later from Inventory."}
                  </p>
                </div>
              )}

              <div>
                <Label>Receiving Date</Label>
                <DatePicker date={receivingDate} setDate={(date) => date && setReceivingDate(date)} />
              </div>
              <div>
                <Label>Status</Label>
                <Select value={status} onValueChange={(value: "In Stock" | "Out of Stock") => setStatus(value)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="In Stock">In Stock</SelectItem>
                    <SelectItem value="Out of Stock">Out of Stock</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Admin Remarks (Optional)</Label>
                <Textarea
                  placeholder="Enter remarks (e.g., 10 units damaged, received 90 instead of 100)..."
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                />
              </div>
              
              {/* Image Upload */}
              <div>
                <Label>Upload Inventory Pictures (Optional)</Label>
                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <Input
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={handleImageSelect}
                      className="flex-1"
                      disabled={isUploadingImage}
                    />
                  </div>
                  
                  {/* Display uploaded images */}
                  {uploadedImageUrls.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {uploadedImageUrls.map((url, index) => (
                        <div key={`uploaded-${index}`} className="relative border rounded-lg p-2">
                          <img
                            src={url}
                            alt={`Inventory ${index + 1}`}
                            className="max-w-full h-auto max-h-32 rounded"
                          />
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            className="absolute top-1 right-1 h-6 w-6 p-0"
                            onClick={() => handleRemoveImage(index, true)}
                            disabled={isUploadingImage}
                          >
                            <X className="h-3 w-3" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                  
                  {/* Display selected images (not yet uploaded) */}
                  {imagePreviews.length > 0 && (
                    <div className="space-y-2">
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {imagePreviews.map((preview, index) => (
                          <div key={`preview-${index}`} className="relative border rounded-lg p-2">
                            <img
                              src={preview.preview}
                              alt={`Preview ${index + 1}`}
                              className="max-w-full h-auto max-h-32 rounded"
                            />
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              className="absolute top-1 right-1 h-6 w-6 p-0"
                              onClick={() => handleRemoveImage(index, false)}
                              disabled={isUploadingImage}
                            >
                              <X className="h-3 w-3" />
                            </Button>
                          </div>
                        ))}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {imagePreviews.length} image(s) will be uploaded when you confirm approval.
                      </div>
                    </div>
                  )}
                  
                  {isUploadingImage && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Uploading images...
                    </div>
                  )}
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Upload pictures of the received inventory. Images will be shown in remarks. You can upload multiple images.
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button
                  onClick={handleApproveClick}
                  disabled={
                    isProcessing ||
                    editedQuantity <= 0 ||
                    !editedProductName.trim()
                  }
                  className="min-h-[44px] flex-1 sm:min-h-9"
                >
                  {isProcessing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {request.inventoryType === "product" && usesWarehouseOps
                    ? inboundReceiveMode === "partial"
                      ? "Approve for partial receive"
                      : "Approve for warehouse receive"
                    : "Confirm Approval"}
                </Button>
                <Button
                  variant="outline"
                  className="min-h-[44px] sm:min-h-9"
                  onClick={() => setAction(null)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {/* Reject Form */}
          {action === "reject" && (
            <div className="space-y-4 border-t pt-4">
              <h3 className="font-semibold">Reject Request</h3>
              <div>
                <Label>Rejection Reason (optional)</Label>
                <Textarea
                  placeholder="Enter reason for rejection..."
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                />
              </div>
              <div>
                <Label>Rejection Evidence (optional)</Label>
                <div className="space-y-2">
                  <Input
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={handleRejectEvidenceSelect}
                    disabled={isUploadingRejectionEvidence || isProcessing}
                  />
                  {rejectionEvidenceUrls.length > 0 && (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {rejectionEvidenceUrls.map((url, index) => (
                        <div key={`reject-uploaded-${index}`} className="relative border rounded-lg p-2">
                          <img
                            src={url}
                            alt={`Evidence ${index + 1}`}
                            className="max-h-32 max-w-full rounded"
                          />
                <Button
                            type="button"
                  variant="destructive"
                            size="sm"
                            className="absolute top-1 right-1 h-6 w-6 p-0"
                            onClick={() =>
                              setRejectionEvidenceUrls((prev) => prev.filter((_, i) => i !== index))
                            }
                            disabled={isUploadingRejectionEvidence || isProcessing}
                          >
                            <X className="h-3 w-3" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                  {rejectionEvidencePreviews.length > 0 && (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {rejectionEvidencePreviews.map((preview, index) => (
                        <div key={`reject-preview-${index}`} className="relative border rounded-lg p-2">
                          <img
                            src={preview.preview}
                            alt={`Evidence preview ${index + 1}`}
                            className="max-h-32 max-w-full rounded"
                          />
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            className="absolute top-1 right-1 h-6 w-6 p-0"
                            onClick={() => {
                              setRejectionEvidenceFiles((prev) => prev.filter((_, i) => i !== index));
                              setRejectionEvidencePreviews((prev) => prev.filter((_, i) => i !== index));
                            }}
                            disabled={isUploadingRejectionEvidence || isProcessing}
                          >
                            <X className="h-3 w-3" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                  {isUploadingRejectionEvidence && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Uploading evidence...
                    </div>
                  )}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Optional photos the client can see with the rejection.
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button
                  variant="destructive"
                  onClick={() => void handleRejectClick()}
                  disabled={isProcessing || isUploadingRejectionEvidence}
                  className="min-h-[44px] flex-1 sm:min-h-9"
                >
                  {(isProcessing || isUploadingRejectionEvidence) && (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  )}
                  Confirm Rejection
                </Button>
                <Button
                  variant="outline"
                  className="min-h-[44px] sm:min-h-9"
                  onClick={() => setAction(null)}
                  disabled={isProcessing || isUploadingRejectionEvidence}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
          </>
          )}

          {readOnly && (
            <div className="space-y-4 border-t pt-4">
              {usesWarehouseOps ? (
                <AdminWarehouseActionsPanel
                  mode="inbound"
                  clientUserId={clientUserId}
                  clientDisplayName={clientDisplayName}
                  request={request}
                  onComplete={onReceiveComplete ?? onClose}
                />
              ) : (
                <AdminLegacyInboundFulfillPanel
                  clientUserId={clientUserId}
                  request={request}
                  onComplete={onReceiveComplete ?? onClose}
                />
              )}
              <div className="flex justify-end">
                <Button type="button" variant="outline" onClick={onClose}>
                  Close
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

