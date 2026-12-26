"use client";

import { useState, useMemo, useEffect, useRef } from "react";
import type { ProductReturn, UserProfile, InventoryItem } from "@/types";
import { useCollection } from "@/hooks/use-collection";
import { useAuth } from "@/hooks/use-auth";
import {
  compareQueueSortKeys,
  isProductReturnActionable,
  queueSortKey,
} from "@/lib/user-request-queue-sort";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { db } from "@/lib/firebase";
import {
  doc,
  updateDoc,
  addDoc,
  collection,
  Timestamp,
  runTransaction,
  query,
  where,
  getDocs,
} from "firebase/firestore";
import { format } from "date-fns";
import { cn } from "@/lib/utils";

/** Firestore rejects `undefined`; returns may omit SKU (e.g. new product without SKU). */
function resolveReturnSku(returnItem: Pick<ProductReturn, "sku" | "newProductSku">): string {
  return String(returnItem.sku ?? returnItem.newProductSku ?? "").trim();
}

function buildInventoryCreatePayload(input: {
  productName: string;
  quantity: number;
  now: Timestamp;
  returnSummary: string;
  sku: string;
}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    productName: input.productName,
    quantity: input.quantity,
    dateAdded: input.now,
    receivingDate: input.now,
    status: "In Stock",
    inventoryType: "product",
    remarks: input.returnSummary,
    createdAt: input.now,
    updatedAt: input.now,
  };
  if (input.sku) {
    payload.sku = input.sku;
  }
  return payload;
}
import {
  Eye,
  Check,
  X,
  Loader2,
  Package,
  Truck,
  Plus,
  XCircle,
  CheckCircle,
  Clock,
  FileStack,
  DollarSign,
  Boxes,
  Layers,
  Warehouse,
} from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { generateInvoicePDF } from "@/lib/invoice-generator";
import { applyClientInvoiceLifecycleFields } from "@/lib/client-invoice-lifecycle";
import { ProductReturnRequestForm } from "@/components/dashboard/product-return-request-form";
import {
  useAllProductReturns,
  getReturnOwnerId,
  type AdminProductReturn,
} from "@/hooks/use-all-product-returns";
import { formatUserDisplayName } from "@/lib/format-user-display";
import { getProductReturnImageUrls } from "@/lib/product-return-images";
import {
  countedReturnUnits,
  normalizeReturnArrivals,
  summarizeReturnArrivals,
} from "@/lib/product-return-arrivals";
import { ProductReturnAdminReceiveWorkflow } from "@/components/admin/product-return-admin-receive-workflow";
import {
  ProductReturnPutawayFields,
  type ReturnPutawayValue,
} from "@/components/admin/product-return-putaway-fields";
import { ProductReturnArrivalsTimeline } from "@/components/product-returns/product-return-arrivals-timeline";
import { PagedRows } from "@/components/product-returns/paged-rows";
import { hasRole } from "@/lib/permissions";
import { Search } from "lucide-react";

function formatDate(date: ProductReturn["createdAt"]) {
  if (!date) return "N/A";
  if (typeof date === 'string') {
    return format(new Date(date), "PPP");
  }
  if (date && typeof date === 'object' && 'seconds' in date) {
    return format(new Date(date.seconds * 1000), "PPP");
  }
  return "N/A";
}

function getStatusBadge(status: ProductReturn["status"]) {
  const base = "flex items-center gap-1.5 w-fit rounded-md text-xs font-medium";
  switch (status) {
    case "pending":
      return <Badge variant="outline" className={`${base} border-amber-300 text-amber-700 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-700 dark:text-amber-300`}><Clock className="h-3 w-3" />Pending</Badge>;
    case "approved":
      return <Badge variant="default" className={`${base} bg-blue-500 hover:bg-blue-600`}><CheckCircle className="h-3 w-3" />Approved</Badge>;
    case "in_progress":
      return <Badge variant="default" className={`${base} bg-blue-500 hover:bg-blue-600`}><Package className="h-3 w-3" />In Progress</Badge>;
    case "closed":
      return <Badge variant="default" className={`${base} bg-green-600 hover:bg-green-700`}><CheckCircle className="h-3 w-3" />Closed</Badge>;
    case "cancelled":
      return <Badge variant="destructive" className={base}><XCircle className="h-3 w-3" />Cancelled</Badge>;
    default:
      return <Badge variant="outline" className={base}>{status}</Badge>;
  }
}

interface ProductReturnsManagementProps {
  managedUsers: UserProfile[];
  filterUserId?: string | null;
  initialReturnId?: string;
  /** User Requests page: pin pending/approved/in-progress to top until closed. */
  pinActionableToTop?: boolean;
}

export function ProductReturnsManagement({
  managedUsers,
  filterUserId,
  initialReturnId,
  pinActionableToTop = false,
}: ProductReturnsManagementProps) {
  const { toast } = useToast();
  const { userProfile: adminProfile, user: authUser } = useAuth();
  const [selectedReturn, setSelectedReturn] = useState<ProductReturn | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const [detailsTab, setDetailsTab] = useState("details");
  const [isCloseDialogOpen, setIsCloseDialogOpen] = useState(false);
  const [closePutaway, setClosePutaway] = useState<ReturnPutawayValue | null>(null);
  const handleClosePutawayChange = useMemo(() => {
    return (value: ReturnPutawayValue) => setClosePutaway(value);
  }, []);
  const [isRejectDialogOpen, setIsRejectDialogOpen] = useState(false);
  const [isShipDialogOpen, setIsShipDialogOpen] = useState(false);
  const [addReturnDialogOpen, setAddReturnDialogOpen] = useState(false);
  const [behalfUser, setBehalfUser] = useState<UserProfile | null>(null);
  const [behalfUserSearch, setBehalfUserSearch] = useState("");
  const [clientFilter, setClientFilter] = useState<string>(filterUserId || "all");
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    if (filterUserId) setClientFilter(filterUserId);
  }, [filterUserId]);

  const [rejectReason, setRejectReason] = useState<string>("");
  const [shipQuantity, setShipQuantity] = useState<string>("");
  const [shipTo, setShipTo] = useState<string>("");
  const [shipNotes, setShipNotes] = useState<string>("");
  const [generateInvoiceOnClose, setGenerateInvoiceOnClose] = useState(true);
  const [generateInvoiceOnShip, setGenerateInvoiceOnShip] = useState(false);

  // Pricing form state
  const [returnFee, setReturnFee] = useState<string>("");
  const [packingFee, setPackingFee] = useState<string>("");
  const [boxQuantity, setBoxQuantity] = useState<string>("");
  const [boxPricePerUnit, setBoxPricePerUnit] = useState<string>("");
  const [palletFee, setPalletFee] = useState<string>("");
  const [palletQuantity, setPalletQuantity] = useState<string>("");
  const [palletPricePerUnit, setPalletPricePerUnit] = useState<string>("");
  const [fulfilmentFee, setFulfilmentFee] = useState<string>("");
  const [fulfilmentQuantity, setFulfilmentQuantity] = useState<string>("");
  const [fulfilmentPricePerUnit, setFulfilmentPricePerUnit] = useState<string>("");
  // Used in "Ship Products" dialog (admin enters total shipping cost for that shipment)
  const [shippingFee, setShippingFee] = useState<string>("");
  // Used in "Ship Products" dialog (admin enters per-unit shipping price; total is auto-calculated)
  const [shipShippingUnitPrice, setShipShippingUnitPrice] = useState<string>("");
  // Used in "Close Return Request" dialog (admin enters per-unit shipping price; total uses remaining qty)
  const [closeShippingUnitPrice, setCloseShippingUnitPrice] = useState<string>("");

  const { data: allReturns, loading, error, refetch: refetchReturns, patchReturn } = useAllProductReturns();

  // Partner list is a one-shot Admin SDK read (no listener): refresh once whenever the
  // details / "submit for user" dialogs close so new or updated returns appear right away.
  const returnsDialogsOpen = isDetailsOpen || addReturnDialogOpen;
  const prevReturnsDialogsOpenRef = useRef(returnsDialogsOpen);
  useEffect(() => {
    if (prevReturnsDialogsOpenRef.current && !returnsDialogsOpen) {
      refetchReturns();
    }
    prevReturnsDialogsOpenRef.current = returnsDialogsOpen;
  }, [returnsDialogsOpen, refetchReturns]);

  const managedUserIds = useMemo(
    () => new Set(managedUsers.map((u) => u.uid).filter(Boolean)),
    [managedUsers]
  );

  const selectableClients = useMemo(
    () =>
      managedUsers
        .filter((u) => {
          if (hasRole(u, "admin")) return false;
          const isApproved = u.status === "approved" || !u.status;
          return isApproved && u.status !== "deleted";
        })
        .sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [managedUsers]
  );

  const getClientProfile = (ownerId: string) =>
    managedUsers.find((u) => u.uid === ownerId);

  const { data: behalfInventory } = useCollection<InventoryItem>(
    behalfUser?.uid ? `users/${behalfUser.uid}/inventory` : ""
  );

  const returns = useMemo(() => {
    let list = allReturns.filter((r) => managedUserIds.has(r.ownerUserId));
    if (clientFilter !== "all") {
      list = list.filter((r) => r.ownerUserId === clientFilter);
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter((r) => {
        const client = getClientProfile(r.ownerUserId);
        const product = (r.productName || r.newProductName || "").toLowerCase();
        return (
          product.includes(q) ||
          client?.name?.toLowerCase().includes(q) ||
          client?.email?.toLowerCase().includes(q) ||
          client?.clientId?.toLowerCase().includes(q)
        );
      });
    }
    return list;
  }, [allReturns, managedUserIds, clientFilter, searchQuery, managedUsers]);

  useEffect(() => {
    if (!selectedReturn?.id) return;
    const ownerId = getReturnOwnerId(selectedReturn);
    const fresh = returns.find((r) => r.id === selectedReturn.id && getReturnOwnerId(r) === ownerId);
    if (fresh && fresh !== selectedReturn) setSelectedReturn(fresh);
  }, [returns, selectedReturn]);

  const [didAutoOpen, setDidAutoOpen] = useState(false);
  useEffect(() => {
    if (didAutoOpen) return;
    if (!initialReturnId) return;
    if (!returns || returns.length === 0) return;
    const match = returns.find((r: any) => r.id === initialReturnId);
    if (match) {
      setSelectedReturn(match);
      setIsDetailsOpen(true);
      setDidAutoOpen(true);
    }
  }, [didAutoOpen, initialReturnId, returns]);

  const filteredReturns = useMemo(() => {
    let filtered = statusFilter === "all" ? returns : returns.filter((r) => r.status === statusFilter);
    
    filtered = [...filtered].sort((a, b) => {
      if (!pinActionableToTop) {
        const getDate = (returnItem: ProductReturn) => {
          if (returnItem.createdAt) {
            if (typeof returnItem.createdAt === "string") {
              return new Date(returnItem.createdAt).getTime();
            }
            if (
              returnItem.createdAt &&
              typeof returnItem.createdAt === "object" &&
              "seconds" in returnItem.createdAt
            ) {
              return (returnItem.createdAt as { seconds: number }).seconds * 1000;
            }
          }
          return 0;
        };
        return getDate(b) - getDate(a);
      }
      const key = (returnItem: ProductReturn) =>
        queueSortKey({
          actionable: isProductReturnActionable(returnItem),
          actionDate: returnItem.approvedAt,
          requestDate: returnItem.createdAt,
        });
      return compareQueueSortKeys(key(a), key(b));
    });
    
    return filtered;
  }, [returns, statusFilter, pinActionableToTop]);

  // Pagination
  const totalPages = Math.ceil(filteredReturns.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = startIndex + itemsPerPage;
  const paginatedReturns = filteredReturns.slice(startIndex, endIndex);

  // Reset to page 1 when filter changes
  useEffect(() => {
    setCurrentPage(1);
  }, [statusFilter, clientFilter, searchQuery]);

  const pendingCount = returns.filter((r) => r.status === "pending").length;
  const inProgressCount = returns.filter((r) => r.status === "in_progress").length;
  const closedCount = returns.filter((r) => r.status === "closed").length;
  const totalCount = returns.length;

  const handleApprove = async (returnItem: AdminProductReturn) => {
    const ownerId = getReturnOwnerId(returnItem);
    if (!ownerId || !adminProfile) return;

    setIsProcessing(true);
    try {
      const returnRef = doc(db, `users/${ownerId}/productReturns`, returnItem.id);
      const now = Timestamp.now();

      await updateDoc(returnRef, {
        status: "approved",
        approvedAt: now,
        approvedBy: adminProfile.uid,
        updatedAt: now,
      });

      // Initialize receiving log if it doesn't exist
      if (!returnItem.receivingLog) {
        await updateDoc(returnRef, {
          receivingLog: [],
        });
      }

      toast({
        title: "Success",
        description: "Return request approved.",
      });
      if (returnItem.id) patchReturn(ownerId, returnItem.id, { status: "approved" });
      refetchReturns();
      setIsDetailsOpen(false);
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to approve return request.",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleReject = async () => {
    const ownerId = getReturnOwnerId(selectedReturn);
    if (!selectedReturn || !adminProfile || !ownerId) return;

    if (!rejectReason.trim()) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Please provide a reason for rejection.",
      });
      return;
    }

    setIsProcessing(true);
    try {
      const returnRef = doc(db, `users/${ownerId}/productReturns`, selectedReturn.id);
      const now = Timestamp.now();

      await updateDoc(returnRef, {
        status: "cancelled",
        adminRemarks: rejectReason,
        updatedAt: now,
      });

      toast({
        title: "Success",
        description: "Return request rejected.",
      });
      if (selectedReturn.id) patchReturn(ownerId, selectedReturn.id, { status: "cancelled" });
      refetchReturns();
      setIsDetailsOpen(false);
      setIsRejectDialogOpen(false);
      setRejectReason("");
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to reject return request.",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleShip = async () => {
    const ownerId = getReturnOwnerId(selectedReturn);
    const client = ownerId ? getClientProfile(ownerId) : undefined;
    if (!selectedReturn || !adminProfile || !ownerId) return;

    if (!shipTo || !shipTo.trim()) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Please enter a ship to destination.",
      });
      return;
    }

    const quantity = parseInt(shipQuantity);
    if (isNaN(quantity) || quantity <= 0) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Please enter a valid quantity to ship.",
      });
      return;
    }

    const currentShipped = selectedReturn.shippedQuantity || 0;
    const availableToShip = selectedReturn.receivedQuantity - currentShipped;

    if (quantity > availableToShip) {
      toast({
        variant: "destructive",
        title: "Error",
        description: `Cannot ship ${quantity} units. Only ${availableToShip} units available to ship.`,
      });
      return;
    }

    setIsProcessing(true);
    try {
      const now = Timestamp.now();
      const today = new Date();
      const newShippedQuantity = currentShipped + quantity;

      // Get current shipping log
      const currentShippingLog = selectedReturn.shippingLog || [];
      const newShippingLogEntry: any = {
        quantity: quantity,
        shippedAt: now,
        shippedBy: adminProfile.uid,
      };
      if (shipNotes && shipNotes.trim()) {
        newShippingLogEntry.notes = shipNotes;
      }

      let invoiceId: string | undefined;
      let invoiceNumber: string | undefined;

      // Use transaction for atomicity
      await runTransaction(db, async (transaction) => {
        const returnRef = doc(db, `users/${ownerId}/productReturns`, selectedReturn.id);

        // Generate invoice if requested
        if (generateInvoiceOnShip) {
          const invoiceNum = `INV-${format(today, 'yyyyMMdd')}-${Date.now().toString().slice(-8)}`;
          const orderNumber = `ORD-${format(today, 'yyyyMMdd')}-${Date.now().toString().slice(-4)}`;
          invoiceNumber = invoiceNum;

          // Calculate shipping cost (admin can provide unit price or total)
          const shippingCost = parseFloat(shippingFee) || 0;
          const unitPrice =
            quantity > 0
              ? (parseFloat(shipShippingUnitPrice) || (shippingCost / quantity) || 0)
              : 0;
          const invoiceItems: any[] = [
            {
              quantity: quantity,
              productName: `${selectedReturn.productName || selectedReturn.newProductName || "N/A"} (Return Shipment)`,
              sku: selectedReturn.sku || selectedReturn.newProductSku || '',
              shipDate: format(today, 'dd/MM/yyyy'),
              packaging: 'N/A',
              shipTo: shipTo || selectedReturn.additionalServices?.shippingAddress?.address || '',
              unitPrice: unitPrice,
              amount: shippingCost,
            },
          ];

          const invoiceData = applyClientInvoiceLifecycleFields({
            invoiceNumber: invoiceNum,
            date: format(today, 'dd/MM/yyyy'),
            orderNumber,
            soldTo: {
              name: client?.name ?? 'Unknown User',
              email: client?.email ?? '',
              phone: client?.phone ?? '',
              address: client?.address ?? '',
            },
            fbm: 'Product Return Shipment',
            items: invoiceItems,
            subtotal: shippingCost,
            grandTotal: shippingCost,
            status: 'pending' as const,
            createdAt: new Date(),
            userId: ownerId,
            type: "product_return_shipment",
            returnRequestId: selectedReturn.id,
          });

          const invoiceRef = doc(collection(db, `users/${ownerId}/invoices`));
          transaction.set(invoiceRef, invoiceData);
          invoiceId = invoiceRef.id;

          // Update return with shipping log including invoice info
          const shippingLogEntryWithInvoice: any = {
            quantity: newShippingLogEntry.quantity,
            shippedAt: newShippingLogEntry.shippedAt,
            shippedBy: newShippingLogEntry.shippedBy,
            invoiceId: invoiceRef.id,
            invoiceNumber: invoiceNum,
            shippingUnitPrice: unitPrice,
            shippingTotal: shippingCost,
          };
          if (newShippingLogEntry.notes) {
            shippingLogEntryWithInvoice.notes = newShippingLogEntry.notes;
          }
          transaction.update(returnRef, {
            shippingLog: [...currentShippingLog, shippingLogEntryWithInvoice],
            shippedQuantity: newShippedQuantity,
            updatedAt: now,
          });
        } else {
          // Update return with shipping log without invoice
          transaction.update(returnRef, {
            shippingLog: [...currentShippingLog, newShippingLogEntry],
            shippedQuantity: newShippedQuantity,
            updatedAt: now,
          });
        }

        const productName =
          selectedReturn.productName || selectedReturn.newProductName || "Unknown Product";
        const shippingCost = parseFloat(shippingFee) || 0;
        const unitPrice =
          quantity > 0
            ? parseFloat(shipShippingUnitPrice) || shippingCost / quantity || 0
            : 0;
        const shippedRef = doc(collection(db, `users/${ownerId}/shipped`));
        transaction.set(shippedRef, {
          productName,
          date: Timestamp.fromDate(today),
          createdAt: now,
          shippedQty: quantity,
          boxesShipped: 1,
          unitsForPricing: quantity,
          packOf: 1,
          unitPrice,
          shipTo: shipTo.trim(),
          service: "Product Return Shipment",
          productType: "Standard",
          remarks: `Product Return - Request ID: ${selectedReturn.id}`,
          items: [
            {
              productId: selectedReturn.productId || "",
              productName,
              boxesShipped: 1,
              shippedQty: quantity,
              packOf: 1,
              unitPrice,
            },
          ],
          totalBoxes: 1,
          totalUnits: quantity,
          totalSkus: 1,
          returnRequestId: selectedReturn.id,
          returnDirectShip: true,
          source: "product_return",
        });
      });

      // Generate PDF after transaction if invoice was requested

      if (generateInvoiceOnShip && invoiceNumber) {
        const orderNumber = `ORD-${format(today, 'yyyyMMdd')}-${Date.now().toString().slice(-4)}`;
        const shippingCost = parseFloat(shippingFee) || 0;
        const unitPrice =
          quantity > 0
            ? (parseFloat(shipShippingUnitPrice) || (shippingCost / quantity) || 0)
            : 0;
        await generateInvoicePDF({
          invoiceNumber: invoiceNumber,
          date: format(today, 'dd/MM/yyyy'),
          orderNumber,
          soldTo: {
            name: client?.name || 'Unknown User',
            email: client?.email || '',
            phone: client?.phone || '',
            address: client?.address || '',
          },
          fbm: 'Product Return Shipment',
          items: [{
            quantity: quantity,
            productName: `${selectedReturn.productName || selectedReturn.newProductName || "N/A"} (Return Shipment)`,
            sku: selectedReturn.sku || selectedReturn.newProductSku || '',
            shipDate: format(today, 'dd/MM/yyyy'),
            packaging: 'N/A',
            shipTo: shipTo || selectedReturn.additionalServices?.shippingAddress?.address || '',
            unitPrice: unitPrice,
            amount: shippingCost,
          }],
          subtotal: shippingCost,
          grandTotal: shippingCost,
          status: 'pending' as const,
          type: 'product_return_shipment',
        });
      }

      toast({
        title: "Success",
        description: `Shipped ${quantity} units.${generateInvoiceOnShip && invoiceNumber ? ` Invoice ${invoiceNumber} generated.` : ''}`,
      });
      if (selectedReturn.id) {
        patchReturn(ownerId, selectedReturn.id, { shippedQuantity: newShippedQuantity });
      }
      refetchReturns();

      setShipQuantity("");
      setShipTo("");
      setShipNotes("");
      setShippingFee("");
      setShipShippingUnitPrice("");
      setCloseShippingUnitPrice("");
      setGenerateInvoiceOnShip(false);
      setIsShipDialogOpen(false);
    } catch (error: any) {
      console.error("Error shipping products:", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to ship products.",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCloseRequest = async () => {
    const ownerId = getReturnOwnerId(selectedReturn);
    const client = ownerId ? getClientProfile(ownerId) : undefined;
    if (!selectedReturn || !adminProfile || !ownerId) return;

    // Validate pricing
    const returnFeeNum = parseFloat(returnFee);
    if (isNaN(returnFeeNum) || returnFeeNum < 0) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Please enter a valid return handling fee.",
      });
      return;
    }

    if (selectedReturn.receivedQuantity <= 0) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Cannot close request with zero good received quantity.",
      });
      return;
    }

    const damagedTotal =
      selectedReturn.receivedDamagedQuantity ??
      summarizeReturnArrivals(normalizeReturnArrivals(selectedReturn.returnArrivals)).damagedTotal;
    const willCreditInventory =
      !selectedReturn.additionalServices?.shipToAddress ||
      Math.max(0, selectedReturn.receivedQuantity - (selectedReturn.shippedQuantity || 0)) > 0;

    if (willCreditInventory && !closePutaway?.goodReady) {
      toast({
        variant: "destructive",
        title: "Putaway required",
        description: "Select a warehouse and a storage bin for good stock before closing.",
      });
      return;
    }

    if (damagedTotal > 0 && !closePutaway?.damagedReady) {
      toast({
        variant: "destructive",
        title: "Damaged bin required",
        description: "Select a quarantine bin when damaged qty is greater than zero.",
      });
      return;
    }

    setIsProcessing(true);
    try {
      const now = Timestamp.now();
      const today = new Date();

      const shippedQtyCurrent = selectedReturn.shippedQuantity || 0;
      const remainingToShipOnClose = Math.max(0, selectedReturn.receivedQuantity - shippedQtyCurrent);

      // Calculate pricing
      const returnHandlingTotal = returnFeeNum * selectedReturn.receivedQuantity;
      const packingFeeNum = parseFloat(packingFee) || 0;
      const palletFeeNum = parseFloat(palletFee) || 0;
      const fulfilmentQtyNum = parseFloat(fulfilmentQuantity) || 0;
      const fulfilmentUnitPriceNum = parseFloat(fulfilmentPricePerUnit) || 0;
      const fulfilmentFeeNum = fulfilmentQtyNum * fulfilmentUnitPriceNum;
      const shippingUnitPriceNum = parseFloat(closeShippingUnitPrice) || 0;
      const shouldShipOnClose = !!selectedReturn.additionalServices?.shipToAddress;
      const shippingFeeNum = shouldShipOnClose ? (remainingToShipOnClose * shippingUnitPriceNum) : 0;
      const servicesTotal = packingFeeNum + palletFeeNum + fulfilmentFeeNum + shippingFeeNum;
      const grandTotal = returnHandlingTotal + servicesTotal;

      // Build pricing object without undefined values (Firestore doesn't allow undefined)
      const pricing: any = {
        returnFee: returnFeeNum,
        total: grandTotal,
      };
      
      if (packingFeeNum > 0) {
        pricing.packingFee = packingFeeNum;
      }
      
      if (palletFeeNum > 0) {
        pricing.palletFee = palletFeeNum;
      }

      if (fulfilmentFeeNum > 0) {
        pricing.fulfilmentFee = fulfilmentFeeNum;
        pricing.fulfilmentQuantity = fulfilmentQtyNum;
        pricing.fulfilmentUnitPrice = fulfilmentUnitPriceNum;
      }
      
      if (shippingFeeNum > 0) {
        pricing.shippingFee = shippingFeeNum;
      }

      // Declare invoiceNumber outside transaction so it's accessible after
      let invoiceNumber: string | undefined;

      await runTransaction(db, async (transaction) => {
        const returnRef = doc(db, `users/${ownerId}/productReturns`, selectedReturn.id);
        const returnSnap = await transaction.get(returnRef);
        const latestReturn: any = returnSnap.exists() ? returnSnap.data() : selectedReturn;
        
        // Calculate values needed for transaction
        const productName = selectedReturn.productName || selectedReturn.newProductName || "Unknown Product";
        const sku = resolveReturnSku(selectedReturn);
        const shippedQty = latestReturn?.shippedQuantity || 0;
        const currentShippingLog = latestReturn?.shippingLog || selectedReturn.shippingLog || [];
        const remainingQuantity = Math.max(0, selectedReturn.receivedQuantity - shippedQty);
        const closedAtLabel = format(today, "dd/MM/yyyy HH:mm");
        const closedByLabel =
          adminProfile.name ||
          adminProfile.email ||
          adminProfile.uid ||
          "Admin";
        const requestedByLabel =
          client?.name ||
          client?.email ||
          client?.uid ||
          "User";
        const returnReason = (latestReturn?.userRemarks || selectedReturn.userRemarks || "").trim();
        const returnTypeLabel = selectedReturn.type === "existing" ? "Existing Product Return" : "New Product Return";
        const arrivalSummary = summarizeReturnArrivals(
          normalizeReturnArrivals(latestReturn?.returnArrivals ?? selectedReturn.returnArrivals)
        );
        const goodBin = closePutaway?.goodBinPath.trim() || "";
        const damagedBin = closePutaway?.damagedBinPath.trim() || "";
        const closeWarehouse = closePutaway?.warehouseLabel.trim() || "";
        const closeLot = closePutaway?.lot.trim() || "";
        const closeExpiry = closePutaway?.expiry.trim() || "";
        const returnSummaryParts = [
          `[Return Completed] ID: ${selectedReturn.id}`,
          `Type: ${returnTypeLabel}`,
          `Product: ${productName}`,
          `SKU: ${sku || "N/A"}`,
          `Requested Qty: ${selectedReturn.requestedQuantity || 0}`,
          `Received Good Qty: ${selectedReturn.receivedGoodQuantity ?? selectedReturn.receivedQuantity ?? 0}`,
          `Received Damaged Qty: ${selectedReturn.receivedDamagedQuantity ?? arrivalSummary.damagedTotal ?? 0}`,
          `Already Shipped: ${shippedQty || 0}`,
          `Added To Inventory: ${remainingQuantity}`,
          closeWarehouse ? `Warehouse: ${closeWarehouse}` : null,
          goodBin ? `Good Bin: ${goodBin}` : null,
          damagedBin && (selectedReturn.receivedDamagedQuantity ?? arrivalSummary.damagedTotal) > 0
            ? `Damaged Bin: ${damagedBin}`
            : null,
          closeLot ? `Lot: ${closeLot}` : null,
          closeExpiry ? `Expiry: ${closeExpiry}` : null,
          `Requested By: ${requestedByLabel}`,
          `Closed By: ${closedByLabel}`,
          `Closed At: ${closedAtLabel}`,
          `Return Reason: ${returnReason || "N/A"}`,
        ].filter(Boolean) as string[];
        const returnSummary = returnSummaryParts.join(" | ");
        const shipToAddress = (() => {
          const shippingAddress = selectedReturn.additionalServices?.shippingAddress;
          if (!shippingAddress) return "";
          return `${shippingAddress.address}, ${shippingAddress.city || ''} ${shippingAddress.state || ''} ${shippingAddress.zipCode || ''}, ${shippingAddress.country || ''}`.trim();
        })();

        // STEP 1: Perform ALL reads first (required by Firestore)
        let inventoryDoc: any = null;
        let inventoryRef: any = null;

        // Only add returned items to inventory if they are NOT being shipped back on close
        const willShipRemainingOnClose = !!selectedReturn.additionalServices?.shipToAddress && remainingQuantity > 0;
        
        if (!willShipRemainingOnClose && remainingQuantity > 0 && selectedReturn.type === "existing" && selectedReturn.productId) {
          // Read existing inventory if it exists
          inventoryRef = doc(db, `users/${ownerId}/inventory`, selectedReturn.productId);
          inventoryDoc = await transaction.get(inventoryRef);
        }

        // STEP 2: Now perform ALL writes
        // 1. Update return request
        const returnUpdate: any = {
          status: "closed",
          closedAt: now,
          closedBy: adminProfile.uid,
          pricing: pricing,
          updatedAt: now,
        };
        if (goodBin) returnUpdate.closeGoodBinPath = goodBin;
        if (damagedBin) returnUpdate.closeDamagedBinPath = damagedBin;
        if (closePutaway?.warehouseId) returnUpdate.closeWarehouseId = closePutaway.warehouseId;
        if (closeLot) returnUpdate.closeLot = closeLot;
        if (closeExpiry) returnUpdate.closeExpiry = closeExpiry;

        // If user selected ship-to-address, mark remaining items as shipped on close (append to shipping log)
        if (willShipRemainingOnClose) {
          const closeShipLogEntry: any = {
            quantity: remainingQuantity,
            shippedAt: now,
            shippedBy: adminProfile.uid,
            notes: "Shipped remaining items on close",
            shippingUnitPrice: shippingUnitPriceNum,
            shippingTotal: shippingFeeNum,
          };
          returnUpdate.shippingLog = [...currentShippingLog, closeShipLogEntry];
          returnUpdate.shippedQuantity = shippedQty + remainingQuantity; // should equal receivedQuantity
        }

        transaction.update(returnRef, returnUpdate);

        // 2. Update inventory with remaining quantity (received - shipped)
        // Only add to inventory if there's remaining quantity
        if (!willShipRemainingOnClose && remainingQuantity > 0) {
          if (selectedReturn.type === "existing" && selectedReturn.productId && inventoryDoc) {
            // Update existing inventory
            if (inventoryDoc.exists()) {
              const currentData = inventoryDoc.data();
              const currentQuantity = currentData.quantity || 0;
              const existingRemarks = (currentData.remarks || "").trim();
              const mergedRemarks = existingRemarks
                ? `${existingRemarks}\n\n${returnSummary}`
                : returnSummary;
              transaction.update(inventoryRef, {
                quantity: currentQuantity + remainingQuantity,
                status: "In Stock",
                remarks: mergedRemarks,
                updatedAt: now,
                ...(closeExpiry
                  ? { expiryDate: Timestamp.fromDate(new Date(`${closeExpiry}T12:00:00`)) }
                  : {}),
              });
              transaction.set(doc(collection(db, `users/${ownerId}/inboundReceiveLogs`)), {
                inventoryId: inventoryRef.id,
                productName,
                sku: sku || null,
                eventType: "restock",
                goodQty: remainingQuantity,
                damagedQty: selectedReturn.receivedDamagedQuantity ?? arrivalSummary.damagedTotal ?? 0,
                goodQtyBefore: currentQuantity,
                goodQtyAfter: currentQuantity + remainingQuantity,
                remarks: returnSummary,
                warehouseId: closePutaway?.warehouseId || null,
                binPath: goodBin || null,
                operatorId: adminProfile.uid,
                putawayAt: now,
                syncKey: `return_${selectedReturn.id}`,
              });
              transaction.update(returnRef, {
                inventoryCreditedQuantity: remainingQuantity,
              });
            } else {
              // Product not found, create new inventory item
              const newInventoryRef = doc(collection(db, `users/${ownerId}/inventory`));
              transaction.set(newInventoryRef, {
                ...buildInventoryCreatePayload({
                  productName,
                  quantity: remainingQuantity,
                  now,
                  returnSummary,
                  sku,
                }),
                ...(closeExpiry
                  ? { expiryDate: Timestamp.fromDate(new Date(`${closeExpiry}T12:00:00`)) }
                  : {}),
              });
              transaction.set(doc(collection(db, `users/${ownerId}/inboundReceiveLogs`)), {
                inventoryId: newInventoryRef.id,
                productName,
                sku: sku || null,
                eventType: "initial",
                goodQty: remainingQuantity,
                damagedQty: selectedReturn.receivedDamagedQuantity ?? arrivalSummary.damagedTotal ?? 0,
                goodQtyBefore: 0,
                goodQtyAfter: remainingQuantity,
                remarks: returnSummary,
                warehouseId: closePutaway?.warehouseId || null,
                binPath: goodBin || null,
                operatorId: adminProfile.uid,
                putawayAt: now,
                syncKey: `return_${selectedReturn.id}`,
              });
              transaction.update(returnRef, {
                productId: newInventoryRef.id,
                type: "existing",
                productName,
                ...(sku ? { sku } : {}),
                inventoryCreditedQuantity: remainingQuantity,
              });
            }
          } else {
            // Create new inventory item for new product return
            const newInventoryRef = doc(collection(db, `users/${ownerId}/inventory`));
            transaction.set(newInventoryRef, {
              ...buildInventoryCreatePayload({
                productName,
                quantity: remainingQuantity,
                now,
                returnSummary,
                sku,
              }),
              ...(closeExpiry
                ? { expiryDate: Timestamp.fromDate(new Date(`${closeExpiry}T12:00:00`)) }
                : {}),
            });
            transaction.set(doc(collection(db, `users/${ownerId}/inboundReceiveLogs`)), {
              inventoryId: newInventoryRef.id,
              productName,
              sku: sku || null,
              eventType: "initial",
              goodQty: remainingQuantity,
              damagedQty: selectedReturn.receivedDamagedQuantity ?? arrivalSummary.damagedTotal ?? 0,
              goodQtyBefore: 0,
              goodQtyAfter: remainingQuantity,
              remarks: returnSummary,
              warehouseId: closePutaway?.warehouseId || null,
              binPath: goodBin || null,
              operatorId: adminProfile.uid,
              putawayAt: now,
              syncKey: `return_${selectedReturn.id}`,
            });
            transaction.update(returnRef, {
              productId: newInventoryRef.id,
              type: "existing",
              productName,
              ...(sku ? { sku } : {}),
              inventoryCreditedQuantity: remainingQuantity,
            });
          }
        }

        // 3. Generate invoice if requested
        let invoiceRef: any = null;
        if (generateInvoiceOnClose) {
          invoiceNumber = `INV-${format(today, 'yyyyMMdd')}-${Date.now().toString().slice(-8)}`;
          const orderNumber = `ORD-${format(today, 'yyyyMMdd')}-${Date.now().toString().slice(-4)}`;

          const invoiceItems: any[] = [
            {
              quantity: selectedReturn.receivedQuantity,
              productName: `${productName} (Return Handling)`,
              sku,
              shipDate: format(today, 'dd/MM/yyyy'),
              packaging: 'N/A',
              shipTo: shipToAddress,
              unitPrice: returnFeeNum,
              amount: returnHandlingTotal,
            },
          ];

          if (packingFeeNum > 0) {
            const boxQty = parseFloat(boxQuantity) || 1;
            invoiceItems.push({
              quantity: boxQty,
              productName: `Packing Service`,
              shipDate: format(today, 'dd/MM/yyyy'),
              packaging: 'N/A',
              shipTo: '',
              unitPrice: boxQty > 0 ? packingFeeNum / boxQty : packingFeeNum,
              amount: packingFeeNum,
            });
          }

          if (palletFeeNum > 0) {
            const palletQty = parseFloat(palletQuantity) || 1;
            invoiceItems.push({
              quantity: palletQty,
              productName: `Palletizing Service`,
              shipDate: format(today, 'dd/MM/yyyy'),
              packaging: 'N/A',
              shipTo: '',
              unitPrice: palletQty > 0 ? palletFeeNum / palletQty : palletFeeNum,
              amount: palletFeeNum,
            });
          }

          if (fulfilmentFeeNum > 0) {
            invoiceItems.push({
              quantity: fulfilmentQtyNum,
              productName: `Fulfilment Fee`,
              shipDate: format(today, 'dd/MM/yyyy'),
              packaging: 'N/A',
              shipTo: '',
              unitPrice: fulfilmentUnitPriceNum,
              amount: fulfilmentFeeNum,
            });
          }

          if (shippingFeeNum > 0) {
            invoiceItems.push({
              quantity: remainingQuantity,
              productName: `${productName} (Return Shipment)`,
              sku,
              shipDate: format(today, 'dd/MM/yyyy'),
              packaging: 'N/A',
              shipTo: shipToAddress,
              unitPrice: shippingUnitPriceNum,
              amount: shippingFeeNum,
            });
          }

          const invoiceData = applyClientInvoiceLifecycleFields({
            invoiceNumber,
            date: format(today, 'dd/MM/yyyy'),
            orderNumber,
            soldTo: {
              name: client?.name ?? 'Unknown User',
              email: client?.email ?? '',
              phone: client?.phone ?? '',
              address: client?.address ?? '',
            },
            fbm: 'Product Return',
            items: invoiceItems,
            subtotal: grandTotal,
            grandTotal: grandTotal,
            status: 'pending' as const,
            createdAt: new Date(),
            userId: ownerId,
            type: "product_return",
            returnRequestId: selectedReturn.id,
          });

          invoiceRef = doc(collection(db, `users/${ownerId}/invoices`));
          transaction.set(invoiceRef, invoiceData);
        }

        // 4. Create shipped order for remaining quantity shipped on close (when ship-to-address is selected)
        if (willShipRemainingOnClose) {
          const shippedRef = doc(collection(db, `users/${ownerId}/shipped`));
          transaction.set(shippedRef, {
            productName: productName,
            date: Timestamp.fromDate(today),
            createdAt: now,
            shippedQty: remainingQuantity,
            boxesShipped: selectedReturn.additionalServices?.boxesCount || 1,
            unitsForPricing: remainingQuantity,
            packOf: 1,
            unitPrice: shippingUnitPriceNum,
            shipTo: shipToAddress,
            service: 'Product Return Shipment',
            productType: 'Standard',
            remarks: `Product Return - Request ID: ${selectedReturn.id}`,
            items: [{
              productId: selectedReturn.productId || '',
              productName: productName,
              boxesShipped: selectedReturn.additionalServices?.boxesCount || 1,
              shippedQty: remainingQuantity,
              packOf: 1,
              unitPrice: shippingUnitPriceNum,
            }],
            totalBoxes: selectedReturn.additionalServices?.boxesCount || 1,
            totalUnits: remainingQuantity,
            totalSkus: 1,
            returnRequestId: selectedReturn.id,
            returnDirectShip: true,
            source: "product_return",
          });
        }

        // Update return request with invoice info if invoice was created
        if (invoiceRef && invoiceNumber) {
          transaction.update(returnRef, {
            invoiceId: invoiceRef.id,
            invoiceNumber: invoiceNumber,
          });
        }
      });


      // Generate PDF invoice if requested
      if (generateInvoiceOnClose && invoiceNumber) {
        const orderNumber = `ORD-${format(today, 'yyyyMMdd')}-${Date.now().toString().slice(-4)}`;
        const shipToAddress = (() => {
          const shippingAddress = selectedReturn.additionalServices?.shippingAddress;
          if (!shippingAddress) return "";
          return `${shippingAddress.address}, ${shippingAddress.city || ''} ${shippingAddress.state || ''} ${shippingAddress.zipCode || ''}, ${shippingAddress.country || ''}`.trim();
        })();
        const invoiceItems: any[] = [
          {
            quantity: selectedReturn.receivedQuantity,
            productName: `${selectedReturn.productName || selectedReturn.newProductName || "N/A"} (Return Handling)`,
            sku: selectedReturn.sku || selectedReturn.newProductSku || '',
            shipDate: format(today, 'dd/MM/yyyy'),
            packaging: 'N/A',
            shipTo: shipToAddress,
            unitPrice: returnFeeNum,
            amount: returnHandlingTotal,
          },
        ];

        if (packingFeeNum > 0) {
          const boxQty = parseFloat(boxQuantity) || 1;
          invoiceItems.push({
            quantity: boxQty,
            productName: `Packing Service`,
            shipDate: format(today, 'dd/MM/yyyy'),
            packaging: 'N/A',
            shipTo: '',
            unitPrice: boxQty > 0 ? packingFeeNum / boxQty : packingFeeNum,
            amount: packingFeeNum,
          });
        }

        if (palletFeeNum > 0) {
          const palletQty = parseFloat(palletQuantity) || 1;
          invoiceItems.push({
            quantity: palletQty,
            productName: `Palletizing Service`,
            shipDate: format(today, 'dd/MM/yyyy'),
            packaging: 'N/A',
            shipTo: '',
            unitPrice: palletQty > 0 ? palletFeeNum / palletQty : palletFeeNum,
            amount: palletFeeNum,
          });
        }

        if (fulfilmentFeeNum > 0) {
          invoiceItems.push({
            quantity: fulfilmentQtyNum,
            productName: `Fulfilment Fee`,
            shipDate: format(today, 'dd/MM/yyyy'),
            packaging: 'N/A',
            shipTo: '',
            unitPrice: fulfilmentUnitPriceNum,
            amount: fulfilmentFeeNum,
          });
        }

        if (shippingFeeNum > 0) {
          invoiceItems.push({
            quantity: remainingToShipOnClose,
            productName: `${selectedReturn.productName || selectedReturn.newProductName || "N/A"} (Return Shipment)`,
            sku: selectedReturn.sku || selectedReturn.newProductSku || '',
            shipDate: format(today, 'dd/MM/yyyy'),
            packaging: 'N/A',
            shipTo: shipToAddress,
            unitPrice: shippingUnitPriceNum,
            amount: shippingFeeNum,
          });
        }

        const invoiceDataForPDF = {
          invoiceNumber,
          date: format(today, 'dd/MM/yyyy'),
          orderNumber,
          soldTo: {
            name: client?.name || 'Unknown User',
            email: client?.email || '',
            phone: client?.phone || '',
            address: client?.address || '',
          },
          fbm: 'Product Return',
          items: invoiceItems,
          subtotal: grandTotal,
          grandTotal: grandTotal,
          status: 'pending' as const,
          type: 'product_return' as const,
        };

        await generateInvoicePDF(invoiceDataForPDF);
      }

      toast({
        title: "Success",
        description: `Return request closed.${generateInvoiceOnClose && invoiceNumber ? ` Invoice ${invoiceNumber} generated.` : ''}${selectedReturn.additionalServices?.shipToAddress ? ' Shipped order created.' : ''}`,
      });
      if (selectedReturn.id) patchReturn(ownerId, selectedReturn.id, { status: "closed" });
      refetchReturns();

      setIsCloseDialogOpen(false);
      setIsDetailsOpen(false);
      setReturnFee("");
      setPackingFee("");
      setBoxQuantity("");
      setBoxPricePerUnit("");
      setPalletFee("");
      setPalletQuantity("");
      setPalletPricePerUnit("");
      setFulfilmentFee("");
      setFulfilmentQuantity("");
      setFulfilmentPricePerUnit("");
      setShippingFee("");
    } catch (error: any) {
      console.error("Error closing return request:", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to close return request.",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleViewDetails = (returnItem: ProductReturn, tab = "details") => {
    setSelectedReturn(returnItem);
    setDetailsTab(tab);
    setIsDetailsOpen(true);
    // Reset form states
    setReturnFee("");
    setPackingFee("");
    setBoxQuantity("");
    setBoxPricePerUnit("");
    setPalletFee("");
    setPalletQuantity("");
    setPalletPricePerUnit("");
    setFulfilmentFee("");
    setFulfilmentQuantity("");
    setFulfilmentPricePerUnit("");
    setShippingFee("");
    setCloseShippingUnitPrice("");
    setRejectReason("");
  };

  const handleOpenCloseDialog = (returnItem: ProductReturn) => {
    setSelectedReturn(returnItem);
    setReturnFee("");
    setPackingFee("");
    setBoxQuantity("");
    setBoxPricePerUnit("");
    setPalletFee("");
    setPalletQuantity("");
    setPalletPricePerUnit("");
    setFulfilmentFee("");
    setFulfilmentQuantity("");
    setFulfilmentPricePerUnit("");
    setShippingFee("");
    setCloseShippingUnitPrice("");
    setClosePutaway(null);
    setIsCloseDialogOpen(true);
  };

  return (
    <div className="min-w-0 space-y-3 sm:space-y-5">
      {/* Stat cards — compact on mobile */}
      <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-2 sm:gap-4 lg:grid-cols-4">
        <Card
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter("pending")}
          onKeyDown={(e) => e.key === "Enter" && setStatusFilter("pending")}
          className="min-w-0 cursor-pointer overflow-hidden rounded-lg border border-amber-200/60 bg-gradient-to-br from-amber-50 to-orange-50/50 shadow-sm transition-all hover:shadow-md focus:outline-none focus:ring-2 focus:ring-amber-400 focus:ring-offset-1 dark:from-amber-950/20 dark:to-orange-950/20 sm:rounded-xl sm:border-2 sm:shadow-md sm:hover:shadow-lg sm:focus:ring-offset-2"
        >
          <CardHeader className="flex flex-row items-center justify-between space-y-0 p-2 pb-0 sm:p-6 sm:pb-2">
            <CardTitle className="text-[10px] font-medium leading-tight text-amber-900 dark:text-amber-100 sm:text-sm">
              Pending
            </CardTitle>
            <div className="hidden h-9 w-9 items-center justify-center rounded-lg bg-amber-500 shadow-sm sm:flex">
              <Clock className="h-4 w-4 text-white" />
            </div>
          </CardHeader>
          <CardContent className="p-2 pt-0.5 sm:p-6 sm:pt-0">
            {loading ? (
              <Skeleton className="h-5 w-8 rounded sm:h-8 sm:w-12" />
            ) : (
              <>
                <div className="text-base font-bold tabular-nums text-amber-900 dark:text-amber-100 sm:text-2xl">
                  {pendingCount}
                </div>
                <p className="mt-0.5 hidden text-xs text-amber-700 dark:text-amber-300 sm:block">
                  Awaiting review
                </p>
              </>
            )}
          </CardContent>
        </Card>
        <Card
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter("in_progress")}
          onKeyDown={(e) => e.key === "Enter" && setStatusFilter("in_progress")}
          className="min-w-0 cursor-pointer overflow-hidden rounded-lg border border-blue-200/60 bg-gradient-to-br from-blue-50 to-sky-50/50 shadow-sm transition-all hover:shadow-md focus:outline-none focus:ring-2 focus:ring-blue-400 focus:ring-offset-1 dark:from-blue-950/20 dark:to-sky-950/20 sm:rounded-xl sm:border-2 sm:shadow-md sm:hover:shadow-lg sm:focus:ring-offset-2"
        >
          <CardHeader className="flex flex-row items-center justify-between space-y-0 p-2 pb-0 sm:p-6 sm:pb-2">
            <CardTitle className="text-[10px] font-medium leading-tight text-blue-900 dark:text-blue-100 sm:text-sm">
              In progress
            </CardTitle>
            <div className="hidden h-9 w-9 items-center justify-center rounded-lg bg-blue-500 shadow-sm sm:flex">
              <Package className="h-4 w-4 text-white" />
            </div>
          </CardHeader>
          <CardContent className="p-2 pt-0.5 sm:p-6 sm:pt-0">
            {loading ? (
              <Skeleton className="h-5 w-8 rounded sm:h-8 sm:w-12" />
            ) : (
              <>
                <div className="text-base font-bold tabular-nums text-blue-900 dark:text-blue-100 sm:text-2xl">
                  {inProgressCount}
                </div>
                <p className="mt-0.5 hidden text-xs text-blue-700 dark:text-blue-300 sm:block">
                  Receiving / processing
                </p>
              </>
            )}
          </CardContent>
        </Card>
        <Card
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter("closed")}
          onKeyDown={(e) => e.key === "Enter" && setStatusFilter("closed")}
          className="min-w-0 cursor-pointer overflow-hidden rounded-lg border border-green-200/60 bg-gradient-to-br from-green-50 to-emerald-50/50 shadow-sm transition-all hover:shadow-md focus:outline-none focus:ring-2 focus:ring-green-400 focus:ring-offset-1 dark:from-green-950/20 dark:to-emerald-950/20 sm:rounded-xl sm:border-2 sm:shadow-md sm:hover:shadow-lg sm:focus:ring-offset-2"
        >
          <CardHeader className="flex flex-row items-center justify-between space-y-0 p-2 pb-0 sm:p-6 sm:pb-2">
            <CardTitle className="text-[10px] font-medium leading-tight text-green-900 dark:text-green-100 sm:text-sm">
              Closed
            </CardTitle>
            <div className="hidden h-9 w-9 items-center justify-center rounded-lg bg-green-500 shadow-sm sm:flex">
              <CheckCircle className="h-4 w-4 text-white" />
            </div>
          </CardHeader>
          <CardContent className="p-2 pt-0.5 sm:p-6 sm:pt-0">
            {loading ? (
              <Skeleton className="h-5 w-8 rounded sm:h-8 sm:w-12" />
            ) : (
              <>
                <div className="text-base font-bold tabular-nums text-green-900 dark:text-green-100 sm:text-2xl">
                  {closedCount}
                </div>
                <p className="mt-0.5 hidden text-xs text-green-700 dark:text-green-300 sm:block">
                  Completed
                </p>
              </>
            )}
          </CardContent>
        </Card>
        <Card
          role="button"
          tabIndex={0}
          onClick={() => setStatusFilter("all")}
          onKeyDown={(e) => e.key === "Enter" && setStatusFilter("all")}
          className="min-w-0 cursor-pointer overflow-hidden rounded-lg border border-slate-200/60 bg-gradient-to-br from-slate-50 to-slate-100/50 shadow-sm transition-all hover:shadow-md focus:outline-none focus:ring-2 focus:ring-slate-400 focus:ring-offset-1 dark:from-slate-900/30 dark:to-slate-800/30 sm:rounded-xl sm:border-2 sm:shadow-md sm:hover:shadow-lg sm:focus:ring-offset-2"
        >
          <CardHeader className="flex flex-row items-center justify-between space-y-0 p-2 pb-0 sm:p-6 sm:pb-2">
            <CardTitle className="text-[10px] font-medium leading-tight text-slate-900 dark:text-slate-100 sm:text-sm">
              Total
            </CardTitle>
            <div className="hidden h-9 w-9 items-center justify-center rounded-lg bg-slate-500 shadow-sm sm:flex">
              <FileStack className="h-4 w-4 text-white" />
            </div>
          </CardHeader>
          <CardContent className="p-2 pt-0.5 sm:p-6 sm:pt-0">
            {loading ? (
              <Skeleton className="h-5 w-8 rounded sm:h-8 sm:w-12" />
            ) : (
              <>
                <div className="text-base font-bold tabular-nums text-slate-900 dark:text-slate-100 sm:text-2xl">
                  {totalCount}
                </div>
                <p className="mt-0.5 hidden text-xs text-slate-600 dark:text-slate-400 sm:block">
                  All returns
                </p>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Filter + Submit */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <div className="flex min-w-0 flex-col gap-2 sm:flex-1 sm:flex-row sm:flex-wrap sm:items-end sm:gap-3">
          <div className="min-w-0 w-full space-y-1 sm:w-auto sm:space-y-2">
            <Label className="text-xs text-muted-foreground sm:text-sm">Status</Label>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="h-10 w-full rounded-lg border-border/80 sm:w-[180px]">
                <SelectValue placeholder="Filter by status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="pending">Pending</SelectItem>
                <SelectItem value="approved">Approved</SelectItem>
                <SelectItem value="in_progress">In Progress</SelectItem>
                <SelectItem value="closed">Closed</SelectItem>
                <SelectItem value="cancelled">Cancelled</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0 w-full space-y-2 sm:w-auto">
            <Label className="text-sm text-muted-foreground">Client</Label>
            <Select value={clientFilter} onValueChange={setClientFilter}>
              <SelectTrigger className="h-10 w-full rounded-lg border-border/80 sm:w-[220px]">
                <SelectValue placeholder="All clients" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All clients</SelectItem>
                {selectableClients.map((u) => (
                  <SelectItem key={u.uid} value={u.uid}>
                    {formatUserDisplayName(u, { showEmail: true })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="min-w-0 w-full flex-1 space-y-2 sm:max-w-sm">
            <Label className="text-sm text-muted-foreground">Search</Label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Product, client name, email…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="h-10 w-full rounded-lg pl-9"
              />
            </div>
          </div>
        </div>
        <Button
          size="sm"
          className="h-10 w-full shrink-0 rounded-lg bg-teal-600 font-medium text-white shadow-sm hover:bg-teal-700 sm:w-auto"
          onClick={() => {
            setBehalfUser(null);
            setBehalfUserSearch("");
            setAddReturnDialogOpen(true);
          }}
        >
          <Plus className="h-4 w-4 mr-2" />
          Submit return for user
        </Button>
      </div>

      {/* Returns Table */}
      <Card className="rounded-xl border-2 border-border/50 shadow-sm overflow-hidden">
        <CardHeader className="bg-muted/30 border-b pb-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <CardTitle className="text-lg font-semibold tracking-tight">All product return requests</CardTitle>
              <CardDescription className="mt-1">
                {clientFilter === "all"
                  ? "Returns from all clients in your scope"
                  : `Filtered to ${formatUserDisplayName(getClientProfile(clientFilter) ?? {}, { showEmail: true })}`}
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {error && (
            <div className="mx-6 mt-6 p-4 bg-destructive/10 border border-destructive/20 rounded-xl">
              <p className="text-sm text-destructive font-medium">Error loading returns:</p>
              <p className="text-xs text-destructive/80 mt-1">{error.message}</p>
            </div>
          )}
          {loading ? (
            <div className="p-6 space-y-3">
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-full rounded-lg" />
              <Skeleton className="h-12 w-full rounded-lg" />
            </div>
          ) : filteredReturns.length === 0 ? (
            <div className="text-center py-12 px-6">
              <Package className="h-12 w-12 mx-auto text-muted-foreground/50 mb-3" />
              <p className="text-muted-foreground font-medium">No product return requests found</p>
              <p className="text-sm text-muted-foreground/80 mt-1">
                {statusFilter !== "all" || clientFilter !== "all" || searchQuery
                  ? "Try changing your filters."
                  : "No returns yet. Use Submit return for user to create one on behalf of a client."}
              </p>
            </div>
          ) : (
            <>
              <div className="space-y-2 p-4 md:hidden">
                {paginatedReturns.map((returnItem) => {
                  const row = returnItem as AdminProductReturn;
                  const counted = countedReturnUnits(row);
                  const progress =
                    row.requestedQuantity > 0
                      ? Math.round((counted.total / row.requestedQuantity) * 100)
                      : 0;
                  const productName = row.productName || row.newProductName || "N/A";
                  const canUpdate = row.status === "approved" || row.status === "in_progress";
                  const canClose = canUpdate && row.receivedQuantity > 0;
                  const rowClient = getClientProfile(row.ownerUserId);

                  return (
                    <div
                      key={`${row.ownerUserId}-${row.id}`}
                      className="min-w-0 space-y-2 rounded-lg border border-border/60 bg-card p-3 shadow-sm"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">
                          {formatUserDisplayName(rowClient, { showEmail: false }) || "Unknown"}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {rowClient?.email || row.ownerUserId}
                        </p>
                      </div>
                      <p className="break-words text-sm font-semibold">{productName}</p>
                      <div className="flex flex-wrap gap-1">
                        <Badge variant="outline" className="rounded-md text-xs font-medium">
                          {returnItem.type === "existing" ? "Existing" : "New"}
                        </Badge>
                        {returnItem.type === "existing" && returnItem.returnType && (
                          <Badge variant="secondary" className="rounded-md text-xs">
                            {returnItem.returnType === "combine" ? "Combine" : "Partial"}
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-2 text-sm">
                        <span className="tabular-nums">
                          {counted.total} / {returnItem.requestedQuantity}
                        </span>
                        {getStatusBadge(returnItem.status)}
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-2.5 rounded-full bg-teal-500 transition-all duration-300"
                            style={{ width: `${Math.min(progress, 100)}%` }}
                          />
                        </div>
                        <span className="w-10 text-right text-sm tabular-nums text-muted-foreground">
                          {progress}%
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground">{formatDate(returnItem.createdAt)}</p>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-9 flex-1 rounded-md sm:flex-none"
                          onClick={() => handleViewDetails(returnItem)}
                        >
                          <Eye className="mr-1 h-4 w-4" />
                          View
                        </Button>
                        {canUpdate && (
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-9 flex-1 rounded-md text-xs sm:flex-none"
                            onClick={() => handleViewDetails(returnItem, "receive")}
                          >
                            <Package className="mr-1 h-3.5 w-3.5" />
                            Receive
                          </Button>
                        )}
                        {canClose && (
                          <Button
                            variant="default"
                            size="sm"
                            className="h-9 flex-1 rounded-md bg-teal-600 text-xs hover:bg-teal-700 sm:flex-none"
                            onClick={() => handleOpenCloseDialog(returnItem)}
                          >
                            <CheckCircle className="mr-1 h-3.5 w-3.5" />
                            Close
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="hidden overflow-x-auto md:block">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent border-b bg-muted/40">
                      <TableHead className="font-semibold">Client</TableHead>
                      <TableHead className="font-semibold">Product</TableHead>
                      <TableHead className="font-semibold">Type</TableHead>
                      <TableHead className="font-semibold">Quantity</TableHead>
                      <TableHead className="font-semibold">Progress</TableHead>
                      <TableHead className="font-semibold">Status</TableHead>
                      <TableHead className="font-semibold">Created</TableHead>
                      <TableHead className="font-semibold text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {paginatedReturns.map((returnItem) => {
                      const row = returnItem as AdminProductReturn;
                      const counted = countedReturnUnits(row);
                      const progress = row.requestedQuantity > 0
                        ? Math.round((counted.total / row.requestedQuantity) * 100)
                        : 0;
                      const productName = row.productName || row.newProductName || "N/A";
                      const canUpdate = row.status === "approved" || row.status === "in_progress";
                      const canClose = canUpdate && row.receivedQuantity > 0;
                      const rowClient = getClientProfile(row.ownerUserId);

                      return (
                        <TableRow
                          key={`${row.ownerUserId}-${row.id}`}
                          className="transition-colors hover:bg-muted/50"
                        >
                          <TableCell className="text-sm">
                            <p className="font-medium truncate max-w-[160px]">
                              {formatUserDisplayName(rowClient, { showEmail: false }) || "Unknown"}
                            </p>
                            <p className="text-xs text-muted-foreground truncate max-w-[160px]">
                              {rowClient?.email || row.ownerUserId}
                            </p>
                          </TableCell>
                          <TableCell className="font-medium">{productName}</TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1">
                              <Badge variant="outline" className="rounded-md text-xs font-medium">
                                {returnItem.type === "existing" ? "Existing" : "New"}
                              </Badge>
                              {returnItem.type === "existing" && returnItem.returnType && (
                                <Badge variant="secondary" className="rounded-md text-xs">
                                  {returnItem.returnType === "combine" ? "Combine" : "Partial"}
                                </Badge>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="tabular-nums">
                            {counted.total} / {returnItem.requestedQuantity}
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2 min-w-[100px]">
                              <div className="flex-1 bg-muted rounded-full h-2.5 overflow-hidden">
                                <div
                                  className="bg-teal-500 h-2.5 rounded-full transition-all duration-300"
                                  style={{ width: `${Math.min(progress, 100)}%` }}
                                />
                              </div>
                              <span className="text-sm text-muted-foreground w-10 text-right tabular-nums">
                                {progress}%
                              </span>
                            </div>
                          </TableCell>
                          <TableCell>{getStatusBadge(returnItem.status)}</TableCell>
                          <TableCell className="text-muted-foreground text-sm">{formatDate(returnItem.createdAt)}</TableCell>
                          <TableCell className="text-right">
                            <div className="flex items-center justify-end gap-1">
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-8 w-8 p-0 rounded-md"
                                onClick={() => handleViewDetails(returnItem)}
                              >
                                <Eye className="h-4 w-4" />
                              </Button>
                              {canUpdate && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-8 rounded-md text-xs"
                                  onClick={() => handleViewDetails(returnItem, "receive")}
                                >
                                  <Package className="h-3.5 w-3.5 mr-1" />
                                  Receive
                                </Button>
                              )}
                              {canClose && (
                                <Button
                                  variant="default"
                                  size="sm"
                                  className="h-8 rounded-md text-xs bg-teal-600 hover:bg-teal-700"
                                  onClick={() => handleOpenCloseDialog(returnItem)}
                                >
                                  <CheckCircle className="h-3.5 w-3.5 mr-1" />
                                  Close
                                </Button>
                              )}
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-t bg-muted/20">
                  <div className="text-sm text-muted-foreground">
                    Showing <span className="font-medium text-foreground">{startIndex + 1}</span> to{" "}
                    <span className="font-medium text-foreground">{Math.min(endIndex, filteredReturns.length)}</span> of{" "}
                    <span className="font-medium text-foreground">{filteredReturns.length}</span> returns
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-lg"
                      onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                      disabled={currentPage === 1}
                    >
                      Previous
                    </Button>
                    <span className="text-sm px-2 tabular-nums">
                      Page {currentPage} of {totalPages}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-lg"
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

      {/* Details Dialog */}
      {selectedReturn && (
        <>
          <Dialog open={isDetailsOpen} onOpenChange={setIsDetailsOpen}>
            <DialogContent
              className={cn(
                "!flex !translate-x-0 !translate-y-0 left-0 top-0 h-[100dvh] max-h-[100dvh] w-full max-w-full flex-col gap-0 overflow-hidden rounded-none border-0 p-0",
                "sm:left-[50%] sm:top-[50%] sm:h-[90vh] sm:max-h-[90vh] sm:w-[calc(100%-2rem)] sm:max-w-3xl sm:!translate-x-[-50%] sm:!translate-y-[-50%] sm:rounded-lg sm:border",
                "[&>button]:right-3 [&>button]:top-3 [&>button]:text-white [&>button]:hover:text-white"
              )}
              onPointerDownOutside={(event) => {
                const target = event.target as HTMLElement | null;
                if (target?.closest("[role='dialog']")) event.preventDefault();
              }}
              onInteractOutside={(event) => {
                const target = event.target as HTMLElement | null;
                if (target?.closest("[role='dialog']")) event.preventDefault();
              }}
            >
              <DialogHeader className="shrink-0 space-y-0.5 border-b bg-gradient-to-r from-slate-950 via-slate-900 to-violet-950 px-3 py-3 pr-12 text-left text-white sm:px-5 sm:py-4">
                <DialogTitle className="text-base text-white sm:text-lg">Return request details</DialogTitle>
                <DialogDescription className="text-xs text-slate-300 sm:text-sm">
                  Product, arrivals, receive, and activity
                </DialogDescription>
              </DialogHeader>
              <Tabs
                value={detailsTab}
                onValueChange={setDetailsTab}
                className="flex min-h-0 flex-1 flex-col px-3 pb-3 pt-2 sm:px-5 sm:pb-5 sm:pt-3"
              >
                <TabsList className="mb-2 grid h-9 w-full shrink-0 grid-cols-4 gap-0.5 rounded-lg bg-muted p-0.5 sm:mb-3 sm:h-10 sm:rounded-xl sm:p-1">
                  <TabsTrigger value="details" className="rounded-md px-1 text-[11px] sm:rounded-lg sm:text-sm">
                    Details
                  </TabsTrigger>
                  <TabsTrigger value="receive" className="rounded-md px-1 text-[11px] sm:rounded-lg sm:text-sm">
                    Receive
                  </TabsTrigger>
                  <TabsTrigger value="open-receive" className="rounded-md px-1 text-[11px] sm:rounded-lg sm:text-sm">
                    <span className="sm:hidden">Open</span>
                    <span className="hidden sm:inline">Open receive</span>
                  </TabsTrigger>
                  <TabsTrigger value="logs" className="rounded-md px-1 text-[11px] sm:rounded-lg sm:text-sm">
                    Logs
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="details" className="custom-scrollbar mt-0 min-h-0 flex-1 overflow-y-auto pr-1 sm:pr-2">
                  <div className="space-y-3 sm:space-y-4">
                  <div className="overflow-hidden rounded-xl border bg-card shadow-sm sm:rounded-2xl">
                    <div className="border-b bg-muted/40 px-3 py-2 sm:px-4 sm:py-3">
                      <p className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground sm:text-xs">Product</p>
                      <p className="text-sm font-semibold leading-snug sm:text-base">
                        {selectedReturn.productName || selectedReturn.newProductName || "N/A"}
                      </p>
                      <p className="font-mono text-[11px] text-muted-foreground sm:text-xs">
                        {selectedReturn.sku || selectedReturn.newProductSku || "No SKU"}
                      </p>
                    </div>
                    <div className="grid grid-cols-4 gap-px bg-border">
                      <div className="bg-card px-2 py-2 sm:px-4 sm:py-3">
                        <p className="text-[10px] text-muted-foreground sm:text-xs">Requested</p>
                        <p className="text-base font-semibold tabular-nums sm:text-xl">{selectedReturn.requestedQuantity}</p>
                      </div>
                      <div className="bg-card px-2 py-2 sm:px-4 sm:py-3">
                        <p className="text-[10px] text-muted-foreground sm:text-xs">Counted</p>
                        <p className="text-base font-semibold tabular-nums sm:text-xl">{countedReturnUnits(selectedReturn).total}</p>
                      </div>
                      <div className="bg-card px-2 py-2 sm:px-4 sm:py-3">
                        <p className="text-[10px] text-muted-foreground sm:text-xs">Good</p>
                        <p className="text-base font-semibold tabular-nums text-emerald-700 sm:text-xl">
                          {countedReturnUnits(selectedReturn).good}
                        </p>
                      </div>
                      <div className="bg-card px-2 py-2 sm:px-4 sm:py-3">
                        <p className="text-[10px] text-muted-foreground sm:text-xs">Damaged</p>
                        <p className="text-base font-semibold tabular-nums text-rose-700 sm:text-xl">
                          {selectedReturn.receivedDamagedQuantity ?? countedReturnUnits(selectedReturn).damaged}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 border-t px-3 py-2 sm:gap-2 sm:px-4 sm:py-3">
                      <span className="text-[10px] text-muted-foreground sm:text-xs">Type</span>
                      <Badge variant="secondary" className="text-[10px] sm:text-xs">
                        {selectedReturn.type === "existing" ? "Existing product" : "New inventory"}
                        {selectedReturn.type === "existing" && selectedReturn.returnType
                          ? ` · ${selectedReturn.returnType === "combine" ? "Combine" : "Partial"}`
                          : ""}
                      </Badge>
                      {getStatusBadge(selectedReturn.status)}
                    </div>
                  </div>

                  {normalizeReturnArrivals(selectedReturn.returnArrivals).length > 0 ? (
                    <div>
                      <p className="mb-2 text-xs font-semibold sm:mb-3 sm:text-sm">Arrival timeline</p>
                      <ProductReturnArrivalsTimeline returnItem={selectedReturn} compact />
                    </div>
                  ) : null}

                  {/* User Remarks */}
                  {selectedReturn.userRemarks && (
                    <div className="rounded-xl border bg-card p-3 shadow-sm sm:rounded-2xl sm:p-4">
                      <p className="mb-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground sm:mb-1 sm:text-xs">Client remarks</p>
                      <p className="text-sm">{selectedReturn.userRemarks}</p>
                    </div>
                  )}

                  {getProductReturnImageUrls(selectedReturn).length > 0 && (
                    <div>
                      <div className="mb-1.5 text-xs text-muted-foreground sm:mb-2 sm:text-sm">Product image</div>
                      <div className="flex flex-wrap gap-2 sm:gap-3">
                        {getProductReturnImageUrls(selectedReturn).map((url) => (
                          <a
                            key={url}
                            href={url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block"
                          >
                            <img
                              src={url}
                              alt="Product return"
                              className="h-20 w-20 rounded-lg border object-cover hover:opacity-90 sm:h-28 sm:w-28"
                            />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Additional Services */}
                  {selectedReturn.additionalServices && (
                    <div className="rounded-xl border bg-card p-3 shadow-sm sm:rounded-2xl sm:p-4">
                      <p className="mb-2 text-xs font-semibold sm:mb-3 sm:text-sm">Additional services</p>
                      <div className="space-y-1.5 text-sm sm:space-y-2">
                        {selectedReturn.additionalServices.packIntoBoxes && (
                          <div className="flex items-center gap-2">
                            <Package className="h-4 w-4 shrink-0 text-muted-foreground" />
                            <span>Pack into Boxes</span>
                            {selectedReturn.additionalServices.boxesCount && (
                              <Badge variant="outline">
                                {selectedReturn.additionalServices.boxesCount} boxes
                              </Badge>
                            )}
                          </div>
                        )}
                        {selectedReturn.additionalServices.placeOnPallet && (
                          <div className="flex items-center gap-2">
                            <Package className="h-4 w-4 shrink-0 text-muted-foreground" />
                            <span>Place on Pallet</span>
                            {selectedReturn.additionalServices.palletsCount && (
                              <Badge variant="outline">
                                {selectedReturn.additionalServices.palletsCount} pallets
                              </Badge>
                            )}
                          </div>
                        )}
                        {selectedReturn.additionalServices.shipToAddress && (
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <Truck className="h-4 w-4 shrink-0 text-muted-foreground" />
                              <span>Ship to Address</span>
                            </div>
                            {selectedReturn.additionalServices.shippingAddress && (
                              <div className="pl-6 text-xs text-muted-foreground sm:text-sm">
                                {selectedReturn.additionalServices.shippingAddress.name && (
                                  <div>{selectedReturn.additionalServices.shippingAddress.name}</div>
                                )}
                                <div>{selectedReturn.additionalServices.shippingAddress.address}</div>
                                {selectedReturn.additionalServices.shippingAddress.city && (
                                  <div>
                                    {selectedReturn.additionalServices.shippingAddress.city}
                                    {selectedReturn.additionalServices.shippingAddress.state && `, ${selectedReturn.additionalServices.shippingAddress.state}`}
                                    {selectedReturn.additionalServices.shippingAddress.zipCode && ` ${selectedReturn.additionalServices.shippingAddress.zipCode}`}
                                  </div>
                                )}
                                {selectedReturn.additionalServices.shippingAddress.country && (
                                  <div>{selectedReturn.additionalServices.shippingAddress.country}</div>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Actions */}
                  {selectedReturn.status === "pending" && (
                    <div className="flex flex-col gap-2 border-t pt-3 sm:flex-row sm:pt-4">
                      <Button
                        onClick={() => handleApprove(selectedReturn)}
                        disabled={isProcessing}
                        className="flex-1"
                        size="sm"
                      >
                        {isProcessing ? (
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        ) : (
                          <Check className="mr-2 h-4 w-4" />
                        )}
                        Open Request (Approve)
                      </Button>
                      <Button
                        variant="destructive"
                        onClick={() => {
                          setRejectReason("");
                          setIsRejectDialogOpen(true);
                        }}
                        disabled={isProcessing}
                        className="flex-1"
                        size="sm"
                      >
                        <X className="mr-2 h-4 w-4" />
                        Reject
                      </Button>
                    </div>
                  )}

                  {/* Ship button for approved/in_progress requests */}
                  {(selectedReturn.status === "approved" || selectedReturn.status === "in_progress") && 
                   selectedReturn.receivedQuantity > 0 && 
                   (selectedReturn.receivedQuantity - (selectedReturn.shippedQuantity || 0)) > 0 && (
                    <div className="flex gap-2 border-t pt-3 sm:pt-4">
                      <Button
                        onClick={() => {
                          setShipQuantity("");
                          setShipTo("");
                          setShipNotes("");
                          setShippingFee("");
                          setGenerateInvoiceOnShip(false);
                          setIsShipDialogOpen(true);
                        }}
                        disabled={isProcessing}
                        className="flex-1"
                        size="sm"
                      >
                        <Truck className="mr-2 h-4 w-4" />
                        Ship Products
                      </Button>
                    </div>
                  )}
                  </div>
                </TabsContent>
                <TabsContent value="receive" className="custom-scrollbar mt-0 min-h-0 flex-1 overflow-y-auto pr-1 sm:pr-2">
                  {selectedReturn?.id && adminProfile ? (
                    <ProductReturnAdminReceiveWorkflow
                      mode="log"
                      ownerUserId={getReturnOwnerId(selectedReturn)}
                      clientDisplayName={formatUserDisplayName(
                        getClientProfile(getReturnOwnerId(selectedReturn)) || {
                          uid: getReturnOwnerId(selectedReturn),
                          name: getReturnOwnerId(selectedReturn),
                        },
                        { showEmail: false }
                      )}
                      returnItem={{ ...selectedReturn, id: selectedReturn.id }}
                      operatorId={adminProfile.uid}
                      disabled={isProcessing}
                      onUpdated={() => refetchReturns()}
                    />
                  ) : null}
                </TabsContent>
                <TabsContent value="open-receive" className="custom-scrollbar mt-0 min-h-0 flex-1 overflow-y-auto pr-1 sm:pr-2">
                  {selectedReturn?.id && adminProfile ? (
                    <ProductReturnAdminReceiveWorkflow
                      mode="open"
                      ownerUserId={getReturnOwnerId(selectedReturn)}
                      clientDisplayName={formatUserDisplayName(
                        getClientProfile(getReturnOwnerId(selectedReturn)) || {
                          uid: getReturnOwnerId(selectedReturn),
                          name: getReturnOwnerId(selectedReturn),
                        },
                        { showEmail: false }
                      )}
                      returnItem={{ ...selectedReturn, id: selectedReturn.id }}
                      operatorId={adminProfile.uid}
                      disabled={isProcessing}
                      onUpdated={() => refetchReturns()}
                    />
                  ) : null}
                </TabsContent>
                <TabsContent value="logs" className="custom-scrollbar mt-0 min-h-0 flex-1 overflow-y-auto pr-1 sm:pr-2">
                  <div className="space-y-4 sm:space-y-5">
                    {/* Receiving Log */}
                    {selectedReturn.receivingLog && selectedReturn.receivingLog.length > 0 && (
                      <div className="space-y-1.5 sm:space-y-2">
                        <p className="text-xs font-semibold sm:text-sm">Receiving history</p>
                        <PagedRows items={selectedReturn.receivingLog}>
                          {(pageLogs) => pageLogs.map((log, index) => (
                          <div key={index} className="rounded-xl border bg-card px-3 py-2 shadow-sm sm:rounded-2xl sm:p-3">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-emerald-700">+{log.quantity} units</p>
                                {typeof log.goodQty === "number" || typeof log.damagedQty === "number" ? (
                                  <p className="mt-0.5 text-[11px] text-muted-foreground sm:text-xs">
                                    Good {String(log.goodQty ?? log.quantity)} · Damaged {String(log.damagedQty ?? 0)}
                                  </p>
                                ) : null}
                                {log.trackingNumber ? (
                                  <p className="mt-0.5 break-all font-mono text-[11px] text-muted-foreground sm:text-xs">
                                    {String(log.trackingNumber)}
                                    {log.unitType ? ` · ${String(log.unitType)}` : ""}
                                  </p>
                                ) : null}
                                {log.notes ? (
                                  <p className="mt-1 text-xs text-muted-foreground sm:text-sm">{log.notes}</p>
                                ) : null}
                              </div>
                              <p className="shrink-0 text-[10px] text-muted-foreground sm:text-xs">{formatDate(log.receivedAt)}</p>
                            </div>
                          </div>
                        ))}
                        </PagedRows>
                      </div>
                    )}

                    {/* Shipping Log */}
                    {selectedReturn.shippingLog && selectedReturn.shippingLog.length > 0 && (
                      <div className="space-y-1.5 sm:space-y-2">
                        <p className="text-xs font-semibold sm:text-sm">Shipping history</p>
                        <PagedRows items={selectedReturn.shippingLog}>
                          {(pageLogs) => pageLogs.map((log: any, index: number) => (
                          <div key={index} className="rounded-xl border bg-card px-3 py-2 shadow-sm sm:rounded-2xl sm:p-3">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-semibold text-sky-700">−{log.quantity} units shipped</p>
                                  {log.notes && (
                                    <div className="mt-0.5 text-xs text-muted-foreground sm:text-sm">{log.notes}</div>
                                  )}
                                  {log.packOf && (
                                    <div className="mt-0.5 text-xs text-muted-foreground sm:text-sm">{log.quantity} pack of {log.packOf}</div>
                                  )}
                                  {log.invoiceNumber && (
                                    <div className="mt-1">
                                      <span className="rounded-md bg-primary/10 px-2 py-0.5 text-[10px] text-primary sm:text-xs">
                                        Invoice: {log.invoiceNumber}
                                      </span>
                                    </div>
                                  )}
                                </div>
                                <p className="shrink-0 text-[10px] text-muted-foreground sm:text-xs">
                                  {formatDate(log.shippedAt)}
                                </p>
                              </div>
                            </div>
                        ))}
                        </PagedRows>
                      </div>
                    )}
                    {!selectedReturn.receivingLog?.length && !selectedReturn.shippingLog?.length ? (
                      <div className="rounded-xl border border-dashed px-3 py-8 text-center text-xs text-muted-foreground sm:rounded-2xl sm:px-4 sm:py-10 sm:text-sm">
                        No receive or ship activity yet.
                      </div>
                    ) : null}
                  </div>
                </TabsContent>
              </Tabs>
            </DialogContent>
          </Dialog>

          {/* Reject Dialog */}
          <Dialog open={isRejectDialogOpen} onOpenChange={setIsRejectDialogOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Reject Return Request</DialogTitle>
                <DialogDescription>
                  Please provide a reason for rejection
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                <div>
                  <Label>Rejection Reason</Label>
                  <Textarea
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="Enter reason for rejection..."
                    rows={4}
                  />
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="destructive"
                    onClick={handleReject}
                    disabled={isProcessing || !rejectReason.trim()}
                    className="flex-1"
                  >
                    {isProcessing ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <X className="mr-2 h-4 w-4" />
                    )}
                    Reject
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setIsRejectDialogOpen(false);
                      setRejectReason("");
                    }}
                    disabled={isProcessing}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>

          {/* Close Request Dialog */}
          <Dialog open={isCloseDialogOpen} onOpenChange={setIsCloseDialogOpen}>
            <DialogContent className="max-w-3xl max-h-[92vh] gap-0 overflow-hidden p-0">
              <DialogHeader className="border-b bg-gradient-to-r from-slate-950 via-slate-900 to-violet-950 px-6 py-5 text-white">
                <DialogTitle className="text-white">Close return request</DialogTitle>
                <DialogDescription className="text-slate-300">
                  Confirm putaway, set fees, and close. An invoice is created when that option is on.
                </DialogDescription>
              </DialogHeader>
              <ScrollArea className="max-h-[74vh] px-6 py-5">
                <div className="space-y-5">
                  <div className="overflow-hidden rounded-2xl border bg-card shadow-sm">
                    <div className="flex items-center justify-between gap-3 border-b bg-muted/40 px-4 py-3">
                      <div className="min-w-0">
                        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Product</p>
                        <p className="truncate text-sm font-semibold">
                          {selectedReturn.productName || selectedReturn.newProductName || "N/A"}
                        </p>
                      </div>
                      <Badge variant="secondary" className="shrink-0">Receive summary</Badge>
                    </div>
                    <div className="grid grid-cols-2 gap-px bg-border sm:grid-cols-2">
                      <div className="bg-card px-4 py-3">
                        <p className="text-xs text-muted-foreground">Good qty</p>
                        <p className="text-2xl font-semibold tabular-nums text-emerald-700">
                          {selectedReturn.receivedQuantity}
                        </p>
                        <p className="text-xs text-muted-foreground">Sellable, added to inventory</p>
                      </div>
                      <div className="bg-card px-4 py-3">
                        <p className="text-xs text-muted-foreground">Damaged qty</p>
                        <p className="text-2xl font-semibold tabular-nums text-rose-700">
                          {selectedReturn.receivedDamagedQuantity ??
                            summarizeReturnArrivals(
                              normalizeReturnArrivals(selectedReturn.returnArrivals)
                            ).damagedTotal}
                        </p>
                        <p className="text-xs text-muted-foreground">Quarantine, not sellable</p>
                      </div>
                    </div>
                    {summarizeReturnArrivals(normalizeReturnArrivals(selectedReturn.returnArrivals))
                      .arrivedOnly > 0 ? (
                      <p className="px-4 pt-3 text-xs text-amber-700 dark:text-amber-300">
                        {summarizeReturnArrivals(normalizeReturnArrivals(selectedReturn.returnArrivals))
                          .arrivedOnly}{" "}
                        arrival(s) not opened yet — only counted good qty will be credited to
                        inventory.
                      </p>
                    ) : null}
                    <ProductReturnArrivalsTimeline returnItem={selectedReturn} compact />
                  </div>

                  <div className="space-y-3 rounded-2xl border bg-card p-4 shadow-sm">
                    <div className="flex items-center gap-2">
                      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-sky-100 text-sky-700">
                        <Warehouse className="h-4 w-4" />
                      </span>
                      <div>
                        <p className="text-sm font-semibold">Putaway</p>
                        <p className="text-xs text-muted-foreground">Warehouse, bins, lot, and expiry</p>
                      </div>
                    </div>
                    <ProductReturnPutawayFields
                      key={selectedReturn.id}
                      goodQty={selectedReturn.receivedQuantity}
                      damagedQty={
                        selectedReturn.receivedDamagedQuantity ??
                        summarizeReturnArrivals(
                          normalizeReturnArrivals(selectedReturn.returnArrivals)
                        ).damagedTotal
                      }
                      sku={resolveReturnSku(selectedReturn)}
                      productName={
                        selectedReturn.productName || selectedReturn.newProductName || "Product return"
                      }
                      clientUserId={getReturnOwnerId(selectedReturn)}
                      onChange={handleClosePutawayChange}
                    />
                    <p className="text-xs text-muted-foreground">
                      Inventory remarks will note this is a product return, including warehouse, bin, lot, and expiry.
                    </p>
                  </div>

                  <div className="space-y-3">
                    <p className="text-sm font-semibold">Fees</p>
                    <div className="rounded-2xl border bg-card p-4 shadow-sm">
                      <div className="mb-3 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-violet-100 text-violet-700">
                            <DollarSign className="h-4 w-4" />
                          </span>
                          <div>
                            <p className="text-sm font-semibold">Return handling</p>
                            <p className="text-xs text-muted-foreground">Required · price per good unit</p>
                          </div>
                        </div>
                        <p className="text-sm font-semibold tabular-nums">
                          ${((parseFloat(returnFee) || 0) * selectedReturn.receivedQuantity).toFixed(2)}
                        </p>
                      </div>
                      <Label className="text-xs text-muted-foreground">Price per unit</Label>
                      <Input
                        type="number"
                        value={returnFee || ""}
                        onChange={(e) => setReturnFee(e.target.value)}
                        placeholder="0.00"
                        step="0.01"
                        min="0"
                      />
                    </div>

                    <div className="space-y-3 rounded-2xl border bg-card p-4 shadow-sm">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-100 text-amber-800">
                            <Boxes className="h-4 w-4" />
                          </span>
                          <div>
                            <p className="text-sm font-semibold">Packing fee</p>
                            <p className="text-xs text-muted-foreground">Boxes × price per box</p>
                          </div>
                        </div>
                        <p className="text-sm font-semibold tabular-nums">
                          ${(parseFloat(packingFee) || 0).toFixed(2)}
                        </p>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label className="text-xs text-muted-foreground">Box Quantity</Label>
                          <Input
                            type="number"
                            value={boxQuantity || ""}
                            onChange={(e) => {
                              setBoxQuantity(e.target.value);
                              // Auto-calculate total packing fee
                              const qty = parseFloat(e.target.value) || 0;
                              const price = parseFloat(boxPricePerUnit) || 0;
                              setPackingFee((qty * price).toFixed(2));
                            }}
                            placeholder="0"
                            step="1"
                            min="0"
                          />
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground">Price per Box</Label>
                          <Input
                            type="number"
                            value={boxPricePerUnit || ""}
                            onChange={(e) => {
                              setBoxPricePerUnit(e.target.value);
                              // Auto-calculate total packing fee
                              const qty = parseFloat(boxQuantity) || 0;
                              const price = parseFloat(e.target.value) || 0;
                              setPackingFee((qty * price).toFixed(2));
                            }}
                            placeholder="0.00"
                            step="0.01"
                            min="0"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3 rounded-2xl border bg-card p-4 shadow-sm">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-100 text-orange-800">
                            <Layers className="h-4 w-4" />
                          </span>
                          <div>
                            <p className="text-sm font-semibold">Palletizing fee</p>
                            <p className="text-xs text-muted-foreground">Pallets × price per pallet</p>
                          </div>
                        </div>
                        <p className="text-sm font-semibold tabular-nums">
                          ${(parseFloat(palletFee) || 0).toFixed(2)}
                        </p>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label className="text-xs text-muted-foreground">Pallet Quantity</Label>
                          <Input
                            type="number"
                            value={palletQuantity || ""}
                            onChange={(e) => {
                              setPalletQuantity(e.target.value);
                              // Auto-calculate total palletizing fee
                              const qty = parseFloat(e.target.value) || 0;
                              const price = parseFloat(palletPricePerUnit) || 0;
                              setPalletFee((qty * price).toFixed(2));
                            }}
                            placeholder="0"
                            step="1"
                            min="0"
                          />
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground">Price per Pallet</Label>
                          <Input
                            type="number"
                            value={palletPricePerUnit || ""}
                            onChange={(e) => {
                              setPalletPricePerUnit(e.target.value);
                              // Auto-calculate total palletizing fee
                              const qty = parseFloat(palletQuantity) || 0;
                              const price = parseFloat(e.target.value) || 0;
                              setPalletFee((qty * price).toFixed(2));
                            }}
                            placeholder="0.00"
                            step="0.01"
                            min="0"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="space-y-3 rounded-2xl border bg-card p-4 shadow-sm">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-100 text-emerald-800">
                            <Package className="h-4 w-4" />
                          </span>
                          <div>
                            <p className="text-sm font-semibold">Fulfilment fee</p>
                            <p className="text-xs text-muted-foreground">Units × price per unit · added to the invoice when used</p>
                          </div>
                        </div>
                        <p className="text-sm font-semibold tabular-nums">
                          ${((parseFloat(fulfilmentQuantity) || 0) * (parseFloat(fulfilmentPricePerUnit) || 0)).toFixed(2)}
                        </p>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <Label className="text-xs text-muted-foreground">Number of units</Label>
                          <Input
                            type="number"
                            value={fulfilmentQuantity || ""}
                            onChange={(e) => {
                              const qty = e.target.value;
                              setFulfilmentQuantity(qty);
                              const price = parseFloat(fulfilmentPricePerUnit) || 0;
                              setFulfilmentFee(((parseFloat(qty) || 0) * price).toFixed(2));
                            }}
                            placeholder="0"
                            step="1"
                            min="0"
                          />
                        </div>
                        <div>
                          <Label className="text-xs text-muted-foreground">Price per unit</Label>
                          <Input
                            type="number"
                            value={fulfilmentPricePerUnit || ""}
                            onChange={(e) => {
                              const price = e.target.value;
                              setFulfilmentPricePerUnit(price);
                              const qty = parseFloat(fulfilmentQuantity) || 0;
                              setFulfilmentFee((qty * (parseFloat(price) || 0)).toFixed(2));
                            }}
                            placeholder="0.00"
                            step="0.01"
                            min="0"
                          />
                        </div>
                      </div>
                    </div>

                    {selectedReturn.additionalServices?.shipToAddress && (
                      <div className="space-y-3">
                        <Label>Shipping Fee</Label>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <Label className="text-xs text-muted-foreground">Remaining Items Shipped</Label>
                            <Input
                              type="number"
                              value={Math.max(0, selectedReturn.receivedQuantity - (selectedReturn.shippedQuantity || 0))}
                              readOnly
                            />
                          </div>
                          <div>
                            <Label className="text-xs text-muted-foreground">Unit Price (per item)</Label>
                            <Input
                              type="number"
                              value={closeShippingUnitPrice || ""}
                              onChange={(e) => setCloseShippingUnitPrice(e.target.value)}
                              placeholder="0.00"
                              step="0.01"
                              min="0"
                            />
                          </div>
                        </div>
                        <div className="text-xs text-muted-foreground">
                          Total: ${(
                            Math.max(0, selectedReturn.receivedQuantity - (selectedReturn.shippedQuantity || 0)) *
                            (parseFloat(closeShippingUnitPrice) || 0)
                          ).toFixed(2)}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          Ship to:{" "}
                          {(() => {
                            const shippingAddress = selectedReturn.additionalServices?.shippingAddress;
                            if (!shippingAddress) return "N/A";
                            return `${shippingAddress.address}, ${shippingAddress.city || ''} ${shippingAddress.state || ''} ${shippingAddress.zipCode || ''}, ${shippingAddress.country || ''}`.trim();
                          })()}
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-between rounded-2xl bg-slate-950 px-5 py-4 text-white">
                      <div>
                        <p className="text-xs uppercase tracking-wide text-slate-300">Grand total</p>
                        <p className="text-sm text-slate-400">Handling, packing, palletizing, fulfilment, and shipping</p>
                      </div>
                        <span className="text-2xl font-semibold tabular-nums">
                          $
                          {(
                            (parseFloat(returnFee) || 0) * selectedReturn.receivedQuantity +
                            (parseFloat(packingFee) || 0) +
                            (parseFloat(palletFee) || 0) +
                            (parseFloat(fulfilmentQuantity) || 0) * (parseFloat(fulfilmentPricePerUnit) || 0) +
                            (selectedReturn.additionalServices?.shipToAddress
                              ? Math.max(0, selectedReturn.receivedQuantity - (selectedReturn.shippedQuantity || 0)) *
                                (parseFloat(closeShippingUnitPrice) || 0)
                              : 0)
                          ).toFixed(2)}
                        </span>
                      </div>
                    </div>

                  {/* Invoice Generation Option */}
                  <label className="flex cursor-pointer items-center gap-3 rounded-xl border bg-card px-4 py-3 shadow-sm">
                    <input
                      type="checkbox"
                      id="generateInvoice"
                      checked={generateInvoiceOnClose}
                      onChange={(e) => setGenerateInvoiceOnClose(e.target.checked)}
                      className="h-4 w-4"
                    />
                    <span className="text-sm">
                      <span className="font-medium">Generate invoice on close</span>
                      <span className="block text-xs text-muted-foreground">
                        Fulfilment, packing, and palletizing lines are included when those fees are filled in.
                      </span>
                    </span>
                  </label>

                  <div className="flex gap-2 pb-2">
                    <Button
                      onClick={handleCloseRequest}
                      disabled={isProcessing || !returnFee}
                      className="flex-1"
                    >
                      {isProcessing ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <CheckCircle className="mr-2 h-4 w-4" />
                      )}
                      Close Request{generateInvoiceOnClose ? ' & Generate Invoice' : ''}
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => setIsCloseDialogOpen(false)}
                      disabled={isProcessing}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              </ScrollArea>
            </DialogContent>
          </Dialog>

          {/* Ship Dialog */}
          <Dialog open={isShipDialogOpen} onOpenChange={setIsShipDialogOpen}>
            <DialogContent className="max-w-lg gap-0 overflow-hidden p-0">
              <DialogHeader className="border-b bg-gradient-to-r from-slate-950 via-slate-900 to-sky-950 px-6 py-5 text-white">
                <DialogTitle className="text-white">Ship products</DialogTitle>
                <DialogDescription className="text-slate-300">
                  Ship units from this return. A shipped order is created, and the shipment is recorded in inventory history.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 px-6 py-5">
                <div className="grid grid-cols-3 gap-2 rounded-2xl border bg-card p-3 text-center shadow-sm">
                  <div>
                    <p className="text-xs text-muted-foreground">Received</p>
                    <p className="text-lg font-semibold tabular-nums">{selectedReturn.receivedQuantity}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Shipped</p>
                    <p className="text-lg font-semibold tabular-nums">{selectedReturn.shippedQuantity || 0}</p>
                  </div>
                  <div>
                    <p className="text-xs text-muted-foreground">Available</p>
                    <p className="text-lg font-semibold tabular-nums text-sky-700">
                      {selectedReturn.receivedQuantity - (selectedReturn.shippedQuantity || 0)}
                    </p>
                  </div>
                </div>
                <div>
                  <Label>Quantity to Ship *</Label>
                  <Input
                    type="number"
                    value={shipQuantity || ""}
                    onChange={(e) => setShipQuantity(e.target.value)}
                    placeholder="Enter quantity"
                    min="1"
                    max={selectedReturn.receivedQuantity - (selectedReturn.shippedQuantity || 0)}
                  />
                </div>
                <div>
                  <Label>Ship To *</Label>
                  <Input
                    type="text"
                    value={shipTo || ""}
                    onChange={(e) => setShipTo(e.target.value)}
                    placeholder="Enter destination address"
                  />
                </div>
                <div>
                  <Label>Shipping (for Invoice)</Label>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label className="text-xs text-muted-foreground">Unit Price (per item)</Label>
                      <Input
                        type="number"
                        value={shipShippingUnitPrice || ""}
                        onChange={(e) => {
                          const next = e.target.value;
                          setShipShippingUnitPrice(next);
                          const qty = parseInt(shipQuantity || "0");
                          const unit = parseFloat(next) || 0;
                          if (!isNaN(qty) && qty > 0) {
                            setShippingFee((qty * unit).toFixed(2));
                          }
                        }}
                        placeholder="0.00"
                        step="0.01"
                        min="0"
                      />
                    </div>
                    <div>
                      <Label className="text-xs text-muted-foreground">Total Shipping Cost</Label>
                      <Input
                        type="number"
                        value={shippingFee || ""}
                        onChange={(e) => {
                          const next = e.target.value;
                          setShippingFee(next);
                          const qty = parseInt(shipQuantity || "0");
                          const total = parseFloat(next) || 0;
                          if (!isNaN(qty) && qty > 0) {
                            setShipShippingUnitPrice((total / qty).toFixed(2));
                          }
                        }}
                        placeholder="0.00"
                        step="0.01"
                        min="0"
                      />
                    </div>
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    Unit Price × Quantity = Total. (Needed only if you generate an invoice.)
                  </div>
                </div>
                <div>
                  <Label>Notes (Optional)</Label>
                  <Textarea
                    value={shipNotes}
                    onChange={(e) => setShipNotes(e.target.value)}
                    placeholder="Add any notes about this shipment..."
                    rows={3}
                  />
                </div>
                <div className="flex items-center space-x-2">
                  <input
                    type="checkbox"
                    id="generateInvoiceOnShip"
                    checked={generateInvoiceOnShip}
                    onChange={(e) => setGenerateInvoiceOnShip(e.target.checked)}
                    className="h-4 w-4"
                    disabled={!shippingFee || parseFloat(shippingFee) <= 0}
                  />
                  <Label htmlFor="generateInvoiceOnShip" className="text-sm font-normal cursor-pointer">
                    Generate invoice for this shipment
                  </Label>
                </div>
                <div className="flex gap-2">
                  <Button
                    onClick={handleShip}
                    disabled={isProcessing || !shipQuantity || !shipTo}
                    className="flex-1"
                  >
                    {isProcessing ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : (
                      <Truck className="mr-2 h-4 w-4" />
                    )}
                    Ship Products
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setIsShipDialogOpen(false);
                      setShipQuantity("");
                      setShipTo("");
                      setShipNotes("");
                      setShippingFee("");
                      setShipShippingUnitPrice("");
                      setGenerateInvoiceOnShip(false);
                    }}
                    disabled={isProcessing}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
        </>
      )}

      {/* Submit return for user - always mounted so button can open it */}
      <Dialog
        open={addReturnDialogOpen}
        onOpenChange={(open) => {
          setAddReturnDialogOpen(open);
          if (!open) {
            setBehalfUser(null);
            setBehalfUserSearch("");
          }
        }}
      >
        <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col overflow-hidden p-0">
          <DialogHeader className="flex-shrink-0 px-6 pt-6 pb-2">
            <DialogTitle>
              {behalfUser
                ? `Submit return for ${formatUserDisplayName(behalfUser, { showEmail: false })}`
                : "Submit return for user"}
            </DialogTitle>
            <DialogDescription>
              {behalfUser
                ? "Create a product return request on behalf of this client."
                : "Select a client, then complete the return request form."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-6">
            {!behalfUser ? (
              <div className="space-y-4 pr-2">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                  <Input
                    placeholder="Search by name or email…"
                    value={behalfUserSearch}
                    onChange={(e) => setBehalfUserSearch(e.target.value)}
                    className="pl-9 rounded-lg"
                  />
                </div>
                <ScrollArea className="h-[280px] rounded-lg border p-2">
                  <div className="space-y-1">
                    {selectableClients
                      .filter(
                        (u) =>
                          !behalfUserSearch.trim() ||
                          u.name?.toLowerCase().includes(behalfUserSearch.toLowerCase()) ||
                          u.email?.toLowerCase().includes(behalfUserSearch.toLowerCase()) ||
                          u.clientId?.toLowerCase().includes(behalfUserSearch.toLowerCase())
                      )
                      .map((u) => (
                        <Button
                          key={u.uid}
                          variant="ghost"
                          className="w-full justify-start h-auto py-2.5"
                          onClick={() => setBehalfUser(u)}
                        >
                          <div className="text-left">
                            <p className="font-medium">{formatUserDisplayName(u, { showEmail: false })}</p>
                            <p className="text-xs text-muted-foreground">{u.email}</p>
                          </div>
                        </Button>
                      ))}
                  </div>
                </ScrollArea>
              </div>
            ) : (
              <div className="pr-4 pb-4 space-y-3">
                <Button variant="outline" size="sm" onClick={() => setBehalfUser(null)}>
                  Change client
                </Button>
                <ProductReturnRequestForm
                  key={behalfUser.uid}
                  targetUserId={behalfUser.uid}
                  targetUserInventory={behalfInventory ?? []}
                  onSuccess={() => {
                    setAddReturnDialogOpen(false);
                    setBehalfUser(null);
                    setBehalfUserSearch("");
                  }}
                />
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

