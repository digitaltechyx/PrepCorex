"use client";

import { Suspense, useState, useMemo, useEffect } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { DatePicker } from "@/components/ui/date-picker";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { doc, updateDoc, deleteDoc, addDoc, collection, getDoc, getDocs, Timestamp } from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { db, storage } from "@/lib/firebase";
import imageCompression from "browser-image-compression";
import { useToast } from "@/hooks/use-toast";
import { useOrganizationLabels } from "@/hooks/use-organization-labels";
import { OrganizationLabelBadge } from "@/components/admin/organization-label-badge";
import { Textarea } from "@/components/ui/textarea";
import { Trash2, Edit, Package, Eye, EyeOff, Search, Filter, X, Download, History, RotateCcw, Calendar, Plus, Truck, FileText, List, Bell, ClipboardList, Archive, Boxes, ImageOff, ArrowRight, ChevronsUpDown, Loader2, ImageIcon, Upload, ShieldAlert } from "lucide-react";
import { AdminQuickInboundForm } from "@/components/admin/admin-quick-inbound-form";
import { AddInventoryRequestForm } from "@/components/dashboard/add-inventory-request-form";
import { AdminQuickOutboundForm } from "@/components/admin/admin-quick-outbound-form";
import { CreateShipmentWithLabelsForm } from "@/components/dashboard/create-shipment-with-labels-form";
import { ShipmentRequestsManagement } from "@/components/admin/shipment-requests-management";
import { InventoryRequestsManagement } from "@/components/admin/inventory-requests-management";
import { ProductReturnsManagement } from "@/components/admin/product-returns-management";
import { DisposeRequestsManagement } from "@/components/admin/dispose-requests-management";
import { DeleteRequestsManagement } from "@/components/admin/delete-requests-management";
import { QuarantineRequestsManagement } from "@/components/admin/quarantine-requests-management";
import { DeleteRequestDialog } from "@/components/inventory/delete-request-dialog";
import {
  deleteRequestsPath,
  pendingDeleteProductIds,
} from "@/lib/delete-request-ops";
import { InventoryTable } from "@/components/dashboard/inventory-table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { format } from "date-fns";
import type {
  InventoryItem,
  ShippedItem,
  UserProfile,
  RestockHistory,
  RecycledShippedItem,
  RecycledRestockHistory,
  RecycledInventoryItem,
  DeleteLog,
  DeleteRequest,
  EditLog,
  Location,
  InventoryTransfer,
  InventoryRequest,
  InventoryChangeLog,
  InboundReceiveLog,
  ShipmentRequest,
} from "@/types";
import {
  arrayToCSV,
  downloadCSV,
  formatDateForCSV,
  formatInventoryExpiryLotsForCsv,
  type ShippedCSVRow,
} from "@/lib/csv-utils";
import { isIntegrationInventorySource } from "@/lib/integration-inventory-sources";
import { useAuth } from "@/hooks/use-auth";
import { applyClientInvoiceLifecycleFields } from "@/lib/client-invoice-lifecycle";
import { useCollection } from "@/hooks/use-collection";
import { useOrgScopedLocations } from "@/hooks/use-org-scoped-warehouses";
import {
  draftFromMeasurementSource,
  EMPTY_UNIT_MEASUREMENTS,
  ProductUnitMeasurementsFields,
  type ProductUnitMeasurementDraft,
} from "@/components/inventory/product-unit-measurements-fields";
import { measurementFieldsForWrite } from "@/lib/box-suggestion";
import { ShippedTable } from "@/components/dashboard/shipped-table";
import { CreateOutboundInvoiceDialog } from "@/components/admin/create-outbound-invoice-dialog";
import {
  expandShippedItemsForDisplay,
  normalizeShipmentItems,
} from "@/lib/shipment-utils";
import {
  adjustExpiryBatchQuantity,
  earliestExpiryFromBatches,
  expiryBatchIso,
  mergeExpiryBatch,
  seedExpiryBatchesFromLegacy,
  type ExpiryBatch,
} from "@/lib/inventory-expiry-batches";

interface AdminInventoryManagementProps {
  selectedUser: UserProfile | null;
  inventory: InventoryItem[];
  shipped: ShippedItem[];
  loading: boolean;
  /** When set to "user-requests", opens the User Requests card and section (e.g. from Notifications "Process"). */
  initialSection?: string;
  /** Notification type: shipment_request | inventory_request | product_return | dispose_request | delete_request — selects the corresponding tab. */
  initialRequestTab?: string;
  /** Request/return ID to auto-open in the request management component. */
  initialRequestId?: string;
}

type InventoryLocationDoc = Pick<Location, "id" | "name" | "active">;

const editProductSchema = z.object({
  productName: z.string().min(1, "Product name is required"),
  quantity: z.number().min(0, "Quantity must be non-negative"),
});

function toDateInputValue(value: unknown): string {
  if (!value) return "";
  const date =
    value instanceof Date
      ? value
      : typeof (value as { toDate?: unknown })?.toDate === "function"
        ? (value as { toDate: () => Date }).toDate()
        : typeof value === "string" || typeof value === "number"
          ? new Date(value)
          : typeof (value as { seconds?: unknown })?.seconds === "number"
            ? new Date(Number((value as { seconds: number }).seconds) * 1000)
            : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  return format(date, "yyyy-MM-dd");
}

const correctRestockSchema = z.object({
  quantity: z.number().min(1, "Quantity must be at least 1"),
  restockDate: z.date({ required_error: "A restock date is required." }),
  remarks: z.string().max(1000, "Remarks too long").optional(),
  expiryDate: z
    .string()
    .optional()
    .refine(
      (v) => !v || v.trim() === "" || /^\d{4}-\d{2}-\d{2}$/.test(v.trim()),
      "Use YYYY-MM-DD"
    ),
});

function restockHistoryDate(value: RestockHistory["restockedAt"] | undefined): Date {
  if (!value) return new Date();
  if (typeof value === "string" || typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? new Date() : d;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? new Date() : value;
  }
  if (typeof value === "object" && value !== null && "seconds" in value) {
    return new Date(Number((value as { seconds: number }).seconds) * 1000);
  }
  return new Date();
}

const restockSchema = z.object({
  quantity: z.number().min(1, "Quantity must be at least 1"),
  restockDate: z.date({ required_error: "A restock date is required." }),
  remarks: z.string().max(1000, "Remarks too long").optional(),
  /** Optional calendar expiry (YYYY-MM-DD) for this restock lot — FEFO batches. */
  expiryDate: z
    .string()
    .optional()
    .refine(
      (v) => !v || /^\d{4}-\d{2}-\d{2}$/.test(v),
      "Use a valid expiry date"
    ),
});

const recycleSchema = z.object({
  quantity: z.number().min(1, "Quantity must be at least 1"),
  remarks: z.string().optional(),
});

const deleteSchema = z.object({
  reason: z.string().min(1, "Reason for deletion is required."),
});

const editLogSchema = z.object({
  reason: z.string().min(1, "Reason for editing is required."),
});

type UserRequestsTab =
  | "shipment"
  | "inventory"
  | "return"
  | "dispose"
  | "delete"
  | "quarantine";

function notificationTypeToTabValue(type: string): UserRequestsTab {
  if (type === "shipment_request") return "shipment";
  if (type === "inventory_request") return "inventory";
  if (type === "product_return") return "return";
  if (type === "dispose_request") return "dispose";
  if (type === "delete_request") return "delete";
  if (type === "quarantine_request") return "quarantine";
  return "shipment";
}

function getImageUrls(data: { imageUrl?: string; imageUrls?: string[] } | undefined): string[] {
  if (!data) return [];
  if (Array.isArray(data.imageUrls) && data.imageUrls.length > 0) return data.imageUrls;
  if (typeof data.imageUrl === "string" && data.imageUrl.length > 0) return [data.imageUrl];
  return [];
}

function InventoryAvatar({ item }: { item: InventoryItem & { inventoryType?: string } }) {
  const imageUrl = getImageUrls(item as any)[0];
  if (imageUrl) {
    return (
      <img
        src={imageUrl}
        alt={item.productName}
        className="h-9 w-9 rounded-md border object-cover"
      />
    );
  }

  if (item.inventoryType === "box") return <Archive className="h-9 w-9 rounded-md border p-2 text-muted-foreground" />;
  if (item.inventoryType === "pallet") return <Boxes className="h-9 w-9 rounded-md border p-2 text-muted-foreground" />;
  if (item.inventoryType === "container") return <Truck className="h-9 w-9 rounded-md border p-2 text-muted-foreground" />;
  return <ImageOff className="h-9 w-9 rounded-md border p-2 text-muted-foreground" />;
}

export function AdminInventoryManagement({
  selectedUser,
  inventory,
  shipped,
  loading,
  initialSection,
  initialRequestTab,
  initialRequestId,
}: AdminInventoryManagementProps) {
  const { toast } = useToast();
  const { user: authUser, userProfile: adminUser } = useAuth();
  const { showOrgBadges, labelForUser } = useOrganizationLabels();

  const syncShopifyInventoryIfNeeded = async (
    item: InventoryItem & { source?: string; shop?: string; shopifyVariantId?: string; shopifyInventoryItemId?: string },
    newQuantity: number,
    userId: string
  ) => {
    if (item.source !== "shopify" || !item.shop || !item.shopifyVariantId || !authUser) return;
    try {
      const token = await authUser.getIdToken();
      const res = await fetch("/api/shopify/sync-inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          userId,
          shop: item.shop,
          shopifyVariantId: item.shopifyVariantId,
          shopifyInventoryItemId: item.shopifyInventoryItemId,
          newQuantity,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({
          variant: "destructive",
          title: "PrepCorex updated; Shopify did not update",
          description: typeof data.error === "string" ? data.error : "Add write_inventory scope in Shopify app and re-connect the store.",
        });
      }
    } catch (e) {
      toast({
        variant: "destructive",
        title: "PrepCorex updated; Shopify did not update",
        description: e instanceof Error ? e.message : "Re-connect the store in Integrations if the app was updated.",
      });
    }
  };

  const syncWooCommerceInventoryIfNeeded = async (
    item: InventoryItem & {
      source?: string;
      woocommerceConnectionId?: string;
      woocommerceProductId?: string;
      woocommerceVariationId?: string;
    },
    newQuantity: number,
    userId: string
  ) => {
    if (
      item.source !== "woocommerce" ||
      !item.woocommerceConnectionId ||
      !item.woocommerceProductId ||
      !authUser
    ) {
      return;
    }
    try {
      const token = await authUser.getIdToken();
      const res = await fetch("/api/integrations/woocommerce/sync-inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          userId,
          connectionId: item.woocommerceConnectionId,
          productId: item.woocommerceProductId,
          variationId: item.woocommerceVariationId,
          newQuantity,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({
          variant: "destructive",
          title: "PrepCorex updated; WooCommerce did not update",
          description:
            typeof data.error === "string"
              ? data.error
              : "Check store REST API keys and Read/Write permission.",
        });
      }
    } catch (e) {
      toast({
        variant: "destructive",
        title: "PrepCorex updated; WooCommerce did not update",
        description: e instanceof Error ? e.message : "Re-connect the store in Integrations.",
      });
    }
  };

  const syncTikTokInventoryIfNeeded = async (
    item: InventoryItem & {
      source?: string;
      tiktokConnectionId?: string;
      tiktokProductId?: string;
      tiktokSkuId?: string;
      tiktokShopId?: string;
    },
    newQuantity: number,
    userId: string
  ) => {
    if (
      item.source !== "tiktok" ||
      !item.tiktokProductId ||
      !item.tiktokSkuId ||
      !authUser
    ) {
      return;
    }
    if (!item.tiktokConnectionId && !item.tiktokShopId) return;
    try {
      const token = await authUser.getIdToken();
      const res = await fetch("/api/tiktok/sync-inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          userId,
          connectionId: item.tiktokConnectionId,
          tiktokShopId: item.tiktokShopId,
          productId: item.tiktokProductId,
          skuId: item.tiktokSkuId,
          newQuantity,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({
          variant: "destructive",
          title: "PrepCorex updated; TikTok Shop did not update",
          description:
            [data.error, data.detail].filter(Boolean).join(" — ") ||
            "Enable product write / inventory scopes and re-connect TikTok.",
        });
      }
    } catch (e) {
      toast({
        variant: "destructive",
        title: "PrepCorex updated; TikTok Shop did not update",
        description: e instanceof Error ? e.message : "Re-connect TikTok in Integrations.",
      });
    }
  };

  const syncEtsyInventoryIfNeeded = async (
    item: InventoryItem & {
      source?: string;
      etsyConnectionId?: string;
      etsyListingId?: string;
      etsyShopId?: string;
    },
    newQuantity: number,
    userId: string
  ) => {
    if (item.source !== "etsy" || !item.etsyListingId || !authUser) return;
    if (!item.etsyConnectionId && !item.etsyShopId) return;
    try {
      const token = await authUser.getIdToken();
      const res = await fetch("/api/etsy/sync-inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          userId,
          connectionId: item.etsyConnectionId,
          etsyShopId: item.etsyShopId,
          listingId: item.etsyListingId,
          newQuantity,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({
          variant: "destructive",
          title: "PrepCorex updated; Etsy did not update",
          description:
            typeof data.error === "string"
              ? data.error
              : "Enable listings_w and re-connect Etsy.",
        });
      }
    } catch (e) {
      toast({
        variant: "destructive",
        title: "PrepCorex updated; Etsy did not update",
        description: e instanceof Error ? e.message : "Re-connect Etsy in Integrations.",
      });
    }
  };

  const syncExternalInventoryIfNeeded = async (
    item: InventoryItem,
    newQuantity: number,
    userId: string
  ) => {
    await syncShopifyInventoryIfNeeded(item as any, newQuantity, userId);
    await syncWooCommerceInventoryIfNeeded(item as any, newQuantity, userId);
    await syncTikTokInventoryIfNeeded(item as any, newQuantity, userId);
    await syncEtsyInventoryIfNeeded(item as any, newQuantity, userId);
  };

  const syncShopifyProductTitleIfNeeded = async (
    item: InventoryItem & { source?: string; shop?: string; shopifyProductId?: string },
    newTitle: string,
    userId: string
  ) => {
    if (item.source !== "shopify" || !item.shop || !item.shopifyProductId || !authUser) return;
    try {
      const token = await authUser.getIdToken();
      const res = await fetch("/api/shopify/update-product", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          userId,
          shop: item.shop,
          shopifyProductId: item.shopifyProductId,
          title: newTitle,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({
          variant: "destructive",
          title: "PrepCorex updated; Shopify product name did not update",
          description: typeof data.error === "string" ? data.error : "Add write_products scope and re-connect the store.",
        });
      }
    } catch (e) {
      toast({
        variant: "destructive",
        title: "PrepCorex updated; Shopify product name did not update",
        description: e instanceof Error ? e.message : "Re-connect the store in Integrations.",
      });
    }
  };

  const syncEbayInventoryIfNeeded = async (
    item: InventoryItem & { source?: string; ebayConnectionId?: string; ebayOfferId?: string; ebayListingId?: string },
    newQuantity: number,
    userId: string
  ) => {
    if (item.source !== "ebay" || !item.ebayConnectionId || !authUser) return;
    if (!item.ebayOfferId && !item.ebayListingId) return;
    try {
      const token = await authUser.getIdToken();
      const res = await fetch("/api/integrations/ebay/sync-inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          userId,
          connectionId: item.ebayConnectionId,
          offerId: item.ebayOfferId || undefined,
          listingId: item.ebayListingId || undefined,
          newQuantity,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({
          variant: "destructive",
          title: "PrepCorex updated; eBay did not update",
          description: typeof data.error === "string" ? data.error : "eBay quantity sync failed. Reconnect eBay in Integrations if needed.",
        });
      }
    } catch (e) {
      toast({
        variant: "destructive",
        title: "PrepCorex updated; eBay did not update",
        description: e instanceof Error ? e.message : "eBay sync failed.",
      });
    }
  };

  // Debug authentication state
  console.log("=== ADMIN INVENTORY MANAGEMENT DEBUG ===");
  console.log("Admin user:", adminUser);
  console.log("Admin user role:", adminUser?.role);
  console.log("Admin user UID:", adminUser?.uid);
  console.log("Selected user:", selectedUser);
  console.log("Inventory:", inventory);
  console.log("Loading:", loading);
  const [editingProduct, setEditingProduct] = useState<InventoryItem | null>(null);
  const [editUnitMeasurements, setEditUnitMeasurements] = useState<ProductUnitMeasurementDraft>({
    ...EMPTY_UNIT_MEASUREMENTS,
  });
  const [editExpiryDate, setEditExpiryDate] = useState("");
  const [restockingProduct, setRestockingProduct] = useState<InventoryItem | null>(null);
  const [correctingRestock, setCorrectingRestock] = useState<RestockHistory | null>(null);
  const [isCorrectingRestock, setIsCorrectingRestock] = useState(false);
  const [recyclingProduct, setRecyclingProduct] = useState<InventoryItem | null>(null);
  const [deletingProduct, setDeletingProduct] = useState<InventoryItem | null>(null);
  const [editingProductWithLog, setEditingProductWithLog] = useState<InventoryItem | null>(null);
  // Single state to track active section
  const [activeSection, setActiveSection] = useState<string>("current-inventory");
  const [moveInventoryItemId, setMoveInventoryItemId] = useState("");
  const [moveFromLocationId, setMoveFromLocationId] = useState("");
  const [moveToLocationId, setMoveToLocationId] = useState("");
  const [moveQuantity, setMoveQuantity] = useState(1);
  const [moveReason, setMoveReason] = useState("");
  const [isMovingInventory, setIsMovingInventory] = useState(false);
  const [moveItemPickerOpen, setMoveItemPickerOpen] = useState(false);
  const [moveItemSearchTerm, setMoveItemSearchTerm] = useState("");
  const [addInventoryMode, setAddInventoryMode] = useState<"quick" | "request">("quick");
  const [shipInventoryMode, setShipInventoryMode] = useState<"quick" | "request">("quick");
  const [userRequestsTab, setUserRequestsTab] = useState<UserRequestsTab>(
    initialRequestTab ? notificationTypeToTabValue(initialRequestTab) : "shipment"
  );
  // Dispose requests dedicated section sub-tab (requests | log)
  const [disposeRequestsSubTab, setDisposeRequestsSubTab] = useState<"requests" | "log">("requests");

  // Deep links: Notifications "Process" → user-requests; CRM invoice order link → shipped-orders
  useEffect(() => {
    if (initialSection === "user-requests") {
      setActiveSection("user-requests");
      if (initialRequestTab) {
        setUserRequestsTab(notificationTypeToTabValue(initialRequestTab));
      }
      return;
    }
    if (initialSection === "shipped-orders") {
      setActiveSection("shipped-orders");
    }
  }, [initialSection, initialRequestTab]);

  const [selectedRemarks, setSelectedRemarks] = useState<string>("");
  const [isRemarksDialogOpen, setIsRemarksDialogOpen] = useState(false);

  // Restock image upload (admin) state
  const [restockSelectedImages, setRestockSelectedImages] = useState<File[]>([]);
  const [restockImagePreviews, setRestockImagePreviews] = useState<{ file: File; preview: string }[]>([]);
  const [isUploadingRestockImages, setIsUploadingRestockImages] = useState(false);

  // Restock image viewer (shared between dialog and table preview)
  const [restockViewerUrls, setRestockViewerUrls] = useState<string[]>([]);
  const [restockViewerTitle, setRestockViewerTitle] = useState<string>("");
  const [isRestockViewerOpen, setIsRestockViewerOpen] = useState(false);
  const [detailsTitle, setDetailsTitle] = useState<string>("");
  const [detailsLines, setDetailsLines] = useState<string[]>([]);
  const [isDetailsDialogOpen, setIsDetailsDialogOpen] = useState(false);
  const [deleteLogsSearch, setDeleteLogsSearch] = useState("");
  const [editLogsSearch, setEditLogsSearch] = useState("");
  const [recycleSearch, setRecycleSearch] = useState("");
  const [deleteLogsDateFilter, setDeleteLogsDateFilter] = useState<string>("all");
  const [editLogsDateFilter, setEditLogsDateFilter] = useState<string>("all");
  const [recycleDateFilter, setRecycleDateFilter] = useState<string>("all");
  const [deleteRequestDialogOpen, setDeleteRequestDialogOpen] = useState(false);
  
  // Pagination states
  const [inventoryPage, setInventoryPage] = useState(1);
  const [restockHistoryPage, setRestockHistoryPage] = useState(1);
  const [deleteLogsPage, setDeleteLogsPage] = useState(1);
  const [editLogsPage, setEditLogsPage] = useState(1);
  const [recyclePage, setRecyclePage] = useState(1);
  const itemsPerPage = 10;
  const inventoryItemsPerPage = 20; // compact list view: show more rows per page

  // Invoice range selection for generating invoice over specific dates
  const [invoiceFromDate, setInvoiceFromDate] = useState<Date | undefined>();
  const [invoiceToDate, setInvoiceToDate] = useState<Date | undefined>();
  const [outboundInvoiceShipments, setOutboundInvoiceShipments] = useState<ShippedItem[]>([]);
  const [outboundInvoiceOpen, setOutboundInvoiceOpen] = useState(false);

  // Fetch restock history
  const { data: restockHistory, loading: restockHistoryLoading } = useCollection<RestockHistory>(
    selectedUser ? `users/${selectedUser.uid}/restockHistory` : ""
  );

  // Fetch recycled items
  const { data: recycledShipped, loading: recycledShippedLoading } = useCollection<RecycledShippedItem>(
    selectedUser ? `users/${selectedUser.uid}/recycledShipped` : ""
  );

  const { data: recycledRestockHistory, loading: recycledRestockHistoryLoading } = useCollection<RecycledRestockHistory>(
    selectedUser ? `users/${selectedUser.uid}/recycledRestockHistory` : ""
  );

  const { data: recycledInventory, loading: recycledInventoryLoading } = useCollection<RecycledInventoryItem>(
    selectedUser ? `users/${selectedUser.uid}/recycledInventory` : ""
  );

  // Fetch delete logs
  const { data: deleteLogs, loading: deleteLogsLoading } = useCollection<DeleteLog>(
    selectedUser ? `users/${selectedUser.uid}/deleteLogs` : ""
  );

  const { data: deleteRequests } = useCollection<DeleteRequest>(
    selectedUser ? deleteRequestsPath(selectedUser.uid) : ""
  );
  const pendingDeleteIds = useMemo(
    () => pendingDeleteProductIds(deleteRequests),
    [deleteRequests]
  );

  // Fetch edit logs
  const { data: editLogs, loading: editLogsLoading } = useCollection<EditLog>(
    selectedUser ? `users/${selectedUser.uid}/editLogs` : ""
  );
  const { data: locationDocs } = useOrgScopedLocations<InventoryLocationDoc>();
  const { data: inventoryTransfers } = useCollection<InventoryTransfer>(
    selectedUser ? `users/${selectedUser.uid}/inventoryTransfers` : ""
  );

  const activeLocations = useMemo(
    () => locationDocs.filter((loc) => loc.active !== false),
    [locationDocs]
  );
  const movableInventory = useMemo(
    () =>
      inventory
        .filter((item) => Number(item.quantity) > 0)
        .sort((a, b) => (a.productName || "").localeCompare(b.productName || "")),
    [inventory]
  );
  const selectedMoveItem = useMemo(
    () => movableInventory.find((item) => item.id === moveInventoryItemId) || null,
    [movableInventory, moveInventoryItemId]
  );
  const sortedTransferLogs = useMemo(() => {
    const toMs = (value: any) => {
      if (!value) return 0;
      if (typeof value === "string") return new Date(value).getTime();
      if (typeof value === "object" && "seconds" in value) return Number(value.seconds) * 1000;
      if (value instanceof Date) return value.getTime();
      return 0;
    };
    return [...inventoryTransfers].sort((a, b) => toMs((b as any).movedAt) - toMs((a as any).movedAt));
  }, [inventoryTransfers]);
  
  // Search and filter states
  const [inventorySearch, setInventorySearch] = useState("");
  const [inventoryStatusFilter, setInventoryStatusFilter] = useState<string>("all");
  const [inventoryDateFilter, setInventoryDateFilter] = useState<string>("all");
  const [inventorySortBy, setInventorySortBy] = useState<string>("date-desc");
  const [inventoryFromDate, setInventoryFromDate] = useState<Date | undefined>();
  const [inventoryToDate, setInventoryToDate] = useState<Date | undefined>();
  const [restockDateFilter, setRestockDateFilter] = useState<string>("all");
  const [restockSearch, setRestockSearch] = useState("");
  const [restockFromDate, setRestockFromDate] = useState<Date | undefined>(undefined);
  const [restockToDate, setRestockToDate] = useState<Date | undefined>(undefined);
  const [deleteLogsFromDate, setDeleteLogsFromDate] = useState<Date | undefined>(undefined);
  const [deleteLogsToDate, setDeleteLogsToDate] = useState<Date | undefined>(undefined);
  const [editLogsFromDate, setEditLogsFromDate] = useState<Date | undefined>(undefined);
  const [editLogsToDate, setEditLogsToDate] = useState<Date | undefined>(undefined);

  useEffect(() => {
    if (!selectedMoveItem) {
      setMoveFromLocationId("");
      setMoveToLocationId("");
      setMoveQuantity(1);
      return;
    }
    setMoveFromLocationId((selectedMoveItem as any).locationId || "");
    setMoveToLocationId("");
    setMoveQuantity(1);
  }, [selectedMoveItem]);

  const editForm = useForm<z.infer<typeof editProductSchema>>({
    resolver: zodResolver(editProductSchema),
    defaultValues: {
      productName: "",
      quantity: 0,
    },
  });

  const restockForm = useForm<z.infer<typeof restockSchema>>({
    resolver: zodResolver(restockSchema),
    defaultValues: {
      quantity: 1,
      restockDate: new Date(),
      remarks: "",
      expiryDate: "",
    },
  });

  const correctRestockForm = useForm<z.infer<typeof correctRestockSchema>>({
    resolver: zodResolver(correctRestockSchema),
    defaultValues: {
      quantity: 1,
      restockDate: new Date(),
      remarks: "",
      expiryDate: "",
    },
  });

  const recycleForm = useForm<z.infer<typeof recycleSchema>>({
    resolver: zodResolver(recycleSchema),
    defaultValues: {
      quantity: 1,
      remarks: "",
    },
  });

  const deleteForm = useForm<z.infer<typeof deleteSchema>>({
    resolver: zodResolver(deleteSchema),
    defaultValues: {
      reason: "",
    },
  });

  const editLogForm = useForm<z.infer<typeof editLogSchema>>({
    resolver: zodResolver(editLogSchema),
    defaultValues: {
      reason: "",
    },
  });

  const handleEditProduct = (product: InventoryItem) => {
    setEditingProduct(product);
    editForm.setValue("productName", product.productName);
    editForm.setValue("quantity", product.quantity);
    setEditUnitMeasurements(draftFromMeasurementSource(product as unknown as Record<string, unknown>));
    setEditExpiryDate(toDateInputValue(product.expiryDate));
  };

  const handleRestockProduct = (product: InventoryItem) => {
    setRestockingProduct(product);
    restockForm.reset({ quantity: 1, restockDate: new Date(), remarks: "", expiryDate: "" });
    setRestockSelectedImages([]);
    setRestockImagePreviews([]);
  };

  const compressRestockImage = async (file: File): Promise<File> => {
    const options = {
      maxSizeMB: 1,
      maxWidthOrHeight: 1920,
      useWebWorker: true,
      fileType: file.type,
    };
    try {
      return await imageCompression(file, options);
    } catch (error) {
      console.error("Error compressing restock image:", error);
      throw error;
    }
  };

  const handleRestockImageSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0) return;

    const MAX_IMAGES = 10;
    const currentCount = restockImagePreviews.length;
    const remainingSlots = Math.max(0, MAX_IMAGES - currentCount);
    if (remainingSlots <= 0) {
      toast({
        variant: "destructive",
        title: "Limit Reached",
        description: `You can attach up to ${MAX_IMAGES} pictures per restock.`,
      });
      event.target.value = "";
      return;
    }

    const validFiles: File[] = [];
    const newPreviews: { file: File; preview: string }[] = [];

    for (let i = 0; i < files.length && validFiles.length < remainingSlots; i++) {
      const file = files[i];
      if (!file.type.startsWith("image/")) {
        toast({
          variant: "destructive",
          title: "Invalid File",
          description: `${file.name} is not an image. Skipping.`,
        });
        continue;
      }
      if (file.size > 10 * 1024 * 1024) {
        toast({
          variant: "destructive",
          title: "File Too Large",
          description: `${file.name} is over 10 MB. Skipping.`,
        });
        continue;
      }
      validFiles.push(file);
      const reader = new FileReader();
      reader.onloadend = () => {
        newPreviews.push({ file, preview: reader.result as string });
        if (newPreviews.length === validFiles.length) {
          setRestockSelectedImages(prev => [...prev, ...validFiles]);
          setRestockImagePreviews(prev => [...prev, ...newPreviews]);
        }
      };
      reader.readAsDataURL(file);
    }

    if (files.length > remainingSlots) {
      toast({
        title: "Some Pictures Skipped",
        description: `Only ${remainingSlots} more picture(s) could be added (max ${MAX_IMAGES}).`,
      });
    }

    event.target.value = "";
  };

  const handleRestockImageRemove = (index: number) => {
    setRestockSelectedImages(prev => prev.filter((_, i) => i !== index));
    setRestockImagePreviews(prev => prev.filter((_, i) => i !== index));
  };

  const uploadRestockImages = async (ownerUserId: string): Promise<string[]> => {
    if (restockSelectedImages.length === 0) return [];
    const uploadedUrls: string[] = [];
    setIsUploadingRestockImages(true);
    try {
      for (const file of restockSelectedImages) {
        try {
          const compressed = await compressRestockImage(file);
          if (compressed.size > 1024 * 1024) {
            toast({
              variant: "destructive",
              title: "Compression Failed",
              description: `${file.name} could not be compressed below 1 MB. Skipping.`,
            });
            continue;
          }
          const path = `restock-images/${ownerUserId}/${Date.now()}_${compressed.name}`;
          const storageRef = ref(storage, path);
          await uploadBytes(storageRef, compressed);
          const url = await getDownloadURL(storageRef);
          uploadedUrls.push(url);
        } catch (err: any) {
          console.error("Restock image upload failed:", err);
          toast({
            variant: "destructive",
            title: "Upload Failed",
            description: `Failed to upload ${file.name}: ${err?.message || "Unknown error"}`,
          });
        }
      }
    } finally {
      setIsUploadingRestockImages(false);
    }
    return uploadedUrls;
  };

  const openRestockImageViewer = (urls: string[], title: string) => {
    if (!urls || urls.length === 0) return;
    setRestockViewerUrls(urls);
    setRestockViewerTitle(title);
    setIsRestockViewerOpen(true);
  };

  const handleRecycleProduct = (product: InventoryItem) => {
    setRecyclingProduct(product);
    recycleForm.setValue("quantity", 1);
    recycleForm.setValue("remarks", "");
  };

  const handleDeleteProduct = (product: InventoryItem) => {
    setDeletingProduct(product);
    deleteForm.setValue("reason", "");
  };

  const handleEditProductWithLog = (product: InventoryItem) => {
    setEditingProductWithLog(product);
    editForm.reset({
      productName: product.productName,
      quantity: product.quantity,
    });
    setEditUnitMeasurements(
      draftFromMeasurementSource(product as unknown as Record<string, unknown>)
    );
    setEditExpiryDate(toDateInputValue(product.expiryDate));
    editLogForm.reset({ reason: "" });
  };

  const handleRemarksClick = (remarks: string) => {
    setSelectedRemarks(remarks);
    setIsRemarksDialogOpen(true);
  };

  const handleDetailsClick = (title: string, lines: string[]) => {
    setDetailsTitle(title);
    setDetailsLines(lines);
    setIsDetailsDialogOpen(true);
  };

  const handleMoveInventory = async () => {
    if (!selectedUser || !adminUser || !moveInventoryItemId) return;
    if (!moveFromLocationId || !moveToLocationId) {
      toast({
        variant: "destructive",
        title: "Select locations",
        description: "Please select both From and To locations.",
      });
      return;
    }
    if (moveFromLocationId === moveToLocationId) {
      toast({
        variant: "destructive",
        title: "Invalid destination",
        description: "From and To locations must be different.",
      });
      return;
    }
    const qty = Math.max(1, Number(moveQuantity) || 0);
    if (!Number.isFinite(qty) || qty <= 0) {
      toast({
        variant: "destructive",
        title: "Invalid quantity",
        description: "Please enter a valid quantity to move.",
      });
      return;
    }

    setIsMovingInventory(true);
    try {
      const sourceRef = doc(db, `users/${selectedUser.uid}/inventory`, moveInventoryItemId);
      const sourceSnap = await getDoc(sourceRef);
      if (!sourceSnap.exists()) {
        throw new Error("Selected inventory item no longer exists.");
      }
      const sourceData = sourceSnap.data() as any;
      const availableQty = Number(sourceData.quantity) || 0;
      const buildLocationQuantities = () => {
        const fallbackSource = String(sourceData.locationId || moveFromLocationId || "").trim();
        const incoming = sourceData.locationQuantities;
        const normalized: Record<string, number> = {};
        if (incoming && typeof incoming === "object") {
          for (const [key, value] of Object.entries(incoming as Record<string, unknown>)) {
            const id = String(key || "").trim();
            const qtyValue = Number(value);
            if (!id || !Number.isFinite(qtyValue) || qtyValue <= 0) continue;
            normalized[id] = qtyValue;
          }
        }
        const sum = Object.values(normalized).reduce((acc, n) => acc + n, 0);
        if (sum <= 0 && fallbackSource) {
          normalized[fallbackSource] = availableQty;
          return normalized;
        }
        if (sum < availableQty && fallbackSource) {
          normalized[fallbackSource] = (normalized[fallbackSource] || 0) + (availableQty - sum);
        }
        return normalized;
      };

      const locationQuantities = buildLocationQuantities();
      const fromAvailable = Number(locationQuantities[moveFromLocationId] || 0);
      if (fromAvailable <= 0) {
        throw new Error("Selected source location has no available quantity for this item.");
      }
      if (qty > fromAvailable) {
        throw new Error(`Only ${fromAvailable} units are available in selected source location.`);
      }

      const fromLocationName =
        activeLocations.find((loc) => loc.id === moveFromLocationId)?.name || moveFromLocationId;
      const toLocationName =
        activeLocations.find((loc) => loc.id === moveToLocationId)?.name || moveToLocationId;

      locationQuantities[moveFromLocationId] = Math.max(0, fromAvailable - qty);
      if (locationQuantities[moveFromLocationId] <= 0) {
        delete locationQuantities[moveFromLocationId];
      }
      locationQuantities[moveToLocationId] = Number(locationQuantities[moveToLocationId] || 0) + qty;

      const nextPrimaryLocationId =
        (sourceData.locationId && locationQuantities[sourceData.locationId] ? sourceData.locationId : "") ||
        Object.keys(locationQuantities)[0] ||
        moveToLocationId;

      // Keep one inventory row for the user; only internal location allocation changes.
      await updateDoc(sourceRef, {
        locationId: nextPrimaryLocationId,
        locationQuantities,
        updatedAt: new Date(),
      });

      await addDoc(collection(db, `users/${selectedUser.uid}/inventoryTransfers`), {
        inventoryId: moveInventoryItemId,
        productName: sourceData.productName || selectedMoveItem?.productName || "Unknown Product",
        sku: sourceData.sku || "",
        quantity: qty,
        fromLocationId: moveFromLocationId,
        toLocationId: moveToLocationId,
        fromLocationName,
        toLocationName,
        reason: moveReason.trim(),
        movedBy: adminUser.name || adminUser.email || "Admin",
        movedAt: new Date(),
      });

      toast({
        title: "Inventory moved",
        description: `${qty} units moved successfully.`,
      });
      setMoveReason("");
      setMoveToLocationId("");
      setMoveQuantity(1);
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Move failed",
        description: error?.message || "Failed to move inventory.",
      });
    } finally {
      setIsMovingInventory(false);
    }
  };

  const onEditSubmit = async (values: z.infer<typeof editProductSchema>) => {
    if (!editingProduct || !selectedUser) return;

    try {
      const productRef = doc(db, `users/${selectedUser.uid}/inventory`, editingProduct.id);
      const measurementPatch = measurementFieldsForWrite(editUnitMeasurements);
      const expiryDate = editExpiryDate.trim()
        ? Timestamp.fromDate(new Date(`${editExpiryDate.trim()}T12:00:00`))
        : null;
      await updateDoc(productRef, {
        productName: values.productName,
        quantity: values.quantity,
        status: values.quantity > 0 ? "In Stock" : "Out of Stock",
        expiryDate,
        unitLengthIn: measurementPatch.unitLengthIn ?? null,
        unitWidthIn: measurementPatch.unitWidthIn ?? null,
        unitHeightIn: measurementPatch.unitHeightIn ?? null,
        unitWeightLb: measurementPatch.unitWeightLb ?? null,
      });
      await syncExternalInventoryIfNeeded(editingProduct as any, values.quantity, selectedUser.uid);
      if (values.productName && (editingProduct as any).productName !== values.productName) {
        await syncShopifyProductTitleIfNeeded(editingProduct as any, values.productName, selectedUser.uid);
      }

      toast({
        title: "Success",
        description: "Product updated successfully!",
      });
      setEditingProduct(null);
      setEditUnitMeasurements({ ...EMPTY_UNIT_MEASUREMENTS });
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to update product.",
      });
    }
  };

  const onRestockSubmit = async (values: z.infer<typeof restockSchema>) => {
    if (!restockingProduct || !selectedUser || !adminUser) return;

    try {
      const uploadedImageUrls = await uploadRestockImages(selectedUser.uid);

      const productRef = doc(db, `users/${selectedUser.uid}/inventory`, restockingProduct.id);
      const productSnap = await getDoc(productRef);
      if (!productSnap.exists()) {
        throw new Error("Product not found");
      }
      const currentData = productSnap.data() as InventoryItem;
      const previousQuantity = Number(currentData.quantity) || 0;
      const newQuantity = previousQuantity + values.quantity;
      const lotExpiry = expiryBatchIso(values.expiryDate?.trim() || null);
      
      const receivingDateTimestamp = Timestamp.fromDate(values.restockDate);

      const inventoryPatch: Record<string, unknown> = {
        quantity: newQuantity,
        status: "In Stock",
        updatedAt: Timestamp.now(),
        // Match request-based restock: bump receiving date when stock is added.
        receivingDate: receivingDateTimestamp,
      };

      // FEFO: when admin sets an expiry on this restock, merge a dated batch.
      if (lotExpiry && values.quantity > 0) {
        const prevBatches = seedExpiryBatchesFromLegacy(
          currentData.expiryBatches as ExpiryBatch[] | undefined,
          previousQuantity,
          currentData.expiryDate
        );
        const batches = mergeExpiryBatch(prevBatches, {
          expiry: lotExpiry,
          quantity: values.quantity,
          lot: null,
          requestId: null,
        });
        inventoryPatch.expiryBatches = batches;
        const earliest = earliestExpiryFromBatches(batches);
        inventoryPatch.expiryDate = earliest
          ? Timestamp.fromDate(new Date(`${earliest}T12:00:00`))
          : null;
      }

      await updateDoc(productRef, inventoryPatch);
      await syncExternalInventoryIfNeeded(restockingProduct as any, newQuantity, selectedUser.uid);
      await syncEbayInventoryIfNeeded(restockingProduct as any, newQuantity, selectedUser.uid);

      // Record restock history with selected date
      const restockHistoryRef = collection(db, `users/${selectedUser.uid}/restockHistory`);
      const remarksTrimmed = (values.remarks || "").trim();
      const historyPayload: Record<string, unknown> = {
        productId: restockingProduct.id,
        productName: restockingProduct.productName,
        previousQuantity: previousQuantity,
        restockedQuantity: values.quantity,
        newQuantity: newQuantity,
        restockedBy: adminUser.name || "Admin",
        restockedAt: values.restockDate, // Use selected date instead of new Date()
      };
      if (remarksTrimmed.length > 0) historyPayload.remarks = remarksTrimmed;
      if (uploadedImageUrls.length > 0) historyPayload.imageUrls = uploadedImageUrls;
      if (lotExpiry) historyPayload.expiryDate = lotExpiry;
      await addDoc(restockHistoryRef, historyPayload);

      toast({
        title: "Success",
        description: lotExpiry
          ? `Restocked ${values.quantity} (expiry ${lotExpiry}). New total: ${newQuantity}`
          : `Product restocked! Previous: ${previousQuantity}, Added: ${values.quantity}, New Total: ${newQuantity}`,
      });
      setRestockingProduct(null);
      restockForm.reset({ quantity: 1, restockDate: new Date(), remarks: "", expiryDate: "" });
      setRestockSelectedImages([]);
      setRestockImagePreviews([]);
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to restock product.",
      });
    }
  };

  const onRecycleSubmit = async (values: z.infer<typeof recycleSchema>) => {
    if (!recyclingProduct) return;

    try {
      console.log("Recycle form submitted with values:", values);
      await handleRecycleInventoryItem(recyclingProduct, values.quantity, values.remarks);
      setRecyclingProduct(null);
      recycleForm.reset();
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to recycle product.",
      });
    }
  };

  const onDeleteSubmit = async (values: z.infer<typeof deleteSchema>) => {
    if (!deletingProduct || !selectedUser || !adminUser) return;

    try {
      // Log the deletion
      const deleteLogRef = collection(db, `users/${selectedUser.uid}/deleteLogs`);
      await addDoc(deleteLogRef, {
        productName: deletingProduct.productName,
        quantity: deletingProduct.quantity,
        dateAdded: deletingProduct.dateAdded,
        status: deletingProduct.status,
        deletedAt: new Date(),
        deletedBy: adminUser.name || "Admin",
        reason: values.reason,
      });

      // Delete the product
      const productRef = doc(db, `users/${selectedUser.uid}/inventory`, deletingProduct.id);
      await deleteDoc(productRef);
      await syncExternalInventoryIfNeeded(deletingProduct as any, 0, selectedUser.uid);

      toast({
        title: "Success",
        description: `Product "${deletingProduct.productName}" deleted successfully!`,
      });
      setDeletingProduct(null);
      deleteForm.reset();
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to delete product.",
      });
    }
  };

  const onEditWithLogSubmit = async (values: z.infer<typeof editLogSchema>) => {
    if (!editingProductWithLog || !selectedUser || !adminUser) return;

    try {
      // Get current product data
      const productRef = doc(db, `users/${selectedUser.uid}/inventory`, editingProductWithLog.id);
      const productDoc = await getDoc(productRef);
      
      if (!productDoc.exists()) {
        throw new Error("Product not found");
      }

      const currentData = productDoc.data() as Omit<InventoryItem, 'id'>;
      const previousProductName = currentData.productName;
      const previousQuantity = currentData.quantity;
      const previousStatus = currentData.status;

      // Update the product
      const newQty = editForm.getValues("quantity");
      const newStatus = newQty > 0 ? "In Stock" : "Out of Stock";
      const measurementPatch = measurementFieldsForWrite(editUnitMeasurements);
      const expiryDate = editExpiryDate.trim()
        ? Timestamp.fromDate(new Date(`${editExpiryDate.trim()}T12:00:00`))
        : null;
      const metadataPatch = {
        expiryDate,
        unitLengthIn: measurementPatch.unitLengthIn ?? null,
        unitWidthIn: measurementPatch.unitWidthIn ?? null,
        unitHeightIn: measurementPatch.unitHeightIn ?? null,
        unitWeightLb: measurementPatch.unitWeightLb ?? null,
      };
      await updateDoc(productRef, {
        productName: editForm.getValues("productName"),
        quantity: newQty,
        status: newStatus,
        ...metadataPatch,
      });
      const sourceRequestId = String(currentData.sourceRequestId || "").trim();
      if (sourceRequestId) {
        await updateDoc(
          doc(db, `users/${selectedUser.uid}/inventoryRequests`, sourceRequestId),
          metadataPatch
        );
      }
      await syncExternalInventoryIfNeeded(editingProductWithLog as any, newQty, selectedUser.uid);
      if (previousProductName !== editForm.getValues("productName")) {
        await syncShopifyProductTitleIfNeeded(editingProductWithLog as any, editForm.getValues("productName"), selectedUser.uid);
      }

      // Log the edit
      const editLogRef = collection(db, `users/${selectedUser.uid}/editLogs`);
      const editLogData: any = {
        productName: editForm.getValues("productName"),
        previousQuantity: previousQuantity,
        newQuantity: editForm.getValues("quantity"),
        previousStatus: previousStatus,
        newStatus: newStatus,
        dateAdded: editingProductWithLog.dateAdded,
        editedAt: new Date(),
        editedBy: adminUser.name || "Admin",
        reason: values.reason,
        previousExpiryDate: currentData.expiryDate ?? null,
        newExpiryDate: expiryDate,
        previousUnitMeasurements: {
          unitLengthIn: currentData.unitLengthIn ?? null,
          unitWidthIn: currentData.unitWidthIn ?? null,
          unitHeightIn: currentData.unitHeightIn ?? null,
          unitWeightLb: currentData.unitWeightLb ?? null,
        },
        newUnitMeasurements: {
          unitLengthIn: metadataPatch.unitLengthIn,
          unitWidthIn: metadataPatch.unitWidthIn,
          unitHeightIn: metadataPatch.unitHeightIn,
          unitWeightLb: metadataPatch.unitWeightLb,
        },
      };

      // Only include previousProductName if it actually changed
      if (previousProductName !== editForm.getValues("productName")) {
        editLogData.previousProductName = previousProductName;
      }

      await addDoc(editLogRef, editLogData);

      toast({
        title: "Success",
        description: `Product "${editForm.getValues("productName")}" updated successfully!`,
      });
      setEditingProductWithLog(null);
      setEditExpiryDate("");
      setEditUnitMeasurements({ ...EMPTY_UNIT_MEASUREMENTS });
      editLogForm.reset();
      editForm.reset();
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to update product.",
      });
    }
  };

  const resolveInventoryForRestockHistory = (restockItem: RestockHistory): InventoryItem | null => {
    if (restockItem.productId) {
      const byId = inventory.find((item) => item.id === restockItem.productId);
      if (byId) return byId;
    }
    const name = (restockItem.productName || "").trim().toLowerCase();
    if (!name) return null;
    const matches = inventory.filter(
      (item) => (item.productName || "").trim().toLowerCase() === name
    );
    if (matches.length === 1) return matches[0]!;
    return null;
  };

  const openCorrectRestock = (restockItem: RestockHistory) => {
    setCorrectingRestock(restockItem);
    setActiveSection("restock-history");
    correctRestockForm.reset({
      quantity: Math.max(1, Number(restockItem.restockedQuantity) || 1),
      restockDate: restockHistoryDate(restockItem.restockedAt),
      remarks: restockItem.remarks || "",
      expiryDate: expiryBatchIso(restockItem.expiryDate) || "",
    });
  };

  const handleCorrectLastRestock = (product: InventoryItem) => {
    const productId = String(product.id || "").trim();
    const productName = (product.productName || "").trim().toLowerCase();
    const matches = restockHistory.filter((row) => {
      if (productId && row.productId && row.productId === productId) return true;
      return (row.productName || "").trim().toLowerCase() === productName;
    });
    if (matches.length === 0) {
      toast({
        variant: "destructive",
        title: "No restock to correct",
        description: `No restock history found for "${product.productName}". Use Restock first, or open Restock Summary.`,
      });
      return;
    }
    matches.sort(
      (a, b) => restockHistoryDate(b.restockedAt).getTime() - restockHistoryDate(a.restockedAt).getTime()
    );
    openCorrectRestock(matches[0]!);
  };

  const onCorrectRestockSubmit = async (values: z.infer<typeof correctRestockSchema>) => {
    if (!correctingRestock || !selectedUser || !adminUser) return;

    const product = resolveInventoryForRestockHistory(correctingRestock);
    if (!product) {
      toast({
        variant: "destructive",
        title: "Cannot correct",
        description:
          "Could not match this restock to one inventory product. Open the product and edit quantity manually, or restock again after linking.",
      });
      return;
    }

    const oldRestockQty = Math.max(0, Math.floor(Number(correctingRestock.restockedQuantity) || 0));
    const newRestockQty = Math.max(1, Math.floor(Number(values.quantity) || 0));
    const oldExpiry = expiryBatchIso(correctingRestock.expiryDate);
    const newExpiry = expiryBatchIso(values.expiryDate?.trim() || null);
    const qtyDelta = newRestockQty - oldRestockQty;
    const oldRestockDateMs = restockHistoryDate(correctingRestock.restockedAt).getTime();
    const newRestockDate = values.restockDate instanceof Date ? values.restockDate : new Date(values.restockDate);
    const newRestockDateMs = newRestockDate.getTime();
    const dateChanged =
      Number.isFinite(newRestockDateMs) && Math.abs(newRestockDateMs - oldRestockDateMs) > 1000;

    if (qtyDelta === 0 && oldExpiry === newExpiry && !dateChanged) {
      const remarksTrimmed = (values.remarks || "").trim();
      const prevRemarks = (correctingRestock.remarks || "").trim();
      if (remarksTrimmed === prevRemarks) {
        toast({ title: "No changes", description: "Nothing to update on this restock." });
        return;
      }
    }

    setIsCorrectingRestock(true);
    try {
      const productRef = doc(db, `users/${selectedUser.uid}/inventory`, product.id);
      const productSnap = await getDoc(productRef);
      if (!productSnap.exists()) {
        throw new Error("Product not found in inventory");
      }
      const currentData = productSnap.data() as InventoryItem;
      const currentQty = Math.max(0, Number(currentData.quantity) || 0);
      const nextQty = currentQty + qtyDelta;
      if (nextQty < 0) {
        throw new Error(
          `Correction would make inventory negative (current ${currentQty}, delta ${qtyDelta}).`
        );
      }

      let batches: ExpiryBatch[] = seedExpiryBatchesFromLegacy(
        currentData.expiryBatches as ExpiryBatch[] | undefined,
        currentQty,
        currentData.expiryDate
      );

      if (oldExpiry || newExpiry) {
        if (oldExpiry && newExpiry && oldExpiry === newExpiry) {
          batches = adjustExpiryBatchQuantity(batches, {
            expiry: oldExpiry,
            quantityDelta: qtyDelta,
          });
        } else {
          if (oldExpiry && oldRestockQty > 0) {
            batches = adjustExpiryBatchQuantity(batches, {
              expiry: oldExpiry,
              quantityDelta: -oldRestockQty,
            });
          }
          if (newExpiry && newRestockQty > 0) {
            batches = mergeExpiryBatch(batches, {
              expiry: newExpiry,
              quantity: newRestockQty,
              lot: null,
              requestId: null,
            });
          }
        }
      }

      const earliest = earliestExpiryFromBatches(batches);
      const receivingDateTimestamp = Timestamp.fromDate(newRestockDate);
      const inventoryPatch: Record<string, unknown> = {
        quantity: nextQty,
        status: nextQty > 0 ? "In Stock" : "Out of Stock",
        updatedAt: Timestamp.now(),
        // Keep inventory receiving date aligned with corrected restock date.
        receivingDate: receivingDateTimestamp,
      };
      if (oldExpiry || newExpiry || Array.isArray(currentData.expiryBatches)) {
        inventoryPatch.expiryBatches = batches;
        inventoryPatch.expiryDate = earliest
          ? Timestamp.fromDate(new Date(`${earliest}T12:00:00`))
          : null;
      }

      await updateDoc(productRef, inventoryPatch);
      await syncExternalInventoryIfNeeded(product as any, nextQty, selectedUser.uid);
      await syncEbayInventoryIfNeeded(product as any, nextQty, selectedUser.uid);

      const previousQuantity = Math.max(0, Number(correctingRestock.previousQuantity) || 0);
      const historyPatch: Record<string, unknown> = {
        productId: product.id,
        restockedQuantity: newRestockQty,
        newQuantity: previousQuantity + newRestockQty,
        restockedAt: receivingDateTimestamp,
        correctedAt: Timestamp.now(),
        correctedBy: adminUser.name || "Admin",
      };
      if (newExpiry) historyPatch.expiryDate = newExpiry;
      else historyPatch.expiryDate = null;

      const remarksTrimmed = (values.remarks || "").trim();
      if (remarksTrimmed) historyPatch.remarks = remarksTrimmed;
      else historyPatch.remarks = null;

      await updateDoc(
        doc(db, `users/${selectedUser.uid}/restockHistory`, correctingRestock.id),
        historyPatch
      );

      toast({
        title: "Restock corrected",
        description: `"${product.productName}" history updated in place. Inventory qty is now ${nextQty}.`,
      });
      setCorrectingRestock(null);
      correctRestockForm.reset({ quantity: 1, restockDate: new Date(), remarks: "", expiryDate: "" });
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Correction failed",
        description: error?.message || "Failed to correct restock.",
      });
    } finally {
      setIsCorrectingRestock(false);
    }
  };

  const handleDeleteRestockHistory = async (restockItem: RestockHistory) => {
    if (!selectedUser) return;

    try {
      const restockRef = doc(db, `users/${selectedUser.uid}/restockHistory`, restockItem.id);
      await deleteDoc(restockRef);

      toast({
        title: "Success",
        description: `Restock history for "${restockItem.productName}" deleted successfully!`,
      });
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to delete restock history.",
      });
    }
  };

  const handleDeleteShippedOrder = async (shippedItem: ShippedItem) => {
    if (!selectedUser) return;

    try {
      const shippedRef = doc(db, `users/${selectedUser.uid}/shipped`, shippedItem.id);
      await deleteDoc(shippedRef);

      toast({
        title: "Success",
        description: `Shipped order for "${shippedItem.productName}" deleted successfully!`,
      });
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to delete shipped order.",
      });
    }
  };

  const handleRecycleShippedOrder = async (shippedItem: ShippedItem) => {
    if (!selectedUser || !adminUser) return;

    try {
      // Add to recycled collection
      const recycledRef = collection(db, `users/${selectedUser.uid}/recycledShipped`);
      await addDoc(recycledRef, {
        ...shippedItem,
        recycledAt: new Date(),
        recycledBy: adminUser.name || "Admin",
      });

      // Delete from original collection
      const shippedRef = doc(db, `users/${selectedUser.uid}/shipped`, shippedItem.id);
      await deleteDoc(shippedRef);

      toast({
        title: "Success",
        description: `Shipped order for "${shippedItem.productName}" moved to recycle bin!`,
      });
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to recycle shipped order.",
      });
    }
  };

  const handleRecycleRestockHistory = async (restockItem: RestockHistory) => {
    if (!selectedUser || !adminUser) return;

    try {
      // Add to recycled collection
      const recycledRef = collection(db, `users/${selectedUser.uid}/recycledRestockHistory`);
      await addDoc(recycledRef, {
        ...restockItem,
        recycledAt: new Date(),
        recycledBy: adminUser.name || "Admin",
      });

      // Delete from original collection
      const restockRef = doc(db, `users/${selectedUser.uid}/restockHistory`, restockItem.id);
      await deleteDoc(restockRef);

      toast({
        title: "Success",
        description: `Restock history for "${restockItem.productName}" moved to recycle bin!`,
      });
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to recycle restock history.",
      });
    }
  };

  const handleRestoreShippedOrder = async (recycledItem: RecycledShippedItem) => {
    if (!selectedUser || !adminUser) return;

    try {
      // Add back to original collection
      const shippedRef = collection(db, `users/${selectedUser.uid}/shipped`);
      await addDoc(shippedRef, {
        productName: recycledItem.productName,
        date: recycledItem.date,
        shippedQty: recycledItem.shippedQty,
        remainingQty: recycledItem.remainingQty,
        packOf: recycledItem.packOf,
        remarks: recycledItem.remarks,
      });

      // Delete from recycled collection
      const recycledRef = doc(db, `users/${selectedUser.uid}/recycledShipped`, recycledItem.id);
      await deleteDoc(recycledRef);

      toast({
        title: "Success",
        description: `Shipped order for "${recycledItem.productName}" restored successfully!`,
      });
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to restore shipped order.",
      });
    }
  };

  const handleRestoreRestockHistory = async (recycledItem: RecycledRestockHistory) => {
    if (!selectedUser || !adminUser) return;

    try {
      // Add back to original collection
      const restockRef = collection(db, `users/${selectedUser.uid}/restockHistory`);
      await addDoc(restockRef, {
        productName: recycledItem.productName,
        previousQuantity: recycledItem.previousQuantity,
        restockedQuantity: recycledItem.restockedQuantity,
        newQuantity: recycledItem.newQuantity,
        restockedBy: recycledItem.restockedBy,
        restockedAt: recycledItem.restockedAt,
      });

      // Delete from recycled collection
      const recycledRef = doc(db, `users/${selectedUser.uid}/recycledRestockHistory`, recycledItem.id);
      await deleteDoc(recycledRef);

      toast({
        title: "Success",
        description: `Restock history for "${recycledItem.productName}" restored successfully!`,
      });
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to restore restock history.",
      });
    }
  };

  const handleRecycleInventoryItem = async (inventoryItem: InventoryItem, recycleQuantity: number, remarks?: string) => {
    if (!selectedUser || !adminUser) return;

    try {
      if (recycleQuantity >= inventoryItem.quantity) {
        // Recycle entire item
        const recycledRef = collection(db, `users/${selectedUser.uid}/recycledInventory`);
        await addDoc(recycledRef, {
          ...inventoryItem,
          recycledAt: new Date(),
          recycledBy: adminUser.name || "Admin",
          remarks: remarks || "",
        });

        // Delete from original collection
        const inventoryRef = doc(db, `users/${selectedUser.uid}/inventory`, inventoryItem.id);
        await deleteDoc(inventoryRef);
        await syncExternalInventoryIfNeeded(inventoryItem as any, 0, selectedUser.uid);

        toast({
          title: "Success",
          description: `Inventory item "${inventoryItem.productName}" (${recycleQuantity} units) moved to recycle bin!`,
        });
      } else {
        // Partial recycle - update original item and add to recycled
        const newQuantity = inventoryItem.quantity - recycleQuantity;
        const newStatus = newQuantity > 0 ? "In Stock" : "Out of Stock";

        // Update original inventory
        const inventoryRef = doc(db, `users/${selectedUser.uid}/inventory`, inventoryItem.id);
        await updateDoc(inventoryRef, {
          quantity: newQuantity,
          status: newStatus,
        });
        await syncExternalInventoryIfNeeded(inventoryItem as any, newQuantity, selectedUser.uid);

        // Add partial quantity to recycled collection
        const recycledRef = collection(db, `users/${selectedUser.uid}/recycledInventory`);
        await addDoc(recycledRef, {
          productName: inventoryItem.productName,
          quantity: recycleQuantity,
          dateAdded: inventoryItem.dateAdded,
          status: inventoryItem.status,
          recycledAt: new Date(),
          recycledBy: adminUser.name || "Admin",
          remarks: remarks || "",
        });

        toast({
          title: "Success",
          description: `${recycleQuantity} units of "${inventoryItem.productName}" moved to recycle bin! ${newQuantity} units remaining.`,
        });
      }
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to recycle inventory item.",
      });
    }
  };


  const formatDate = (date: any) => {
    if (!date) return "N/A";
    if (typeof date === 'string') return date;
    return format(new Date(date.seconds * 1000), "MMM dd, yyyy");
  };

  // Helper function for date filtering
  const matchesDateFilter = (date: any, filter: string) => {
    if (filter === "all") return true;
    
    const now = new Date();
    const itemDate = typeof date === 'string' ? new Date(date) : new Date(date.seconds * 1000);
    
    switch (filter) {
      case "today":
        return itemDate.toDateString() === now.toDateString();
      case "week":
        const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        return itemDate >= weekAgo;
      case "month":
        const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        return itemDate >= monthAgo;
      case "year":
        const yearAgo = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
        return itemDate >= yearAgo;
      default:
        return true;
    }
  };

  // Helper function for date picker filtering
  const matchesDatePickerFilter = (date: any, fromDate?: Date, toDate?: Date) => {
    if (!fromDate && !toDate) return true;

    let itemDate: Date;
    if (typeof date === "string") {
      itemDate = new Date(date);
    } else if (date && typeof date === "object" && date.seconds) {
      itemDate = new Date(date.seconds * 1000);
    } else {
      return false;
    }

    // Compare by date only, not time.
    const itemDateOnly = new Date(itemDate.getFullYear(), itemDate.getMonth(), itemDate.getDate());

    if (fromDate && toDate) {
      const fromDateOnly = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
      const toDateOnly = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate());
      return itemDateOnly >= fromDateOnly && itemDateOnly <= toDateOnly;
    } else if (fromDate) {
      const fromDateOnly = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
      return itemDateOnly >= fromDateOnly;
    } else if (toDate) {
      const toDateOnly = new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate());
      return itemDateOnly <= toDateOnly;
    }

    return true;
  };

  // Filtered delete logs
  const filteredDeleteLogs = deleteLogs.filter((item) => {
    const matchesSearch = item.productName.toLowerCase().includes(deleteLogsSearch.toLowerCase()) ||
                          item.reason.toLowerCase().includes(deleteLogsSearch.toLowerCase()) ||
                          item.deletedBy.toLowerCase().includes(deleteLogsSearch.toLowerCase());
    const matchesDate = matchesDateFilter(item.deletedAt, deleteLogsDateFilter);
    const matchesDateRange = matchesDatePickerFilter(item.deletedAt, deleteLogsFromDate, deleteLogsToDate);
    return matchesSearch && matchesDate && matchesDateRange;
  }).sort((a, b) => {
    const dateA = typeof a.deletedAt === 'string' ? new Date(a.deletedAt) : new Date(a.deletedAt.seconds * 1000);
    const dateB = typeof b.deletedAt === 'string' ? new Date(b.deletedAt) : new Date(b.deletedAt.seconds * 1000);
    return dateB.getTime() - dateA.getTime();
  });

  // Pagination for delete logs
  const deleteLogsTotalPages = Math.ceil(filteredDeleteLogs.length / itemsPerPage);
  const deleteLogsStartIndex = (deleteLogsPage - 1) * itemsPerPage;
  const deleteLogsEndIndex = deleteLogsStartIndex + itemsPerPage;
  const paginatedDeleteLogs = filteredDeleteLogs.slice(deleteLogsStartIndex, deleteLogsEndIndex);
  const resetDeleteLogsPagination = () => setDeleteLogsPage(1);

  const filteredEditLogs = editLogs.filter((item) => {
    const matchesSearch = item.productName.toLowerCase().includes(editLogsSearch.toLowerCase()) ||
                          item.reason.toLowerCase().includes(editLogsSearch.toLowerCase()) ||
                          item.editedBy.toLowerCase().includes(editLogsSearch.toLowerCase()) ||
                          (item.previousProductName && item.previousProductName.toLowerCase().includes(editLogsSearch.toLowerCase()));
    const matchesDate = matchesDateFilter(item.editedAt, editLogsDateFilter);
    const matchesDateRange = matchesDatePickerFilter(item.editedAt, editLogsFromDate, editLogsToDate);
    return matchesSearch && matchesDate && matchesDateRange;
  }).sort((a, b) => {
    const dateA = typeof a.editedAt === 'string' ? new Date(a.editedAt) : new Date(a.editedAt.seconds * 1000);
    const dateB = typeof b.editedAt === 'string' ? new Date(b.editedAt) : new Date(b.editedAt.seconds * 1000);
    return dateB.getTime() - dateA.getTime();
  });

  // Pagination for edit logs
  const editLogsTotalPages = Math.ceil(filteredEditLogs.length / itemsPerPage);
  const editLogsStartIndex = (editLogsPage - 1) * itemsPerPage;
  const editLogsEndIndex = editLogsStartIndex + itemsPerPage;
  const paginatedEditLogs = filteredEditLogs.slice(editLogsStartIndex, editLogsEndIndex);
  const resetEditLogsPagination = () => setEditLogsPage(1);

  const filteredRecycledInventory = recycledInventory.filter((item) => {
    const matchesSearch = item.productName.toLowerCase().includes(recycleSearch.toLowerCase()) ||
                          (item.remarks && item.remarks.toLowerCase().includes(recycleSearch.toLowerCase())) ||
                          item.recycledBy.toLowerCase().includes(recycleSearch.toLowerCase());
    const matchesDate = matchesDateFilter(item.recycledAt, recycleDateFilter);
    return matchesSearch && matchesDate;
  }).sort((a, b) => {
    const dateA = typeof a.recycledAt === 'string' ? new Date(a.recycledAt) : new Date(a.recycledAt.seconds * 1000);
    const dateB = typeof b.recycledAt === 'string' ? new Date(b.recycledAt) : new Date(b.recycledAt.seconds * 1000);
    return dateB.getTime() - dateA.getTime();
  });

  // Pagination for recycled inventory
  const recycleTotalPages = Math.ceil(filteredRecycledInventory.length / itemsPerPage);
  const recycleStartIndex = (recyclePage - 1) * itemsPerPage;
  const recycleEndIndex = recycleStartIndex + itemsPerPage;
  const paginatedRecycledInventory = filteredRecycledInventory.slice(recycleStartIndex, recycleEndIndex);
  const resetRecyclePagination = () => setRecyclePage(1);

  // Declared before handlers that close over these values (avoids TDZ / "before initialization").
  const filteredInventory = useMemo(() => {
    let filtered = inventory.filter((item) => {
      const matchesSearch = item.productName.toLowerCase().includes(inventorySearch.toLowerCase());
      const matchesStatus = inventoryStatusFilter === "all" || item.status === inventoryStatusFilter;
      const matchesDate = matchesDateFilter(item.dateAdded, inventoryDateFilter);
      const matchesDatePicker = matchesDatePickerFilter(item.dateAdded, inventoryFromDate, inventoryToDate);
      return matchesSearch && matchesStatus && matchesDate && matchesDatePicker;
    });

    filtered.sort((a, b) => {
      const aLowStock = a.quantity < 5;
      const bLowStock = b.quantity < 5;

      if (aLowStock && !bLowStock) return -1;
      if (!aLowStock && bLowStock) return 1;

      const activityMs = (item: InventoryItem) => {
        const toMs = (value: unknown): number => {
          if (!value) return 0;
          if (typeof value === "string") {
            const ms = new Date(value).getTime();
            return Number.isFinite(ms) ? ms : 0;
          }
          if (value instanceof Date) {
            const ms = value.getTime();
            return Number.isFinite(ms) ? ms : 0;
          }
          if (typeof value === "object" && value !== null && "seconds" in value) {
            const ms = Number((value as { seconds: number }).seconds) * 1000;
            return Number.isFinite(ms) ? ms : 0;
          }
          return 0;
        };
        return Math.max(toMs(item.updatedAt), toMs(item.receivingDate), toMs(item.dateAdded));
      };

      switch (inventorySortBy) {
        case "name-asc":
          return a.productName.localeCompare(b.productName);
        case "name-desc":
          return b.productName.localeCompare(a.productName);
        case "date-asc":
          return activityMs(a) - activityMs(b);
        case "date-desc":
        default:
          return activityMs(b) - activityMs(a);
      }
    });

    return filtered;
  }, [inventory, inventorySearch, inventoryStatusFilter, inventoryDateFilter, inventoryFromDate, inventoryToDate, inventorySortBy]);

  const inventoryTotalPages = Math.ceil(filteredInventory.length / inventoryItemsPerPage);
  const inventoryStartIndex = (inventoryPage - 1) * inventoryItemsPerPage;
  const inventoryEndIndex = inventoryStartIndex + inventoryItemsPerPage;
  const paginatedInventory = filteredInventory.slice(inventoryStartIndex, inventoryEndIndex);
  const resetInventoryPagination = () => setInventoryPage(1);

  const sortedShippedDocs = useMemo(() => {
    const toSortTimeMs = (value: unknown): number => {
      if (!value) return 0;
      if (typeof value === "string" || typeof value === "number") {
        const t = new Date(value).getTime();
        return Number.isFinite(t) ? t : 0;
      }
      if (typeof value === "object" && value !== null) {
        if (typeof (value as { toDate?: () => Date }).toDate === "function") {
          try {
            const t = (value as { toDate: () => Date }).toDate().getTime();
            return Number.isFinite(t) ? t : 0;
          } catch {
            /* ignore */
          }
        }
        if (typeof (value as { seconds?: number }).seconds === "number") {
          return (value as { seconds: number }).seconds * 1000;
        }
      }
      return 0;
    };

    const shipSortTimeMs = (item: ShippedItem): number => {
      const byDate = toSortTimeMs(item.date);
      if (byDate > 0) return byDate;
      return toSortTimeMs((item as ShippedItem & { createdAt?: unknown }).createdAt);
    };

    return [...shipped].sort((a, b) => {
      const diff = shipSortTimeMs(b) - shipSortTimeMs(a);
      if (diff !== 0) return diff;
      return String(b.id || "").localeCompare(String(a.id || ""));
    });
  }, [shipped]);

  const filteredRestockHistory = useMemo(() => {
    const q = restockSearch.trim().toLowerCase();
    const filtered = restockHistory.filter((item) => {
      const matchesDate = matchesDateFilter(item.restockedAt, restockDateFilter);
      const matchesDateRange = matchesDatePickerFilter(item.restockedAt, restockFromDate, restockToDate);
      const matchesSearch =
        q.length === 0 ||
        (item.productName || "").toLowerCase().includes(q) ||
        (item.restockedBy || "").toLowerCase().includes(q);
      return matchesDate && matchesDateRange && matchesSearch;
    });

    return filtered.sort((a, b) => {
      const dateA = typeof a.restockedAt === "string" ? new Date(a.restockedAt) : new Date(a.restockedAt.seconds * 1000);
      const dateB = typeof b.restockedAt === "string" ? new Date(b.restockedAt) : new Date(b.restockedAt.seconds * 1000);
      return dateB.getTime() - dateA.getTime();
    });
  }, [restockHistory, restockDateFilter, restockSearch, restockFromDate, restockToDate]);

  const restockHistoryTotalPages = Math.ceil(filteredRestockHistory.length / itemsPerPage);
  const restockHistoryStartIndex = (restockHistoryPage - 1) * itemsPerPage;
  const restockHistoryEndIndex = restockHistoryStartIndex + itemsPerPage;
  const paginatedRestockHistory = filteredRestockHistory.slice(restockHistoryStartIndex, restockHistoryEndIndex);
  const resetRestockHistoryPagination = () => setRestockHistoryPage(1);

  // Download: warehouse stock only + history on the same sheet (one row per history event).
  const handleDownloadInventory = async () => {
    const warehouseRows = filteredInventory.filter(
      (item) => !isIntegrationInventorySource((item as { source?: string }).source)
    );
    if (!selectedUser || warehouseRows.length === 0) {
      toast({
        variant: "destructive",
        title: "No Data",
        description: "No warehouse inventory to download (marketplace Other Resources are excluded).",
      });
      return;
    }

    try {
      toast({
        title: "Preparing download",
        description: "Building Excel file with History dropdowns…",
      });

      const uid = selectedUser.uid;
      const [reqSnap, changeSnap, inboundSnap, shipmentReqSnap] = await Promise.all([
        getDocs(collection(db, `users/${uid}/inventoryRequests`)),
        getDocs(collection(db, `users/${uid}/inventoryChangeLogs`)),
        getDocs(collection(db, `users/${uid}/inboundReceiveLogs`)),
        getDocs(collection(db, `users/${uid}/shipmentRequests`)),
      ]);

      const inventoryRequests = reqSnap.docs.map(
        (d) => ({ id: d.id, ...d.data() } as InventoryRequest)
      );
      const inventoryChangeLogs = changeSnap.docs.map(
        (d) => ({ id: d.id, ...d.data() } as InventoryChangeLog)
      );
      const inboundReceiveLogs = inboundSnap.docs.map(
        (d) => ({ id: d.id, ...d.data() } as InboundReceiveLog)
      );
      const shipmentRequests = shipmentReqSnap.docs.map(
        (d) => ({ id: d.id, ...d.data() } as ShipmentRequest)
      );

      const historySources = {
        editLogs,
        deleteLogs,
        restockHistory,
        shipped,
        inventoryRequests,
        inventoryTransfers: [],
        recycledInventory,
        inventoryChangeLogs,
        inboundReceiveLogs,
        shipmentRequests,
      };

      const products = warehouseRows.map((item) => ({
        item,
        fields: {
          productName: item.productName,
          sku: String(item.sku ?? "").trim(),
          quantity: item.quantity,
          status: item.status,
          expiryLots: formatInventoryExpiryLotsForCsv(item),
          dateAdded: formatDateForCSV(item.dateAdded),
        },
      }));

      const { buildInventoryHistoryWorkbook, downloadExcelBuffer } = await import(
        "@/lib/inventory-export-xlsx"
      );
      const buffer = await buildInventoryHistoryWorkbook({
        products,
        sources: historySources,
        sheetName: "Inventory",
      });
      const filename = `${selectedUser.name}_inventory_${new Date().toISOString().split("T")[0]}.xlsx`;
      downloadExcelBuffer(buffer, filename);
    
    toast({
      title: "Download Started",
        description: `Excel file for ${selectedUser.name} (${warehouseRows.length} products). Open History column ▼ to browse events.`,
      });
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Download failed",
        description: error instanceof Error ? error.message : "Could not build inventory Excel file.",
      });
    }
  };

  const aggregateAdditionalServices = (shipments: any[]) => {
    let totalBubbleWrapFeet = 0;
    let totalStickerRemovalItems = 0;
    let totalWarningLabels = 0;
    let pricePerFoot = 0;
    let pricePerItem = 0;
    let pricePerLabel = 0;
    let total = 0;
    let hasStoredTotal = false;

    shipments.forEach((shipment) => {
      const add = shipment?.additionalServices;
      if (!add) return;

      totalBubbleWrapFeet += Number(add.bubbleWrapFeet || 0);
      totalStickerRemovalItems += Number(add.stickerRemovalItems || 0);
      totalWarningLabels += Number(add.warningLabels || 0);

      if (!pricePerFoot && add.pricePerFoot) pricePerFoot = Number(add.pricePerFoot);
      if (!pricePerItem && add.pricePerItem) pricePerItem = Number(add.pricePerItem);
      if (!pricePerLabel && add.pricePerLabel) pricePerLabel = Number(add.pricePerLabel);

      if (typeof add.total === "number" && Number.isFinite(add.total)) {
        total += add.total;
        hasStoredTotal = true;
      }
    });

    if (!hasStoredTotal) {
      total =
        totalBubbleWrapFeet * (pricePerFoot || 0) +
        totalStickerRemovalItems * (pricePerItem || 0) +
        totalWarningLabels * (pricePerLabel || 0);
    }

    total = Number.isFinite(total) ? Math.max(0, total) : 0;
    if (total <= 0.0001) return null;

    return {
      bubbleWrapFeet: totalBubbleWrapFeet,
      stickerRemovalItems: totalStickerRemovalItems,
      warningLabels: totalWarningLabels,
      pricePerFoot,
      pricePerItem,
      pricePerLabel,
      total,
    };
  };

  const buildInvoiceItemsFromShipments = (shipments: any[]) => {
    const items: Array<{
      quantity: number;
      productName: string;
      shipDate: string;
      packaging: string;
      shipTo: string;
      unitPrice: number;
      amount: number;
    }> = [];

    for (const shipped of shipments) {
      const shipDate =
        typeof shipped.date === "string"
          ? format(new Date(shipped.date), "dd/MM/yyyy")
          : format(new Date(shipped.date.seconds * 1000), "dd/MM/yyyy");
      const shipTo = String(shipped.shipTo || "");

      for (const line of normalizeShipmentItems(shipped)) {
        const qty = Number(line.shippedQty ?? line.boxesShipped ?? 0);
        const unitPrice = Number(line.unitPrice ?? shipped.unitPrice ?? 0);
        const sku = String(line.sku || "").trim();
        items.push({
          quantity: qty,
          productName: line.productName || shipped.productName || "Unknown Product",
          shipDate,
          packaging: `${line.packOf ?? shipped.packOf ?? 1} Nos.`,
          ...(sku ? { sku } : {}),
          shipTo,
          unitPrice,
          amount: qty * unitPrice,
        });
      }

      const labelPrice = Number((shipped as any).labelPrice || 0);
      if (labelPrice > 0.0001) {
        const orderLabel =
          (shipped as any).shopifyOrderName ||
          (shipped as any).shopifyOrderId ||
          "Shopify";
        items.push({
          quantity: 1,
          productName: `Shipping label · ${orderLabel}`,
          shipDate,
          packaging: "Label",
          shipTo,
          unitPrice: labelPrice,
          amount: labelPrice,
        });
      }
    }

    return items;
  };

  const handleGenerateInvoice = async () => {
    if (!selectedUser) {
      toast({
        variant: "destructive",
        title: "No User Selected",
        description: "Please select a user first.",
      });
      return;
    }

    // Import invoice generator functions
    const { generateInvoicePDF, generateInvoiceNumber } = await import('@/lib/invoice-generator');
    
    // Get today's shipments
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    const todayShipments = sortedShippedDocs.filter(shippedItem => {
      const shipmentDate = typeof shippedItem.date === 'string' 
        ? new Date(shippedItem.date) 
        : new Date(shippedItem.date.seconds * 1000);
      shipmentDate.setHours(0, 0, 0, 0);
      return shipmentDate.getTime() === today.getTime();
    });

    if (todayShipments.length === 0) {
      toast({
        variant: "destructive",
        title: "No Shipments Today",
        description: "No shipments found for today to generate invoice.",
      });
      return;
    }

    // Create invoice data
    const invoiceNumber = generateInvoiceNumber();
    const additionalServices = aggregateAdditionalServices(todayShipments);
    const additionalServicesTotal = Number(additionalServices?.total || 0);

    const invoiceData = {
      invoiceNumber,
      date: format(today, 'dd/MM/yyyy'),
      orderNumber: `ORD-${format(today, 'yyyyMMdd')}-${Date.now().toString().slice(-4)}`,
      soldTo: {
        name: selectedUser.name || 'Unknown User',
        email: selectedUser.email || '',
        phone: selectedUser.phone || '',
        address: '',
      },
      fbm: 'Standard Shipping',
      items: buildInvoiceItemsFromShipments(todayShipments),
      additionalServices: additionalServices || undefined,
    };

    // Calculate totals
    const subtotal = invoiceData.items.reduce((sum, item) => sum + item.amount, 0);
    const grandTotal = subtotal + additionalServicesTotal; // No tax added
    
    // Save invoice to Firestore
    const invoiceDoc: any = {
      invoiceNumber,
      date: invoiceData.date,
      orderNumber: invoiceData.orderNumber,
      soldTo: invoiceData.soldTo,
      fbm: invoiceData.fbm,
      items: invoiceData.items,
      subtotal,
      grandTotal,
      status: 'pending' as const,
      createdAt: new Date(),
      userId: selectedUser.uid,
    };

    if (additionalServices) {
      invoiceDoc.additionalServices = additionalServices;
    }
    
    const finalInvoiceDoc = applyClientInvoiceLifecycleFields(invoiceDoc);
    await addDoc(collection(db, `users/${selectedUser.uid}/invoices`), finalInvoiceDoc);
    
    // Generate PDF
    await generateInvoicePDF({ ...invoiceData, subtotal, grandTotal: finalInvoiceDoc.grandTotal, dueDate: finalInvoiceDoc.dueDate });
    
    toast({
      title: "Invoice Generated",
      description: `Invoice ${invoiceNumber} has been generated for ${selectedUser.name}.`,
    });
  };

  const handleDownloadShipped = () => {
    const exportRows = expandShippedItemsForDisplay(shipped);
    if (!selectedUser || exportRows.length === 0) {
      toast({
        variant: "destructive",
        title: "No Data",
        description: "No shipped orders data available to download.",
      });
      return;
    }

    const csvData: ShippedCSVRow[] = exportRows.map(item => ({
      'Product Name': item.productName || "Unknown Product",
      'Shipped Quantity': item.shippedQty ?? 0,
      'Pack Of': item.packOf ?? 0,
      'Date Shipped': formatDateForCSV(item.date),
      'Remarks': item.remarks || '',
    }));

    const csvContent = arrayToCSV(csvData, ['Product Name', 'Shipped Quantity', 'Pack Of', 'Date Shipped', 'Remarks']);
    const filename = `${selectedUser.name}_shipped_orders_${new Date().toISOString().split('T')[0]}.csv`;
    
    downloadCSV(csvContent, filename);
    
    toast({
      title: "Download Started",
      description: `Shipped orders data for ${selectedUser.name} is being downloaded.`,
    });
  };

  const handleGenerateInvoiceForRange = async (from?: Date, to?: Date) => {
    if (!selectedUser) {
      toast({ variant: "destructive", title: "No User Selected", description: "Please select a user first." });
      return;
    }
    if (!from || !to) {
      toast({ variant: "destructive", title: "Select Dates", description: "Please select a start and end date." });
      return;
    }

    const { generateInvoicePDF, generateInvoiceNumber } = await import('@/lib/invoice-generator');

    // Normalize range to whole days
    const start = new Date(from);
    start.setHours(0,0,0,0);
    const end = new Date(to);
    end.setHours(23,59,59,999);

    // Filter shipments by date range
    const rangeShipments = sortedShippedDocs.filter(shippedItem => {
      const shipmentDate = typeof shippedItem.date === 'string' 
        ? new Date(shippedItem.date) 
        : new Date(shippedItem.date.seconds * 1000);
      return shipmentDate >= start && shipmentDate <= end;
    });

    if (rangeShipments.length === 0) {
      toast({ variant: "destructive", title: "No Shipments", description: "No shipments found in the selected date range." });
      return;
    }

    const invoiceNumber = generateInvoiceNumber();
    const invoiceDate = format(new Date(), 'dd/MM/yyyy');
    const additionalServices = aggregateAdditionalServices(rangeShipments);
    const additionalServicesTotal = Number(additionalServices?.total || 0);

    const invoiceData = {
      invoiceNumber,
      date: invoiceDate,
      orderNumber: `ORD-${format(new Date(), 'yyyyMMdd')}-${Date.now().toString().slice(-4)}`,
      soldTo: {
        name: selectedUser.name || 'Unknown User',
        email: selectedUser.email || '',
        phone: selectedUser.phone || '',
        address: '',
      },
      fbm: 'Standard Shipping',
      items: buildInvoiceItemsFromShipments(rangeShipments),
      additionalServices: additionalServices || undefined,
    } as const;

    const subtotal = invoiceData.items.reduce((sum, item) => sum + item.amount, 0);
    const grandTotal = subtotal + additionalServicesTotal;

    const invoiceDoc: any = {
      invoiceNumber,
      date: invoiceData.date,
      orderNumber: invoiceData.orderNumber,
      soldTo: invoiceData.soldTo,
      fbm: invoiceData.fbm,
      items: invoiceData.items,
      subtotal,
      grandTotal,
      status: 'pending' as const,
      createdAt: new Date(),
      userId: selectedUser.uid,
      range: { from: start, to: end },
    };

    if (additionalServices) {
      invoiceDoc.additionalServices = additionalServices;
    }

    const finalInvoiceDoc = applyClientInvoiceLifecycleFields(invoiceDoc);
    await addDoc(collection(db, `users/${selectedUser.uid}/invoices`), finalInvoiceDoc);
    await generateInvoicePDF({ ...invoiceData, subtotal, grandTotal: finalInvoiceDoc.grandTotal, dueDate: finalInvoiceDoc.dueDate });
    toast({ title: "Invoice Generated", description: `Range invoice ${invoiceNumber} created for ${selectedUser.name}.` });
  };

  if (!selectedUser) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Inventory Management</CardTitle>
          <CardDescription>Select a user to manage their inventory</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="text-center py-8">
            <Package className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
            <p className="text-muted-foreground">No user selected</p>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <TooltipProvider>
      <div className="min-w-0 max-w-full space-y-4 overflow-x-hidden sm:space-y-6">
      {/* User Info Header */}
      <Card className="min-w-0 overflow-hidden border-2 shadow-lg">
        <CardHeader className="border-b bg-gradient-to-r from-blue-50 to-indigo-50 px-3 py-3 sm:px-6 sm:py-4">
          <div className="flex flex-col gap-3 sm:gap-4">
            <div className="min-w-0">
              <CardTitle className="flex flex-wrap items-center gap-2 text-base font-bold text-gray-900 sm:text-xl">
                <span className="truncate">Managing: {selectedUser.name}</span>
                {showOrgBadges ? (
                  <OrganizationLabelBadge
                    organizationId={selectedUser.organizationId}
                    label={labelForUser(selectedUser)}
                  />
                ) : null}
              </CardTitle>
              <CardDescription className="mt-0.5 line-clamp-2 break-words text-xs text-gray-600 sm:mt-1 sm:text-sm">
                Email: {selectedUser.email} | Phone: {selectedUser.phone || "Not provided"}
              </CardDescription>
            </div>
            
            {/* Section Navigation Cards — swipe on mobile, grid on sm+ */}
            <div className="-mx-1 flex gap-2 overflow-x-auto overscroll-x-contain pb-1 pt-1 [-ms-overflow-style:none] [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-4 sm:gap-3 sm:overflow-visible lg:grid-cols-11 [&::-webkit-scrollbar]:hidden">
              {/* Add Inventory Card */}
              <div
                onClick={() => setActiveSection("add-inventory")}
                className={`relative w-[6.75rem] shrink-0 cursor-pointer rounded-xl border-2 p-2.5 transition-all duration-300 sm:w-auto sm:p-4 ${
                  activeSection === "add-inventory"
                    ? "border-indigo-500 bg-gradient-to-br from-indigo-50 to-indigo-100 shadow-lg ring-2 ring-indigo-200"
                    : "border-gray-200 bg-white hover:border-indigo-300 hover:shadow-md"
                }`}
              >
                <div className="flex flex-col items-center gap-1.5 text-center sm:gap-2">
                  <div className={`rounded-lg p-2 transition-colors sm:p-3 ${
                    activeSection === "add-inventory" ? "bg-indigo-500 text-white" : "bg-gray-100 text-gray-600"
                  }`}>
                    <Plus className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>
                  <div>
                    <p className={`font-semibold text-xs ${
                      activeSection === "add-inventory" ? "text-indigo-900" : "text-gray-700"
                    }`}>
                      Add Inventory
                    </p>
                    <p className="mt-0.5 hidden text-[10px] text-gray-500 sm:mt-0.5 sm:block sm:text-xs">
                      New product
                    </p>
                  </div>
                </div>
              </div>

              {/* Ship Inventory Card */}
              <div
                onClick={() => setActiveSection("ship-inventory")}
                className={`relative w-[6.75rem] shrink-0 cursor-pointer rounded-xl border-2 p-2.5 transition-all duration-300 sm:w-auto sm:p-4 ${
                  activeSection === "ship-inventory"
                    ? "border-cyan-500 bg-gradient-to-br from-cyan-50 to-cyan-100 shadow-lg ring-2 ring-cyan-200"
                    : "border-gray-200 bg-white hover:border-cyan-300 hover:shadow-md"
                }`}
              >
                <div className="flex flex-col items-center gap-1.5 text-center sm:gap-2">
                  <div className={`rounded-lg p-2 transition-colors sm:p-3 ${
                    activeSection === "ship-inventory" ? "bg-cyan-500 text-white" : "bg-gray-100 text-gray-600"
                  } transition-colors`}>
                    <Truck className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>
                  <div>
                    <p className={`font-semibold text-xs ${
                      activeSection === "ship-inventory" ? "text-cyan-900" : "text-gray-700"
                    }`}>
                      Ship Inventory
                    </p>
                    <p className="mt-0.5 hidden text-[10px] text-gray-500 sm:mt-0.5 sm:block sm:text-xs">
                      Record shipment
                    </p>
                  </div>
                </div>
              </div>

              {/* Move Inventory Card */}
              <div
                onClick={() => setActiveSection("move-inventory")}
                className={`relative w-[6.75rem] shrink-0 cursor-pointer rounded-xl border-2 p-2.5 transition-all duration-300 sm:w-auto sm:p-4 ${
                  activeSection === "move-inventory"
                    ? "border-emerald-500 bg-gradient-to-br from-emerald-50 to-emerald-100 shadow-lg ring-2 ring-emerald-200"
                    : "border-gray-200 bg-white hover:border-emerald-300 hover:shadow-md"
                }`}
              >
                <div className="flex flex-col items-center gap-1.5 text-center sm:gap-2">
                  <div className={`rounded-lg p-2 transition-colors sm:p-3 ${
                    activeSection === "move-inventory" ? "bg-emerald-500 text-white" : "bg-gray-100 text-gray-600"
                  } transition-colors`}>
                    <ArrowRight className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>
                  <div>
                    <p className={`font-semibold text-xs ${
                      activeSection === "move-inventory" ? "text-emerald-900" : "text-gray-700"
                    }`}>
                      Qty relocate
                    </p>
                    <p className="mt-0.5 hidden text-[10px] text-gray-500 sm:mt-0.5 sm:block sm:text-xs">
                      Location qty only
                    </p>
                  </div>
                </div>
              </div>

              {/* Current Inventory Card */}
              <div
                onClick={() => setActiveSection("current-inventory")}
                className={`relative w-[6.75rem] shrink-0 cursor-pointer rounded-xl border-2 p-2.5 transition-all duration-300 sm:w-auto sm:p-4 ${
                  activeSection === "current-inventory"
                    ? "border-violet-500 bg-gradient-to-br from-violet-50 to-violet-100 shadow-lg ring-2 ring-violet-200"
                    : "border-gray-200 bg-white hover:border-violet-300 hover:shadow-md"
                }`}
              >
                <div className="flex flex-col items-center gap-1.5 text-center sm:gap-2">
                  <div className={`rounded-lg p-2 transition-colors sm:p-3 ${
                    activeSection === "current-inventory" ? "bg-violet-500 text-white" : "bg-gray-100 text-gray-600"
                  } transition-colors`}>
                    <List className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>
                  <div>
                    <p className={`font-semibold text-xs ${
                      activeSection === "current-inventory" ? "text-violet-900" : "text-gray-700"
                    }`}>
                      Current Inventory
                    </p>
                    <p className="mt-0.5 hidden text-[10px] text-gray-500 sm:mt-0.5 sm:block sm:text-xs">
                      {inventory.length} items
                    </p>
                  </div>
                </div>
              </div>

              {/* Shipped Orders Card */}
              <div
                onClick={() => setActiveSection("shipped-orders")}
                className={`relative w-[6.75rem] shrink-0 cursor-pointer rounded-xl border-2 p-2.5 transition-all duration-300 sm:w-auto sm:p-4 ${
                  activeSection === "shipped-orders"
                    ? "border-blue-500 bg-gradient-to-br from-blue-50 to-blue-100 shadow-lg ring-2 ring-blue-200"
                    : "border-gray-200 bg-white hover:border-blue-300 hover:shadow-md"
                }`}
              >
                <div className="flex flex-col items-center gap-1.5 text-center sm:gap-2">
                  <div className={`rounded-lg p-2 transition-colors sm:p-3 ${
                    activeSection === "shipped-orders" ? "bg-blue-500 text-white" : "bg-gray-100 text-gray-600"
                  } transition-colors`}>
                    <Package className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>
                  <div>
                    <p className={`font-semibold text-xs ${
                      activeSection === "shipped-orders" ? "text-blue-900" : "text-gray-700"
                    }`}>
                      Shipped Orders
                    </p>
                    <p className="mt-0.5 hidden text-[10px] text-gray-500 sm:mt-0.5 sm:block sm:text-xs">
                      {shipped.length} items
                    </p>
                  </div>
                </div>
              </div>

              {/* Restock Summary Card */}
              <div
                onClick={() => setActiveSection("restock-history")}
                className={`relative w-[6.75rem] shrink-0 cursor-pointer rounded-xl border-2 p-2.5 transition-all duration-300 sm:w-auto sm:p-4 ${
                  activeSection === "restock-history"
                    ? "border-green-500 bg-gradient-to-br from-green-50 to-green-100 shadow-lg ring-2 ring-green-200"
                    : "border-gray-200 bg-white hover:border-green-300 hover:shadow-md"
                }`}
              >
                <div className="flex flex-col items-center gap-1.5 text-center sm:gap-2">
                  <div className={`rounded-lg p-2 transition-colors sm:p-3 ${
                    activeSection === "restock-history" ? "bg-green-500 text-white" : "bg-gray-100 text-gray-600"
                  } transition-colors`}>
                    <History className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>
                  <div>
                    <p className={`font-semibold text-xs ${
                      activeSection === "restock-history" ? "text-green-900" : "text-gray-700"
                    }`}>
                      Restock Summary
                    </p>
                    <p className="mt-0.5 hidden text-[10px] text-gray-500 sm:mt-0.5 sm:block sm:text-xs">
                      View logs
                    </p>
                  </div>
                </div>
              </div>

              {/* Disposed Inventory Card */}
              <div
                onClick={() => setActiveSection("recycle-bin")}
                className={`relative w-[6.75rem] shrink-0 cursor-pointer rounded-xl border-2 p-2.5 transition-all duration-300 sm:w-auto sm:p-4 ${
                  activeSection === "recycle-bin"
                    ? "border-orange-500 bg-gradient-to-br from-orange-50 to-orange-100 shadow-lg ring-2 ring-orange-200"
                    : "border-gray-200 bg-white hover:border-orange-300 hover:shadow-md"
                }`}
              >
                <div className="flex flex-col items-center gap-1.5 text-center sm:gap-2">
                  <div className={`rounded-lg p-2 transition-colors sm:p-3 ${
                    activeSection === "recycle-bin" ? "bg-orange-500 text-white" : "bg-gray-100 text-gray-600"
                  } transition-colors`}>
                    <RotateCcw className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>
                  <div>
                    <p className={`font-semibold text-xs ${
                      activeSection === "recycle-bin" ? "text-orange-900" : "text-gray-700"
                    }`}>
                      Disposed Inventory
                    </p>
                    <p className="mt-0.5 hidden text-[10px] text-gray-500 sm:mt-0.5 sm:block sm:text-xs">
                      Disposed items
                    </p>
                  </div>
                </div>
              </div>

              {/* Modification Logs Card */}
              <div
                onClick={() => setActiveSection("edit-log")}
                className={`relative w-[6.75rem] shrink-0 cursor-pointer rounded-xl border-2 p-2.5 transition-all duration-300 sm:w-auto sm:p-4 ${
                  activeSection === "edit-log"
                    ? "border-pink-500 bg-gradient-to-br from-pink-50 to-pink-100 shadow-lg ring-2 ring-pink-200"
                    : "border-gray-200 bg-white hover:border-pink-300 hover:shadow-md"
                }`}
              >
                <div className="flex flex-col items-center gap-1.5 text-center sm:gap-2">
                  <div className={`rounded-lg p-2 transition-colors sm:p-3 ${
                    activeSection === "edit-log" ? "bg-pink-500 text-white" : "bg-gray-100 text-gray-600"
                  } transition-colors`}>
                    <FileText className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>
                  <div>
                    <p className={`font-semibold text-xs ${
                      activeSection === "edit-log" ? "text-pink-900" : "text-gray-700"
                    }`}>
                      Modification Logs
                    </p>
                    <p className="mt-0.5 hidden text-[10px] text-gray-500 sm:mt-0.5 sm:block sm:text-xs">
                      {editLogs.length} records
                    </p>
                  </div>
                </div>
              </div>

              {/* Deleted Log Card */}
              <div
                onClick={() => setActiveSection("delete-log")}
                className={`relative w-[6.75rem] shrink-0 cursor-pointer rounded-xl border-2 p-2.5 transition-all duration-300 sm:w-auto sm:p-4 ${
                  activeSection === "delete-log"
                    ? "border-red-500 bg-gradient-to-br from-red-50 to-red-100 shadow-lg ring-2 ring-red-200"
                    : "border-gray-200 bg-white hover:border-red-300 hover:shadow-md"
                }`}
              >
                <div className="flex flex-col items-center gap-1.5 text-center sm:gap-2">
                  <div className={`rounded-lg p-2 transition-colors sm:p-3 ${
                    activeSection === "delete-log" ? "bg-red-500 text-white" : "bg-gray-100 text-gray-600"
                  } transition-colors`}>
                    <Trash2 className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>
                  <div>
                    <p className={`font-semibold text-xs ${
                      activeSection === "delete-log" ? "text-red-900" : "text-gray-700"
                    }`}>
                      Deleted Log
                    </p>
                    <p className="mt-0.5 hidden text-[10px] text-gray-500 sm:mt-0.5 sm:block sm:text-xs">
                      {deleteLogs.length} records
                    </p>
                  </div>
                </div>
              </div>

              {/* Quarantine Logs Card */}
              <div
                onClick={() => setActiveSection("quarantine-logs")}
                className={`relative w-[6.75rem] shrink-0 cursor-pointer rounded-xl border-2 p-2.5 transition-all duration-300 sm:w-auto sm:p-4 ${
                  activeSection === "quarantine-logs"
                    ? "border-amber-500 bg-gradient-to-br from-amber-50 to-orange-100 shadow-lg ring-2 ring-amber-200"
                    : "border-gray-200 bg-white hover:border-amber-300 hover:shadow-md"
                }`}
              >
                <div className="flex flex-col items-center gap-1.5 text-center sm:gap-2">
                  <div className={`rounded-lg p-2 transition-colors sm:p-3 ${
                    activeSection === "quarantine-logs" ? "bg-amber-500 text-white" : "bg-gray-100 text-gray-600"
                  } transition-colors`}>
                    <ShieldAlert className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>
                  <div>
                    <p className={`font-semibold text-xs ${
                      activeSection === "quarantine-logs" ? "text-amber-900" : "text-gray-700"
                    }`}>
                      Quarantine
                    </p>
                    <p className="mt-0.5 hidden text-[10px] text-gray-500 sm:mt-0.5 sm:block sm:text-xs">
                      View logs
                    </p>
                  </div>
                </div>
              </div>

              {/* User Requests (Notifications) Card */}
              <div
                onClick={() => setActiveSection("user-requests")}
                className={`relative w-[6.75rem] shrink-0 cursor-pointer rounded-xl border-2 p-2.5 transition-all duration-300 sm:w-auto sm:p-4 ${
                  activeSection === "user-requests"
                    ? "border-amber-500 bg-gradient-to-br from-amber-50 to-amber-100 shadow-lg ring-2 ring-amber-200"
                    : "border-gray-200 bg-white hover:border-amber-300 hover:shadow-md"
                }`}
              >
                <div className="flex flex-col items-center gap-1.5 text-center sm:gap-2">
                  <div className={`rounded-lg p-2 transition-colors sm:p-3 ${
                    activeSection === "user-requests" ? "bg-amber-500 text-white" : "bg-gray-100 text-gray-600"
                  } transition-colors`}>
                    <Bell className="h-5 w-5 sm:h-6 sm:w-6" />
                  </div>
                  <div>
                    <p className={`font-semibold text-xs ${
                      activeSection === "user-requests" ? "text-amber-900" : "text-gray-700"
                    }`}>
                      User Requests
                    </p>
                    <p className="mt-0.5 hidden text-[10px] text-gray-500 sm:mt-0.5 sm:block sm:text-xs">
                      Shipment · Inventory · Return · Dispose · Delete · Quarantine
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </CardHeader>
      </Card>

      {/* Quarantine Logs */}
      {activeSection === "quarantine-logs" && (
        <QuarantineRequestsManagement
          selectedUser={selectedUser}
          inventory={inventory}
          defaultStatusFilter="all"
        />
      )}

      {/* User Requests (per-user notifications) */}
      {activeSection === "user-requests" && (
        <Card className="min-w-0 overflow-hidden border-2 border-amber-200 shadow-lg">
          <CardHeader className="border-b bg-gradient-to-r from-amber-50 to-yellow-50 px-3 py-3 sm:px-6 sm:py-4">
            <CardTitle className="truncate text-base sm:text-lg">
              User Requests — {selectedUser.name}
            </CardTitle>
            <CardDescription className="text-xs sm:text-sm">
              Process this user&apos;s outbound, inbound, return, dispose, delete, and quarantine
              requests.
            </CardDescription>
          </CardHeader>
          <CardContent className="min-w-0 px-3 sm:px-6">
            <Tabs
              value={userRequestsTab}
              onValueChange={(v) => setUserRequestsTab(v as UserRequestsTab)}
              className="w-full min-w-0"
            >
              <TabsList className="grid h-auto w-full grid-cols-3 gap-0.5 bg-muted p-0.5 sm:grid-cols-6 sm:gap-1 sm:p-1">
                <TabsTrigger value="shipment" className="min-h-8 px-1 text-[10px] sm:min-h-[40px] sm:px-3 sm:text-sm">
                  Outbound
                </TabsTrigger>
                <TabsTrigger value="inventory" className="min-h-8 px-1 text-[10px] sm:min-h-[40px] sm:px-3 sm:text-sm">
                  Inbound
                </TabsTrigger>
                <TabsTrigger value="return" className="min-h-8 px-1 text-[10px] sm:min-h-[40px] sm:px-3 sm:text-sm">
                  Returns
                </TabsTrigger>
                <TabsTrigger value="dispose" className="min-h-8 px-1 text-[10px] sm:min-h-[40px] sm:px-3 sm:text-sm">
                  Dispose
                </TabsTrigger>
                <TabsTrigger value="delete" className="min-h-8 px-1 text-[10px] sm:min-h-[40px] sm:px-3 sm:text-sm">
                  Delete
                </TabsTrigger>
                <TabsTrigger value="quarantine" className="min-h-8 px-1 text-[10px] sm:min-h-[40px] sm:px-3 sm:text-sm">
                  Quarantine
                </TabsTrigger>
              </TabsList>
              <TabsContent value="shipment" className="mt-3 min-w-0 focus-visible:outline-none sm:mt-4">
                <ShipmentRequestsManagement selectedUser={selectedUser} inventory={inventory} initialRequestId={initialRequestId} />
              </TabsContent>
              <TabsContent value="inventory" className="mt-3 min-w-0 focus-visible:outline-none sm:mt-4">
                <InventoryRequestsManagement selectedUser={selectedUser} initialRequestId={initialRequestId} />
              </TabsContent>
              <TabsContent value="return" className="mt-3 min-w-0 focus-visible:outline-none sm:mt-4">
                <ProductReturnsManagement
                  managedUsers={selectedUser ? [selectedUser] : []}
                  filterUserId={selectedUser?.uid}
                  initialReturnId={initialRequestId}
                  pinActionableToTop
                />
              </TabsContent>
              <TabsContent value="dispose" className="mt-3 min-w-0 focus-visible:outline-none sm:mt-4">
                <DisposeRequestsManagement selectedUser={selectedUser} inventory={inventory} initialRequestId={initialRequestId} />
              </TabsContent>
              <TabsContent value="delete" className="mt-3 min-w-0 focus-visible:outline-none sm:mt-4">
                <DeleteRequestsManagement
                  selectedUser={selectedUser}
                  inventory={inventory}
                  initialRequestId={initialRequestId}
                  onInventoryDeleted={async (item) => {
                    await syncExternalInventoryIfNeeded(item as any, 0, selectedUser.uid);
                  }}
                />
              </TabsContent>
              <TabsContent value="quarantine" className="mt-3 min-w-0 focus-visible:outline-none sm:mt-4">
                <QuarantineRequestsManagement
                  selectedUser={selectedUser}
                  inventory={inventory}
                  initialRequestId={initialRequestId}
                  pinActionableToTop
                />
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      )}

      {/* Current Inventory */}
      {activeSection === "current-inventory" && (
      <div className="min-w-0 space-y-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-muted-foreground sm:text-base">
            Manage products in <span className="font-medium text-foreground">{selectedUser.name}</span>
            {" "}({filteredInventory.length})
          </p>
            <Button
              variant="outline"
              size="sm"
              onClick={handleDownloadInventory}
              disabled={filteredInventory.length === 0}
            className="flex min-h-[44px] w-full items-center gap-2 sm:min-h-9 sm:w-auto"
            >
              <Download className="h-4 w-4" />
            Download Excel
            </Button>
          </div>
          {loading ? (
            <div className="space-y-4">
              {[1, 2, 3].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-lg bg-muted" />
              ))}
            </div>
          ) : (
            <InventoryTable
              data={inventory}
              ownerUserId={selectedUser.uid}
              ownerUserName={selectedUser.name ?? selectedUser.email ?? "User"}
              adminActions={{
                onRestock: handleRestockProduct,
              onCorrectLastRestock: handleCorrectLastRestock,
                onEdit: handleEditProductWithLog,
                onDispose: handleRecycleProduct,
                onDelete: handleDeleteProduct,
              }}
            />
          )}
      </div>
      )}

      {activeSection === "move-inventory" && (
        <Card className="min-w-0 overflow-hidden border-2 border-emerald-200 shadow-lg">
          <CardHeader className="border-b bg-gradient-to-r from-emerald-50 to-emerald-100 px-3 py-3 sm:px-6 sm:py-4">
            <CardTitle className="flex items-center gap-2 text-base text-emerald-900 sm:text-lg">
              <ArrowRight className="h-5 w-5 shrink-0" />
              <span className="min-w-0">
                <span className="sm:hidden">Qty relocate</span>
                <span className="hidden sm:inline">Relocate quantity (no putaway)</span>
              </span>
            </CardTitle>
            <CardDescription className="text-xs text-emerald-700 sm:text-sm">
              Adjusts this user&apos;s location quantities only — not warehouse labels or putaway.
              Site-to-site with putaway:{" "}
              <a href="/admin/dashboard/internal-move" className="font-medium text-emerald-900 underline">
                Internal Move
              </a>
              .
            </CardDescription>
          </CardHeader>
          <CardContent className="min-w-0 space-y-4 p-3 sm:space-y-6 sm:p-6">
            <div className="grid min-w-0 gap-3 sm:gap-4 md:grid-cols-2">
              <div className="min-w-0 space-y-2 md:col-span-2">
                <Label>Inventory Item</Label>
                <Popover open={moveItemPickerOpen} onOpenChange={setMoveItemPickerOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      role="combobox"
                      aria-expanded={moveItemPickerOpen}
                      className="h-auto min-h-10 w-full min-w-0 justify-between gap-2 px-3 py-2 text-left"
                    >
                      <span className="min-w-0 flex-1 truncate">
                      {moveInventoryItemId
                        ? (() => {
                            const selected = movableInventory.find((item) => item.id === moveInventoryItemId);
                            if (!selected) return "Select item to move";
                            return `${selected.productName}${(selected as any).sku ? ` | SKU: ${(selected as any).sku}` : ""} | Qty: ${selected.quantity}`;
                          })()
                        : "Select item to move"}
                      </span>
                      <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="start"
                    className="w-[min(100vw-2rem,var(--radix-popover-trigger-width))] max-w-[calc(100vw-2rem)] p-0"
                  >
                    <div className="border-b p-2">
                      <Input
                        placeholder="Search by name or SKU..."
                        value={moveItemSearchTerm}
                        onChange={(e) => setMoveItemSearchTerm(e.target.value)}
                        className="h-9"
                      />
                    </div>
                    <div className="max-h-72 overflow-y-auto p-1">
                      {movableInventory
                        .filter((item) => {
                          const q = moveItemSearchTerm.trim().toLowerCase();
                          if (!q) return true;
                          const name = String(item.productName || "").toLowerCase();
                          const sku = String((item as any).sku || "").toLowerCase();
                          return name.includes(q) || sku.includes(q);
                        })
                        .map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              setMoveInventoryItemId(item.id);
                              setMoveItemPickerOpen(false);
                            }}
                            className={`group w-full min-w-0 rounded-sm px-2 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground ${
                              moveInventoryItemId === item.id
                                ? "bg-accent text-accent-foreground"
                                : ""
                            }`}
                          >
                            <span className="block truncate font-medium">{item.productName}</span>
                            <span
                              className={`mt-0.5 block truncate text-xs text-muted-foreground group-hover:text-accent-foreground/85 ${
                                moveInventoryItemId === item.id
                                  ? "text-accent-foreground/85"
                                  : ""
                              }`}
                            >
                              {(item as any).sku ? `SKU: ${(item as any).sku} · ` : ""}
                              Qty: {item.quantity}
                            </span>
                          </button>
                        ))}
                    </div>
                  </PopoverContent>
                </Popover>
              </div>

              <div className="min-w-0 space-y-2">
                <Label>From Location</Label>
                <Select value={moveFromLocationId} onValueChange={setMoveFromLocationId}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Select source" />
                  </SelectTrigger>
                  <SelectContent>
                    {activeLocations.map((loc) => (
                      <SelectItem key={loc.id} value={loc.id}>
                        {loc.name || loc.id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="min-w-0 space-y-2">
                <Label>To Location</Label>
                <Select value={moveToLocationId} onValueChange={setMoveToLocationId}>
                  <SelectTrigger className="w-full">
                    <SelectValue placeholder="Select destination" />
                  </SelectTrigger>
                  <SelectContent>
                    {activeLocations
                      .filter((loc) => loc.id !== moveFromLocationId)
                      .map((loc) => (
                        <SelectItem key={loc.id} value={loc.id}>
                          {loc.name || loc.id}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="min-w-0 space-y-2">
                <Label>Quantity</Label>
                <Input
                  type="number"
                  min={1}
                  max={selectedMoveItem?.quantity || 1}
                  value={moveQuantity}
                  onChange={(e) => setMoveQuantity(Math.max(1, Number.parseInt(e.target.value || "1", 10)))}
                  className="w-full"
                />
              </div>

              <div className="min-w-0 space-y-2 md:col-span-2">
                <Label>Reason (optional)</Label>
                <Input
                  placeholder="Overflow, balancing, capacity adjustment..."
                  value={moveReason}
                  onChange={(e) => setMoveReason(e.target.value)}
                  className="w-full"
                />
              </div>
            </div>

            <div className="flex justify-stretch sm:justify-end">
              <Button
                onClick={handleMoveInventory}
                disabled={isMovingInventory || !moveInventoryItemId}
                className="min-h-11 w-full sm:w-auto"
              >
                {isMovingInventory && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Relocate quantity
              </Button>
            </div>

            <div className="min-w-0 space-y-3 border-t pt-4">
              <h4 className="text-sm font-semibold">Recent Transfer Log</h4>
              {sortedTransferLogs.length === 0 ? (
                <p className="text-sm text-muted-foreground">No internal transfers recorded yet.</p>
              ) : (
                <div className="space-y-2">
                  {sortedTransferLogs.slice(0, 15).map((log) => (
                    <div key={log.id} className="min-w-0 rounded-md border p-2.5 text-sm sm:p-3">
                      <p className="break-words font-medium">
                        {log.productName} {(log as any).sku ? `(${(log as any).sku})` : ""} - {log.quantity} units
                      </p>
                      <p className="break-words text-muted-foreground">
                        {(log as any).fromLocationName || log.fromLocationId} → {(log as any).toLocationName || log.toLocationId}
                      </p>
                      <p className="mt-1 break-words text-xs text-muted-foreground">
                        By {(log as any).movedBy || "Admin"} on {formatDate((log as any).movedAt)}
                        {(log as any).reason ? ` | Reason: ${(log as any).reason}` : ""}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Shipped Orders (Conditional) */}
      {/* Add Inventory Section */}
      {activeSection === "add-inventory" && selectedUser && (
        <Card className="min-w-0 overflow-hidden border-2 border-indigo-200 shadow-lg">
          <CardHeader className="border-b bg-gradient-to-r from-indigo-50 to-indigo-100 px-3 py-3 sm:px-6 sm:py-4">
            <CardTitle className="flex items-center gap-2 text-base text-indigo-900 sm:text-lg">
              <Plus className="h-5 w-5 shrink-0" />
              Add New Inventory
            </CardTitle>
            <CardDescription className="text-xs text-indigo-700 sm:text-sm">
              Quick Add: stock live with putaway. Create Request: partner/admin auto-approves (ready for warehouse receive); clients wait for approval.
            </CardDescription>
          </CardHeader>
          <CardContent className="min-w-0 space-y-3 p-3 sm:space-y-4 sm:p-6">
            <Tabs
              value={addInventoryMode}
              onValueChange={(v) => setAddInventoryMode(v as "quick" | "request")}
              className="min-w-0 w-full"
            >
              <TabsList className="grid h-auto w-full grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                <TabsTrigger
                  value="quick"
                  className="min-h-[40px] rounded-md px-2 text-xs sm:text-sm data-[state=active]:bg-indigo-600 data-[state=active]:text-white"
                >
                  Quick Add
                </TabsTrigger>
                <TabsTrigger
                  value="request"
                  className="min-h-[40px] rounded-md px-2 text-xs sm:text-sm data-[state=active]:bg-indigo-600 data-[state=active]:text-white"
                >
                  Create Request
                </TabsTrigger>
              </TabsList>
              <TabsContent value="quick" className="mt-3 min-w-0 focus-visible:outline-none sm:mt-4">
                <AdminQuickInboundForm
                  userId={selectedUser.uid}
                  userName={selectedUser.name ?? selectedUser.email ?? "User"}
                />
              </TabsContent>
              <TabsContent value="request" className="mt-3 min-w-0 focus-visible:outline-none sm:mt-4">
                <AddInventoryRequestForm
                  targetUserId={selectedUser.uid}
                  targetUserName={selectedUser.name ?? selectedUser.email ?? "User"}
                  mode="inline"
                />
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      )}

      {/* Ship Inventory Section */}
      {activeSection === "ship-inventory" && selectedUser && (
        <Card className="min-w-0 overflow-hidden border-2 border-cyan-200 shadow-lg">
          <CardHeader className="border-b bg-gradient-to-r from-cyan-50 to-cyan-100 px-3 py-3 sm:px-6 sm:py-4">
            <CardTitle className="flex items-center gap-2 text-base text-cyan-900 sm:text-lg">
              <Truck className="h-5 w-5 shrink-0" />
              Ship Inventory
            </CardTitle>
            <CardDescription className="text-xs text-cyan-700 sm:text-sm">
              Quick Ship: full outbound + dispatch immediately. Create Request: pending approval for{" "}
              {selectedUser.name}.
            </CardDescription>
          </CardHeader>
          <CardContent className="min-w-0 space-y-3 p-3 sm:space-y-4 sm:p-6">
            <Tabs
              value={shipInventoryMode}
              onValueChange={(v) => setShipInventoryMode(v as "quick" | "request")}
              className="min-w-0 w-full"
            >
              <TabsList className="grid h-auto w-full grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                <TabsTrigger
                  value="quick"
                  className="min-h-[40px] rounded-md px-2 text-xs sm:text-sm data-[state=active]:bg-cyan-600 data-[state=active]:text-white"
                >
                  Quick Ship
                </TabsTrigger>
                <TabsTrigger
                  value="request"
                  className="min-h-[40px] rounded-md px-2 text-xs sm:text-sm data-[state=active]:bg-cyan-600 data-[state=active]:text-white"
                >
                  <span className="sm:hidden">Create Request</span>
                  <span className="hidden sm:inline">Create Outbound Shipment Request</span>
                </TabsTrigger>
              </TabsList>
              <TabsContent value="quick" className="mt-3 min-w-0 focus-visible:outline-none sm:mt-4">
                <AdminQuickOutboundForm
                  userId={selectedUser.uid}
                  userName={selectedUser.name ?? selectedUser.email ?? "User"}
                  userProfile={selectedUser}
                  inventory={inventory}
                />
              </TabsContent>
              <TabsContent value="request" className="mt-3 min-w-0 focus-visible:outline-none sm:mt-4">
                <CreateShipmentWithLabelsForm
                  inventory={inventory}
                  targetUserId={selectedUser.uid}
                  targetUserName={selectedUser.name ?? selectedUser.email ?? "User"}
                  targetUserProfile={selectedUser}
                />
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      )}

      {activeSection === "shipped-orders" && selectedUser && (
        <Card>
          <CardHeader>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div>
                <CardTitle>Shipped Orders ({shipped.length})</CardTitle>
                <CardDescription>
                  Same view as client Shipped Orders for {selectedUser.name}
                </CardDescription>
              </div>
              <div className="grid grid-cols-1 sm:flex sm:flex-row gap-2 items-stretch sm:items-center w-full sm:w-auto">
                <DateRangePicker
                  fromDate={invoiceFromDate}
                  toDate={invoiceToDate}
                  setFromDate={setInvoiceFromDate}
                  setToDate={setInvoiceToDate}
                  className="w-full sm:w-64"
                />
                <Button
                  variant="default"
                  size="sm"
                  onClick={handleGenerateInvoice}
                  className="flex items-center gap-2 w-full sm:w-auto"
                >
                  <Download className="h-4 w-4" />
                  Generate Invoice
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleGenerateInvoiceForRange(invoiceFromDate, invoiceToDate)}
                  className="flex items-center gap-2 w-full sm:w-auto"
                  disabled={!invoiceFromDate || !invoiceToDate}
                >
                  <Download className="h-4 w-4" />
                  Generate (Range)
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleDownloadShipped}
                  disabled={shipped.length === 0}
                  className="flex items-center gap-2 w-full sm:w-auto"
                >
                  <Download className="h-4 w-4" />
                  Download CSV
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            <Suspense fallback={<div className="p-6 text-sm text-muted-foreground">Loading shipped orders...</div>}>
              <ShippedTable
                data={shipped}
                inventory={inventory}
                embedded
                admin={
                  authUser
                    ? {
                        clientUserId: selectedUser.uid,
                        getAuthToken: () => authUser.getIdToken(),
                        onDeleteShippedOrder: handleDeleteShippedOrder,
                        onCreateInvoice: (item) => {
                          setOutboundInvoiceShipments([item]);
                          setOutboundInvoiceOpen(true);
                        },
                        clientUser: selectedUser,
                        allowPrepcorexCreateInvoice:
                          selectedUser.outboundBilling?.prepcorexCreateInvoice !== false,
                      }
                    : undefined
                }
              />
            </Suspense>
            {outboundInvoiceOpen && outboundInvoiceShipments.length > 0 ? (
              <CreateOutboundInvoiceDialog
                open={outboundInvoiceOpen}
                onOpenChange={(open) => {
                  setOutboundInvoiceOpen(open);
                  if (!open) setOutboundInvoiceShipments([]);
                }}
                clientUser={selectedUser}
                shipments={outboundInvoiceShipments}
                shipmentRequestId={outboundInvoiceShipments[0]?.shipmentRequestId}
                mode={
                  selectedUser.outboundBilling?.prepcorexCreateInvoice === false
                    ? "crm_draft"
                    : "prepcorex"
                }
                onCreated={() => {
                  setOutboundInvoiceOpen(false);
                  setOutboundInvoiceShipments([]);
                }}
              />
            ) : null}
          </CardContent>
        </Card>
      )}

      {/* Restock Summary (Conditional) */}
      {activeSection === "restock-history" && (
        <Card className="min-w-0 overflow-hidden border-2 border-green-200 shadow-lg">
          <CardHeader className="border-b bg-gradient-to-r from-green-50 to-emerald-50 px-3 py-3 sm:px-6 sm:py-4">
            <div className="flex min-w-0 flex-col gap-3">
              <div className="min-w-0">
                <CardTitle className="text-base text-green-900 sm:text-lg">
                  Restock Summary ({filteredRestockHistory.length})
                </CardTitle>
                <CardDescription className="text-xs text-green-700 sm:text-sm">
                  History for {selectedUser.name}. Use Correct to fix qty/date/expiry.
                </CardDescription>
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                <div className="relative min-w-0 sm:col-span-2 lg:col-span-1">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    placeholder="Search product or restocked by..."
                    value={restockSearch}
                    onChange={(e) => {
                      setRestockSearch(e.target.value);
                      resetRestockHistoryPagination();
                    }}
                    className="h-9 pl-10 pr-10"
                  />
                  {restockSearch && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="absolute right-2 top-1/2 h-6 w-6 -translate-y-1/2 p-0"
                      onClick={() => {
                        setRestockSearch("");
                        resetRestockHistoryPagination();
                      }}
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  )}
                </div>
                <Select
                  value={restockDateFilter}
                  onValueChange={(value) => {
                  setRestockDateFilter(value);
                  resetRestockHistoryPagination();
                  }}
                >
                  <SelectTrigger className="h-9 w-full">
                    <Filter className="mr-2 h-4 w-4 shrink-0" />
                    <SelectValue placeholder="Filter by date" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Time</SelectItem>
                    <SelectItem value="today">Today</SelectItem>
                    <SelectItem value="week">This Week</SelectItem>
                    <SelectItem value="month">This Month</SelectItem>
                    <SelectItem value="year">This Year</SelectItem>
                  </SelectContent>
                </Select>
                <div className="min-w-0 w-full">
                <DateRangePicker
                  fromDate={restockFromDate}
                  toDate={restockToDate}
                  setFromDate={(d) => {
                    setRestockFromDate(d);
                    resetRestockHistoryPagination();
                  }}
                  setToDate={(d) => {
                    setRestockToDate(d);
                    resetRestockHistoryPagination();
                  }}
                    className="w-full"
                />
                </div>
              </div>
            </div>
          </CardHeader>
          <CardContent className="min-w-0 space-y-3 p-3 sm:space-y-4 sm:p-6">
            {restockHistoryLoading ? (
              <div className="space-y-3">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-20 animate-pulse rounded-lg bg-muted sm:h-16" />
                ))}
              </div>
            ) : filteredRestockHistory.length > 0 ? (
              <>
                {/* Mobile cards */}
                <div className="space-y-2 md:hidden">
                  {paginatedRestockHistory.map((item) => (
                    <div
                      key={item.id}
                      className="min-w-0 space-y-2.5 rounded-lg border border-green-200 bg-green-50/40 p-3"
                    >
                      <div className="flex min-w-0 items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <p className="break-words text-sm font-semibold text-slate-900">
                            {item.productName}
                          </p>
                          <p className="mt-0.5 inline-flex items-center gap-1 text-xs text-muted-foreground">
                            <Calendar className="h-3 w-3 shrink-0" />
                            {formatDate(item.restockedAt)}
                          </p>
                        </div>
                        <Badge className="shrink-0 bg-green-500 text-[10px] text-white">
                          +{item.restockedQuantity}
                        </Badge>
                      </div>
                      <div className="grid grid-cols-3 gap-2 rounded-md bg-white/80 px-2 py-1.5 text-center text-xs tabular-nums">
                        <div>
                          <p className="text-[10px] text-muted-foreground">Previous</p>
                          <p className="text-slate-700">{item.previousQuantity}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-muted-foreground">Added</p>
                          <p className="font-medium text-green-700">+{item.restockedQuantity}</p>
                        </div>
                        <div>
                          <p className="text-[10px] text-muted-foreground">New total</p>
                          <p className="font-semibold text-green-700">{item.newQuantity}</p>
                        </div>
                      </div>
                      <div className="space-y-1 text-xs text-slate-700">
                        <p className="truncate">
                          <span className="text-muted-foreground">By </span>
                          {item.restockedBy}
                        </p>
                        <p>
                          <span className="text-muted-foreground">Expiry </span>
                          {expiryBatchIso(item.expiryDate) || "—"}
                        </p>
                        {item.remarks ? (
                          <button
                            type="button"
                            className="block w-full break-words text-left text-green-800 underline-offset-2 hover:underline"
                            onClick={() => handleRemarksClick(item.remarks || "")}
                          >
                            {item.remarks}
                          </button>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {Array.isArray(item.imageUrls) && item.imageUrls.length > 0 ? (
                          <button
                            type="button"
                            onClick={() =>
                              openRestockImageViewer(
                                item.imageUrls || [],
                                `${item.productName} - ${formatDate(item.restockedAt)}`
                              )
                            }
                            className="inline-flex items-center gap-2 hover:opacity-90"
                          >
                            <span className="relative inline-flex">
                              <img
                                src={item.imageUrls[0]}
                                alt=""
                                className="h-9 w-9 rounded-md border object-cover"
                              />
                              {item.imageUrls.length > 1 && (
                                <span className="absolute -bottom-1 -right-1 rounded-full border border-white bg-green-600 px-1 py-0.5 text-[10px] leading-none text-white">
                                  +{item.imageUrls.length - 1}
                                </span>
                              )}
                            </span>
                            <span className="text-xs font-medium text-green-700">View pics</span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                            <ImageIcon className="h-3 w-3" />
                            No pics
                          </span>
                        )}
                        <div className="ml-auto flex items-center gap-1">
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-8 border-amber-300 px-2 text-xs text-amber-800 hover:bg-amber-50"
                            onClick={() => openCorrectRestock(item)}
                          >
                            <Edit className="mr-1 h-3.5 w-3.5" />
                            Correct
                          </Button>
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button variant="destructive" size="sm" className="h-8 w-8 p-0">
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent className="w-[calc(100vw-1.5rem)] max-w-lg">
                              <AlertDialogHeader>
                                <AlertDialogTitle>Delete Restock Entry</AlertDialogTitle>
                                <AlertDialogDescription>
                                  Are you sure you want to delete this restock record for &quot;
                                  {item.productName}&quot;?
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter className="flex-col gap-2 sm:flex-row">
                                <AlertDialogCancel className="w-full sm:w-auto">Cancel</AlertDialogCancel>
                                <AlertDialogAction
                                  onClick={() => handleDeleteRestockHistory(item)}
                                  className="w-full bg-red-600 hover:bg-red-700 sm:w-auto"
                                >
                                  Delete
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Desktop table */}
                <div className="hidden overflow-hidden rounded-lg border border-green-200 bg-green-50/30 md:block">
                <Table containerClassName="overflow-x-auto mouse-h-scroll">
                  <TableHeader className="bg-green-100/70">
                    <TableRow>
                      <TableHead className="min-w-[260px]">Product</TableHead>
                      <TableHead className="min-w-[120px]">Restocked Qty</TableHead>
                        <TableHead className="min-w-[120px]">Expiry</TableHead>
                      <TableHead className="min-w-[110px]">Previous</TableHead>
                      <TableHead className="min-w-[120px]">New Total</TableHead>
                      <TableHead className="min-w-[180px]">Restocked By</TableHead>
                      <TableHead className="min-w-[150px]">Date</TableHead>
                      <TableHead className="min-w-[140px]">Pictures</TableHead>
                      <TableHead className="min-w-[200px]">Remarks</TableHead>
                        <TableHead className="w-24 text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {paginatedRestockHistory.map((item) => (
                      <TableRow key={item.id} className="bg-white/70">
                          <TableCell className="font-semibold text-slate-900">
                            {item.productName}
                          </TableCell>
                        <TableCell>
                            <Badge className="bg-green-500 text-[10px] text-white">
                              +{item.restockedQuantity}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-sm text-slate-700">
                            {expiryBatchIso(item.expiryDate) || (
                              <span className="text-xs text-muted-foreground">-</span>
                            )}
                        </TableCell>
                        <TableCell className="text-slate-700">{item.previousQuantity}</TableCell>
                          <TableCell className="font-semibold text-green-700">
                            {item.newQuantity}
                          </TableCell>
                        <TableCell className="text-slate-700">{item.restockedBy}</TableCell>
                        <TableCell className="text-slate-700">
                          <span className="inline-flex items-center gap-1">
                            <Calendar className="h-3 w-3" />
                            {formatDate(item.restockedAt)}
                          </span>
                        </TableCell>
                        <TableCell>
                          {Array.isArray(item.imageUrls) && item.imageUrls.length > 0 ? (
                            <button
                              type="button"
                                onClick={() =>
                                  openRestockImageViewer(
                                    item.imageUrls || [],
                                    `${item.productName} - ${formatDate(item.restockedAt)}`
                                  )
                                }
                              className="inline-flex items-center gap-2 hover:opacity-90"
                              title="View pictures"
                            >
                              <span className="relative inline-flex">
                                <img
                                  src={item.imageUrls[0]}
                                  alt="restock-pic"
                                  className="h-9 w-9 rounded-md border object-cover"
                                />
                                {item.imageUrls.length > 1 && (
                                    <span className="absolute -bottom-1 -right-1 rounded-full border border-white bg-green-600 px-1 py-0.5 text-[10px] leading-none text-white">
                                    +{item.imageUrls.length - 1}
                                  </span>
                                )}
                              </span>
                                <span className="text-xs font-medium text-green-700">View</span>
                            </button>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                              <ImageIcon className="h-3 w-3" />
                              None
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-slate-700">
                          {item.remarks ? (
                            <Button
                              variant="ghost"
                              size="sm"
                                className="h-auto max-w-[220px] justify-start truncate p-1 text-left text-xs"
                              onClick={() => handleRemarksClick(item.remarks || "")}
                              title={item.remarks}
                            >
                              {item.remarks}
                            </Button>
                          ) : (
                            <span className="text-xs text-muted-foreground">-</span>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                            <div className="inline-flex items-center gap-1">
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-7 border-amber-300 px-2 text-xs text-amber-800 hover:bg-amber-50"
                                title="Correct restock qty, date, or expiry"
                                onClick={() => openCorrectRestock(item)}
                              >
                                <Edit className="mr-1 h-3.5 w-3.5" />
                                Correct
                              </Button>
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button variant="destructive" size="sm" className="h-7 w-7 p-0">
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>Delete Restock Entry</AlertDialogTitle>
                                <AlertDialogDescription>
                                      Are you sure you want to delete this restock record for &quot;
                                      {item.productName}&quot;?
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>Cancel</AlertDialogCancel>
                                <AlertDialogAction
                                  onClick={() => handleDeleteRestockHistory(item)}
                                  className="bg-red-600 hover:bg-red-700"
                                >
                                  Delete
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                            </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              </>
            ) : (
              <div className="py-8 text-center">
                <History className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
                <h3 className="mb-2 text-base font-semibold sm:text-lg">No restock summary</h3>
                <p className="text-sm text-muted-foreground">
                  {restockHistory.length === 0
                    ? "No products have been restocked yet."
                    : "No restocks match your search or date filter."}
                </p>
              </div>
            )}

            {/* Pagination Controls for Restock Summary */}
            {filteredRestockHistory.length > itemsPerPage && (
              <div className="mt-2 flex flex-col gap-3 border-t pt-3 sm:mt-4 sm:flex-row sm:items-center sm:justify-between sm:pt-4">
                <div className="text-xs text-muted-foreground sm:text-sm">
                  Showing {restockHistoryStartIndex + 1}–
                  {Math.min(restockHistoryEndIndex, filteredRestockHistory.length)} of{" "}
                  {filteredRestockHistory.length}
                </div>
                <div className="grid grid-cols-3 items-center gap-2 sm:flex">
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full sm:w-auto"
                    onClick={() => setRestockHistoryPage((p) => Math.max(1, p - 1))}
                    disabled={restockHistoryPage === 1}
                  >
                    Prev
                  </Button>
                  <span className="text-center text-xs sm:text-sm">
                    {restockHistoryPage}/{restockHistoryTotalPages}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full sm:w-auto"
                    onClick={() =>
                      setRestockHistoryPage((p) => Math.min(restockHistoryTotalPages, p + 1))
                    }
                    disabled={restockHistoryPage === restockHistoryTotalPages}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Disposed Inventory Section */}
      {activeSection === "recycle-bin" && (
        <Card className="min-w-0 overflow-hidden border-2 border-orange-200 shadow-lg">
          <CardHeader className="border-b bg-gradient-to-r from-orange-50 to-amber-50 px-3 py-3 sm:px-6 sm:py-4">
            <div className="flex min-w-0 flex-col gap-3">
              <div className="min-w-0">
                <CardTitle className="text-base text-orange-700 sm:text-lg">
                  Disposed Inventory ({filteredRecycledInventory.length})
                </CardTitle>
                <CardDescription className="text-xs sm:text-sm">
                  Recycled items for {selectedUser.name}
                </CardDescription>
              </div>
              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="relative min-w-0 sm:col-span-2">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    placeholder="Search product, reason, or admin..."
                    value={recycleSearch}
                    onChange={(e) => {
                      setRecycleSearch(e.target.value);
                      resetRecyclePagination();
                    }}
                    className="h-9 pl-10 pr-10"
                  />
                  {recycleSearch && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="absolute right-2 top-1/2 h-6 w-6 -translate-y-1/2 p-0"
                      onClick={() => setRecycleSearch("")}
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  )}
                </div>
                <Select
                  value={recycleDateFilter}
                  onValueChange={(value) => {
                    setRecycleDateFilter(value);
                    resetRecyclePagination();
                  }}
                >
                  <SelectTrigger className="h-9 w-full">
                    <SelectValue placeholder="Filter by date" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Time</SelectItem>
                    <SelectItem value="today">Today</SelectItem>
                    <SelectItem value="week">This Week</SelectItem>
                    <SelectItem value="month">This Month</SelectItem>
                    <SelectItem value="year">This Year</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardHeader>
          <CardContent className="min-w-0 space-y-3 p-3 sm:space-y-4 sm:p-6">
                {recycledInventoryLoading ? (
              <div className="space-y-3">
                    {[1, 2].map((i) => (
                  <div key={i} className="h-20 animate-pulse rounded-lg bg-muted sm:h-16" />
                    ))}
                  </div>
                ) : filteredRecycledInventory.length > 0 ? (
              <>
                <div className="space-y-2 md:hidden">
                  {paginatedRecycledInventory.map((item) => (
                    <div
                      key={item.id}
                      className="min-w-0 space-y-2 rounded-lg border border-amber-200 bg-amber-50/40 p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 flex-1 break-words text-sm font-semibold text-gray-900">
                          {item.productName}
                        </p>
                        <Badge className="shrink-0 bg-amber-500 text-[10px] text-white">
                          Qty: {item.quantity}
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          variant={item.status === "In Stock" ? "default" : "destructive"}
                          className="text-[10px]"
                        >
                          {item.status}
                        </Badge>
                        <span className="text-xs text-orange-700">
                          Disposed {formatDate(item.recycledAt)}
                        </span>
                      </div>
                      {item.remarks ? (
                        <p className="break-words text-xs text-amber-900">{item.remarks}</p>
                      ) : null}
                      <p className="truncate text-xs text-muted-foreground">
                        By {item.recycledBy} · Added {formatDate(item.dateAdded)}
                      </p>
                    </div>
                  ))}
                </div>
                <div className="hidden overflow-hidden rounded-lg border border-amber-200 bg-amber-50/30 md:block">
                    <Table containerClassName="overflow-x-auto mouse-h-scroll">
                      <TableHeader className="bg-amber-100/70">
                        <TableRow>
                          <TableHead className="min-w-[220px]">Product</TableHead>
                          <TableHead className="min-w-[120px]">Quantity</TableHead>
                          <TableHead className="min-w-[120px]">Status</TableHead>
                          <TableHead className="min-w-[300px]">Reason</TableHead>
                          <TableHead className="min-w-[170px]">Disposed By</TableHead>
                          <TableHead className="min-w-[150px]">Added</TableHead>
                          <TableHead className="min-w-[150px]">Disposed</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {paginatedRecycledInventory.map((item) => (
                          <TableRow key={item.id} className="bg-white/80">
                          <TableCell className="font-semibold text-gray-900">
                            {item.productName}
                          </TableCell>
                            <TableCell>
                            <Badge className="bg-amber-500 text-[10px] text-white">
                              Qty: {item.quantity}
                            </Badge>
                            </TableCell>
                            <TableCell>
                            <Badge
                              variant={item.status === "In Stock" ? "default" : "destructive"}
                              className="text-[10px]"
                            >
                                {item.status}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-amber-900">{item.remarks || "—"}</TableCell>
                            <TableCell className="text-gray-700">{item.recycledBy}</TableCell>
                            <TableCell className="text-gray-600">{formatDate(item.dateAdded)}</TableCell>
                          <TableCell className="font-medium text-orange-700">
                            {formatDate(item.recycledAt)}
                          </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
              </>
            ) : (
              <div className="py-8 text-center">
                <RotateCcw className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
                <h3 className="mb-2 text-base font-semibold sm:text-lg">No disposed inventory items</h3>
                <p className="text-sm text-muted-foreground">
                  {recycledInventory.length === 0
                    ? "No inventory items have been disposed yet."
                    : "No disposed inventory items match your search or date filter."}
                    </p>
                  </div>
                )}

                {filteredRecycledInventory.length > itemsPerPage && (
              <div className="mt-2 flex flex-col gap-3 border-t pt-3 sm:flex-row sm:items-center sm:justify-between sm:pt-4">
                <div className="text-xs text-muted-foreground sm:text-sm">
                  Showing {recycleStartIndex + 1}–
                  {Math.min(recycleEndIndex, filteredRecycledInventory.length)} of{" "}
                  {filteredRecycledInventory.length}
                    </div>
                <div className="grid grid-cols-3 items-center gap-2 sm:flex">
                      <Button
                        variant="outline"
                        size="sm"
                    className="w-full sm:w-auto"
                    onClick={() => setRecyclePage((p) => Math.max(1, p - 1))}
                        disabled={recyclePage === 1}
                      >
                    Prev
                      </Button>
                  <span className="text-center text-xs sm:text-sm">
                    {recyclePage}/{recycleTotalPages}
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                    className="w-full sm:w-auto"
                    onClick={() => setRecyclePage((p) => Math.min(recycleTotalPages, p + 1))}
                        disabled={recyclePage === recycleTotalPages}
                      >
                        Next
                      </Button>
                    </div>
                  </div>
                )}
          </CardContent>
        </Card>
      )}

      {/* Deleted Logs Section */}
      {activeSection === "delete-log" && (
      <Card className="relative z-10 min-w-0 overflow-hidden border-2 border-red-200 shadow-lg">
        <CardHeader className="border-b bg-gradient-to-r from-red-50 to-rose-50 px-3 py-3 sm:px-6 sm:py-4">
          <div className="flex min-w-0 flex-col gap-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <CardTitle className="text-base text-red-600 sm:text-lg">
                  Deleted Logs ({filteredDeleteLogs.length})
                </CardTitle>
                <CardDescription className="text-xs sm:text-sm">
                  Permanently deleted products for {selectedUser.name}
                </CardDescription>
            </div>
              <Button
                className="h-9 w-full shrink-0 sm:w-auto"
                onClick={() => setDeleteRequestDialogOpen(true)}
                disabled={!selectedUser || inventory.length === 0}
              >
                <Plus className="mr-1 h-4 w-4" />
                Submit for user
              </Button>
            </div>
            <div className="relative z-20 grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <div className="relative min-w-0 sm:col-span-2 lg:col-span-1">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Search product, reason, or admin..."
                  value={deleteLogsSearch}
                  onChange={(e) => {
                    setDeleteLogsSearch(e.target.value);
                    resetDeleteLogsPagination();
                  }}
                  className="h-9 bg-background pl-10 pr-10"
                />
                {deleteLogsSearch && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="absolute right-2 top-1/2 h-6 w-6 -translate-y-1/2 p-0"
                    onClick={() => setDeleteLogsSearch("")}
                  >
                    <X className="h-3 w-3" />
                  </Button>
                )}
              </div>
              <Select
                value={deleteLogsDateFilter}
                onValueChange={(value) => {
                setDeleteLogsDateFilter(value);
                resetDeleteLogsPagination();
                }}
              >
                <SelectTrigger className="h-9 w-full bg-background">
                  <SelectValue placeholder="Filter by date" />
                </SelectTrigger>
                <SelectContent className="z-[100]">
                  <SelectItem value="all">All Time</SelectItem>
                  <SelectItem value="today">Today</SelectItem>
                  <SelectItem value="week">This Week</SelectItem>
                  <SelectItem value="month">This Month</SelectItem>
                  <SelectItem value="year">This Year</SelectItem>
                </SelectContent>
              </Select>
              <div className="min-w-0 w-full">
              <DateRangePicker
                fromDate={deleteLogsFromDate}
                toDate={deleteLogsToDate}
                setFromDate={(d) => {
                  setDeleteLogsFromDate(d);
                  resetDeleteLogsPagination();
                }}
                setToDate={(d) => {
                  setDeleteLogsToDate(d);
                  resetDeleteLogsPagination();
                }}
                  className="w-full"
              />
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent className="min-w-0 space-y-3 p-3 sm:space-y-4 sm:p-6">
          {deleteLogsLoading ? (
            <div className="space-y-3">
              {[1, 2].map((i) => (
                <div key={i} className="h-20 animate-pulse rounded-lg bg-muted sm:h-16" />
              ))}
            </div>
          ) : filteredDeleteLogs.length > 0 ? (
            <>
              <div className="space-y-2 md:hidden">
                {paginatedDeleteLogs.map((item) => (
                  <div
                    key={item.id}
                    className="min-w-0 space-y-2 rounded-lg border border-red-200 bg-red-50/40 p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="min-w-0 flex-1 break-words text-sm font-semibold text-slate-900">
                        {item.productName}
                      </p>
                      <Badge className="shrink-0 bg-red-500 text-[10px] text-white">
                        -{item.quantity}
                      </Badge>
              </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant={item.status === "In Stock" ? "default" : "destructive"}
                        className="text-[10px]"
                      >
                        {item.status}
                      </Badge>
                      <span className="text-xs font-medium text-red-700">
                        Deleted {formatDate(item.deletedAt)}
                      </span>
            </div>
                    {item.reason ? (
                      <p className="break-words text-xs text-red-800">{item.reason}</p>
                    ) : null}
                    <p className="truncate text-xs text-muted-foreground">
                      By {item.deletedBy} · Added {formatDate(item.dateAdded)}
                    </p>
          </div>
              ))}
            </div>
              <div className="hidden overflow-hidden rounded-lg border border-red-200 bg-red-50/30 md:block">
              <Table containerClassName="overflow-x-auto mouse-h-scroll">
                <TableHeader className="bg-red-100/70">
                  <TableRow>
                    <TableHead className="min-w-[240px]">Product</TableHead>
                    <TableHead className="min-w-[110px]">Quantity</TableHead>
                    <TableHead className="min-w-[120px]">Status</TableHead>
                    <TableHead className="min-w-[150px]">Added</TableHead>
                    <TableHead className="min-w-[150px]">Deleted</TableHead>
                    <TableHead className="min-w-[170px]">Deleted By</TableHead>
                    <TableHead className="min-w-[260px]">Reason</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedDeleteLogs.map((item) => (
                    <TableRow key={item.id} className="bg-white/70">
                        <TableCell className="font-semibold text-slate-900">
                          {item.productName}
                        </TableCell>
                      <TableCell>
                          <Badge className="bg-red-500 text-[10px] text-white">
                            -{item.quantity}
                          </Badge>
                      </TableCell>
                      <TableCell>
                          <Badge
                            variant={item.status === "In Stock" ? "default" : "destructive"}
                            className="text-[10px]"
                          >
                          {item.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-slate-700">{formatDate(item.dateAdded)}</TableCell>
                        <TableCell className="font-semibold text-red-700">
                          {formatDate(item.deletedAt)}
                        </TableCell>
                      <TableCell className="text-slate-700">{item.deletedBy}</TableCell>
                      <TableCell className="text-red-800">{item.reason}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            </>
          ) : (
            <div className="py-8 text-center">
              <Trash2 className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
              <h3 className="mb-2 text-base font-semibold sm:text-lg">No deleted products</h3>
              <p className="text-sm text-muted-foreground">
                {deleteLogs.length === 0
                  ? "No products have been permanently deleted yet."
                  : "No deleted products match your search or date filter."}
              </p>
            </div>
          )}

          {filteredDeleteLogs.length > itemsPerPage && (
            <div className="mt-2 flex flex-col gap-3 border-t pt-3 sm:flex-row sm:items-center sm:justify-between sm:pt-4">
              <div className="text-xs text-muted-foreground sm:text-sm">
                Showing {deleteLogsStartIndex + 1}–
                {Math.min(deleteLogsEndIndex, filteredDeleteLogs.length)} of{" "}
                {filteredDeleteLogs.length}
              </div>
              <div className="grid grid-cols-3 items-center gap-2 sm:flex">
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full sm:w-auto"
                  onClick={() => setDeleteLogsPage((p) => Math.max(1, p - 1))}
                  disabled={deleteLogsPage === 1}
                >
                  Prev
                </Button>
                <span className="text-center text-xs sm:text-sm">
                  {deleteLogsPage}/{deleteLogsTotalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full sm:w-auto"
                  onClick={() => setDeleteLogsPage((p) => Math.min(deleteLogsTotalPages, p + 1))}
                  disabled={deleteLogsPage === deleteLogsTotalPages}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      )}

      {selectedUser && adminUser ? (
        <DeleteRequestDialog
          open={deleteRequestDialogOpen}
          onOpenChange={setDeleteRequestDialogOpen}
          userId={selectedUser.uid}
          inventory={inventory}
          submitterUid={adminUser.uid}
          submitterName={adminUser.name || "Admin"}
          onBehalf
          ownerName={selectedUser.name || undefined}
          pendingProductIds={pendingDeleteIds}
        />
      ) : null}

      {/* Modification Logs Section */}
      {activeSection === "edit-log" && (
      <Card className="min-w-0 overflow-hidden border-2 border-blue-200 shadow-lg">
        <CardHeader className="border-b bg-gradient-to-r from-blue-50 to-sky-50 px-3 py-3 sm:px-6 sm:py-4">
          <div className="flex min-w-0 flex-col gap-3">
            <div className="min-w-0">
              <CardTitle className="text-base text-blue-600 sm:text-lg">
                Modification Logs ({filteredEditLogs.length})
              </CardTitle>
              <CardDescription className="text-xs sm:text-sm">
                Product edit history for {selectedUser.name}
              </CardDescription>
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              <div className="relative min-w-0 sm:col-span-2 lg:col-span-1">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Search product, reason, or admin..."
                  value={editLogsSearch}
                  onChange={(e) => {
                    setEditLogsSearch(e.target.value);
                    resetEditLogsPagination();
                  }}
                  className="h-9 pl-10 pr-10"
                />
                {editLogsSearch && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="absolute right-2 top-1/2 h-6 w-6 -translate-y-1/2 p-0"
                    onClick={() => setEditLogsSearch("")}
                  >
                    <X className="h-3 w-3" />
                  </Button>
                )}
              </div>
              <Select
                value={editLogsDateFilter}
                onValueChange={(value) => {
                setEditLogsDateFilter(value);
                resetEditLogsPagination();
                }}
              >
                <SelectTrigger className="h-9 w-full">
                  <SelectValue placeholder="Filter by date" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Time</SelectItem>
                  <SelectItem value="today">Today</SelectItem>
                  <SelectItem value="week">This Week</SelectItem>
                  <SelectItem value="month">This Month</SelectItem>
                  <SelectItem value="year">This Year</SelectItem>
                </SelectContent>
              </Select>
              <div className="min-w-0 w-full">
              <DateRangePicker
                fromDate={editLogsFromDate}
                toDate={editLogsToDate}
                setFromDate={(d) => {
                  setEditLogsFromDate(d);
                  resetEditLogsPagination();
                }}
                setToDate={(d) => {
                  setEditLogsToDate(d);
                  resetEditLogsPagination();
                }}
                  className="w-full"
              />
              </div>
            </div>
          </div>
        </CardHeader>
        <CardContent className="min-w-0 space-y-3 p-3 sm:space-y-4 sm:p-6">
          {editLogsLoading ? (
            <div className="space-y-3">
              {[1, 2].map((i) => (
                <div key={i} className="h-20 animate-pulse rounded-lg bg-muted sm:h-16" />
              ))}
            </div>
          ) : filteredEditLogs.length > 0 ? (
            <>
              <div className="space-y-2 md:hidden">
                {paginatedEditLogs.map((item) => (
                  <div
                    key={item.id}
                    className="min-w-0 space-y-2 rounded-lg border border-blue-200 bg-blue-50/40 p-3"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <p className="break-words text-sm font-semibold text-slate-900">
                        {item.productName}
                      </p>
                      {item.previousProductName &&
                      item.previousProductName !== item.productName ? (
                        <Badge variant="outline" className="text-[10px]">
                          Renamed
                        </Badge>
                      ) : null}
              </div>
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="rounded-md bg-white/80 px-2 py-1.5">
                        <p className="text-[10px] text-muted-foreground">Quantity</p>
                        <p className="inline-flex items-center gap-1 tabular-nums">
                          {item.previousQuantity}
                          <ArrowRight className="h-3 w-3 text-blue-500" />
                          <span className="font-semibold text-blue-700">{item.newQuantity}</span>
                        </p>
            </div>
                      <div className="rounded-md bg-white/80 px-2 py-1.5">
                        <p className="text-[10px] text-muted-foreground">Status</p>
                        <p className="inline-flex flex-wrap items-center gap-1">
                          <Badge variant="outline" className="text-[10px]">
                            {item.previousStatus}
                          </Badge>
                          <ArrowRight className="h-3 w-3 shrink-0 text-blue-500" />
                          <Badge className="bg-blue-500 text-[10px] text-white">
                            {item.newStatus}
                          </Badge>
                        </p>
          </div>
                    </div>
                    {item.reason ? (
                      <p className="break-words text-xs text-slate-700">{item.reason}</p>
                    ) : null}
                    <p className="inline-flex items-center gap-1 truncate text-xs text-muted-foreground">
                      <Calendar className="h-3 w-3 shrink-0" />
                      {formatDate(item.editedAt)} · {item.editedBy}
                    </p>
                  </div>
              ))}
            </div>
              <div className="hidden overflow-hidden rounded-lg border border-blue-200 bg-blue-50/30 md:block">
              <Table className="table-fixed" containerClassName="overflow-x-auto mouse-h-scroll">
                <TableHeader className="bg-blue-100/70">
                  <TableRow>
                    <TableHead className="w-[20%]">Product</TableHead>
                    <TableHead className="w-[16%]">Quantity</TableHead>
                    <TableHead className="w-[16%]">Status</TableHead>
                    <TableHead className="w-[20%]">Reason</TableHead>
                    <TableHead className="w-[14%]">Edited By</TableHead>
                    <TableHead className="w-[14%]">Date</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {paginatedEditLogs.map((item) => (
                    <TableRow key={item.id} className="bg-white/70">
                      <TableCell className="font-semibold text-slate-900">
                        <div className="flex items-center gap-2">
                          <span>{item.productName}</span>
                            {item.previousProductName &&
                            item.previousProductName !== item.productName ? (
                              <Badge variant="outline" className="text-[10px]">
                                Renamed
                              </Badge>
                            ) : null}
                        </div>
                      </TableCell>
                      <TableCell className="text-slate-700">
                        <div className="inline-flex items-center gap-2">
                          <span>{item.previousQuantity}</span>
                          <ArrowRight className="h-3 w-3 text-blue-500" />
                          <span className="font-semibold text-blue-700">{item.newQuantity}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="inline-flex items-center gap-2">
                            <Badge variant="outline" className="text-[10px]">
                              {item.previousStatus}
                            </Badge>
                          <ArrowRight className="h-3 w-3 text-blue-500" />
                            <Badge className="bg-blue-500 text-[10px] text-white">
                              {item.newStatus}
                            </Badge>
                        </div>
                      </TableCell>
                        <TableCell className="truncate text-slate-700" title={item.reason}>
                          {item.reason}
                        </TableCell>
                        <TableCell className="truncate text-slate-700">{item.editedBy}</TableCell>
                      <TableCell className="text-slate-700">
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="h-3 w-3" />
                          {formatDate(item.editedAt)}
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
            </>
          ) : (
            <div className="py-8 text-center">
              <Edit className="mx-auto mb-4 h-12 w-12 text-muted-foreground" />
              <h3 className="mb-2 text-base font-semibold sm:text-lg">No product edits</h3>
              <p className="text-sm text-muted-foreground">
                {editLogs.length === 0
                  ? "No products have been edited yet."
                  : "No product edits match your search or date filter."}
              </p>
            </div>
          )}

          {filteredEditLogs.length > itemsPerPage && (
            <div className="mt-2 flex flex-col gap-3 border-t pt-3 sm:flex-row sm:items-center sm:justify-between sm:pt-4">
              <div className="text-xs text-muted-foreground sm:text-sm">
                Showing {editLogsStartIndex + 1}–
                {Math.min(editLogsEndIndex, filteredEditLogs.length)} of {filteredEditLogs.length}
              </div>
              <div className="grid grid-cols-3 items-center gap-2 sm:flex">
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full sm:w-auto"
                  onClick={() => setEditLogsPage((p) => Math.max(1, p - 1))}
                  disabled={editLogsPage === 1}
                >
                  Prev
                </Button>
                <span className="text-center text-xs sm:text-sm">
                  {editLogsPage}/{editLogsTotalPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-full sm:w-auto"
                  onClick={() => setEditLogsPage((p) => Math.min(editLogsTotalPages, p + 1))}
                  disabled={editLogsPage === editLogsTotalPages}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      )}

      {/* Edit Product Dialog */}
      <Dialog
        open={!!editingProduct}
        onOpenChange={(open) => {
          if (!open) {
            setEditingProduct(null);
            setEditUnitMeasurements({ ...EMPTY_UNIT_MEASUREMENTS });
          }
        }}
      >
        <DialogContent className="w-[calc(100%-1rem)] max-h-[min(90dvh,90vh)] overflow-y-auto overscroll-contain p-4 sm:max-w-lg sm:p-6">
          <DialogHeader className="pr-6 text-left">
            <DialogTitle className="text-base sm:text-lg">Edit Product</DialogTitle>
            <DialogDescription className="text-xs sm:text-sm">Update product details</DialogDescription>
          </DialogHeader>
          <Form {...editForm}>
            <form onSubmit={editForm.handleSubmit(onEditSubmit)} className="space-y-4">
              <FormField
                control={editForm.control}
                name="productName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Product Name</FormLabel>
                    <FormControl>
                      <Input placeholder="Enter product name" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={editForm.control}
                name="quantity"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Quantity</FormLabel>
                    <FormControl>
                      <Input 
                        type="number" 
                        placeholder="Enter quantity" 
                        {...field}
                        onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div>
                <Label htmlFor="admin-edit-expiry">Expiry date (optional)</Label>
                <Input
                  id="admin-edit-expiry"
                  type="date"
                  value={editExpiryDate}
                  onChange={(event) => setEditExpiryDate(event.target.value)}
                  className="mt-1"
                />
              </div>
              <ProductUnitMeasurementsFields
                compact
                idPrefix="admin-edit-m"
                value={editUnitMeasurements}
                onChange={setEditUnitMeasurements}
              />
              <div className="flex gap-2">
                <Button type="submit" className="flex-1">Update Product</Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setEditingProduct(null);
                    setEditUnitMeasurements({ ...EMPTY_UNIT_MEASUREMENTS });
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Correct Restock History Dialog */}
      <Dialog
        open={!!correctingRestock}
        onOpenChange={(open) => {
          if (!open) {
            setCorrectingRestock(null);
            correctRestockForm.reset({ quantity: 1, restockDate: new Date(), remarks: "", expiryDate: "" });
          }
        }}
      >
        <DialogContent className="w-[calc(100%-1rem)] max-h-[min(90dvh,90vh)] overflow-y-auto overscroll-contain p-4 sm:max-w-lg sm:p-6">
          <DialogHeader className="pr-6 text-left">
            <DialogTitle className="text-base sm:text-lg">Correct Restock</DialogTitle>
            <DialogDescription className="text-xs sm:text-sm">
              Fix qty, restock/receiving date, or expiry on this history row. Inventory adjusts by the
              difference — no new history entry.
            </DialogDescription>
          </DialogHeader>
          <Form {...correctRestockForm}>
            <form onSubmit={correctRestockForm.handleSubmit(onCorrectRestockSubmit)} className="space-y-4">
              <div className="bg-muted/50 p-3 rounded-lg space-y-1 text-sm">
                <p>
                  <strong>Product:</strong> {correctingRestock?.productName}
                </p>
                <p>
                  <strong>Was:</strong> +{correctingRestock?.restockedQuantity}
                  {expiryBatchIso(correctingRestock?.expiryDate)
                    ? ` · expiry ${expiryBatchIso(correctingRestock?.expiryDate)}`
                    : ""}
                </p>
                <p className="text-xs text-muted-foreground">
                  Previous on-hand before this restock: {correctingRestock?.previousQuantity}
                </p>
              </div>
              <FormField
                control={correctRestockForm.control}
                name="quantity"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Correct restocked quantity</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min={1}
                        placeholder="e.g. 30"
                        {...field}
                        onChange={(e) => field.onChange(parseInt(e.target.value, 10) || 0)}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={correctRestockForm.control}
                name="restockDate"
                render={({ field }) => (
                  <FormItem className="flex flex-col">
                    <FormLabel>Correct restock / receiving date</FormLabel>
                    <DatePicker date={field.value} setDate={field.onChange} />
                    <p className="text-xs text-muted-foreground">
                      Updates this history date and the product&apos;s receiving date.
                    </p>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={correctRestockForm.control}
                name="expiryDate"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Correct expiry date (optional)</FormLabel>
                    <FormControl>
                      <Input type="date" {...field} value={field.value || ""} />
                    </FormControl>
                    <p className="text-xs text-muted-foreground">
                      Clear the date to remove this restock&apos;s expiry lot from FEFO.
                    </p>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={correctRestockForm.control}
                name="remarks"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Remarks (optional)</FormLabel>
                    <FormControl>
                      <Textarea
                        rows={3}
                        placeholder="e.g. Corrected qty/date/expiry — wrong entry on first restock"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={isCorrectingRestock}
                  onClick={() => {
                    setCorrectingRestock(null);
                    correctRestockForm.reset({ quantity: 1, restockDate: new Date(), remarks: "", expiryDate: "" });
                  }}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={isCorrectingRestock}>
                  {isCorrectingRestock ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Saving…
                    </>
                  ) : (
                    "Save correction"
                  )}
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Restock Product Dialog */}
      <Dialog
        open={!!restockingProduct}
        onOpenChange={(open) => {
          if (!open) {
            setRestockingProduct(null);
            setRestockSelectedImages([]);
            setRestockImagePreviews([]);
            restockForm.reset({ quantity: 1, restockDate: new Date(), remarks: "", expiryDate: "" });
          }
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Restock Product</DialogTitle>
            <DialogDescription>Add inventory to "{restockingProduct?.productName}"</DialogDescription>
          </DialogHeader>
          <Form {...restockForm}>
            <form onSubmit={restockForm.handleSubmit(onRestockSubmit)} className="space-y-4">
              <div className="bg-muted/50 p-3 rounded-lg">
                <p className="text-sm">
                  <strong>Current Quantity:</strong> {restockingProduct?.quantity}
                </p>
                <p className="text-sm">
                  <strong>Product:</strong> {restockingProduct?.productName}
                </p>
              </div>
              <FormField
                control={restockForm.control}
                name="quantity"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Quantity to Add</FormLabel>
                    <FormControl>
                      <Input 
                        type="number" 
                        placeholder="Enter quantity to add" 
                        {...field}
                        onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={restockForm.control}
                name="restockDate"
                render={({ field }) => (
                  <FormItem className="flex flex-col">
                    <FormLabel>Restock Date</FormLabel>
                    <DatePicker date={field.value} setDate={field.onChange} />
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={restockForm.control}
                name="expiryDate"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Expiry date (optional)</FormLabel>
                    <FormControl>
                      <Input type="date" {...field} value={field.value || ""} />
                    </FormControl>
                    <p className="text-xs text-muted-foreground">
                      Set when this lot has an expiry so FEFO can track separate dates on the same SKU.
                    </p>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={restockForm.control}
                name="remarks"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Remarks (optional)</FormLabel>
                    <FormControl>
                      <Textarea
                        rows={3}
                        placeholder="Notes visible to the client (condition, carton count, dock observations, etc.)"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              {/* Pictures */}
              <div className="space-y-2">
                <Label>Pictures (optional)</Label>
                <p className="text-xs text-muted-foreground">
                  Upload up to 10 photos of the received stock. Both you and the client will see these in the Restock Summary.
                </p>
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="restock-image-input"
                    className="inline-flex items-center gap-2 px-3 py-2 rounded-md border bg-background hover:bg-accent cursor-pointer text-sm"
                  >
                    <Upload className="h-4 w-4" />
                    {restockImagePreviews.length === 0 ? "Add Pictures" : "Add More"}
                  </label>
                  <input
                    id="restock-image-input"
                    type="file"
                    accept="image/*"
                    multiple
                    className="hidden"
                    onChange={handleRestockImageSelect}
                  />
                  <span className="text-xs text-muted-foreground">
                    {restockImagePreviews.length}/10 selected
                  </span>
                </div>
                {restockImagePreviews.length > 0 && (
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2 mt-2">
                    {restockImagePreviews.map((p, i) => (
                      <div key={i} className="relative group border rounded-md overflow-hidden">
                        <img
                          src={p.preview}
                          alt={`restock-${i}`}
                          className="h-20 w-full object-cover"
                        />
                        <button
                          type="button"
                          onClick={() => handleRestockImageRemove(i)}
                          className="absolute top-1 right-1 bg-black/60 hover:bg-black/80 text-white rounded-full p-1"
                          aria-label="Remove picture"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex gap-2">
                <Button type="submit" className="flex-1" disabled={isUploadingRestockImages}>
                  {isUploadingRestockImages ? (
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Uploading...
                    </span>
                  ) : (
                    "Restock Product"
                  )}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setRestockingProduct(null);
                    setRestockSelectedImages([]);
                    setRestockImagePreviews([]);
                    restockForm.reset({ quantity: 1, restockDate: new Date(), remarks: "", expiryDate: "" });
                  }}
                  disabled={isUploadingRestockImages}
                >
                  Cancel
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Restock Pictures Viewer */}
      <Dialog open={isRestockViewerOpen} onOpenChange={setIsRestockViewerOpen}>
        <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Restock Pictures</DialogTitle>
            <DialogDescription>{restockViewerTitle}</DialogDescription>
          </DialogHeader>
          {restockViewerUrls.length === 0 ? (
            <p className="text-sm text-muted-foreground">No pictures attached.</p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {restockViewerUrls.map((url, i) => (
                <a
                  key={i}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block border rounded-md overflow-hidden hover:opacity-90"
                  title="Open full size"
                >
                  <img src={url} alt={`restock-pic-${i + 1}`} className="h-40 w-full object-cover" />
                </a>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Recycle Product Dialog */}
      <Dialog open={!!recyclingProduct} onOpenChange={() => setRecyclingProduct(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Dispose Product</DialogTitle>
            <DialogDescription>Move inventory to disposed inventory for "{recyclingProduct?.productName}"</DialogDescription>
          </DialogHeader>
          <Form {...recycleForm}>
            <form onSubmit={recycleForm.handleSubmit(onRecycleSubmit)} className="space-y-4">
              <div className="bg-muted/50 p-3 rounded-lg">
                <p className="text-sm">
                  <strong>Current Quantity:</strong> {recyclingProduct?.quantity}
                </p>
                <p className="text-sm">
                  <strong>Product:</strong> {recyclingProduct?.productName}
                </p>
              </div>
              <FormField
                control={recycleForm.control}
                name="quantity"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Quantity to Recycle</FormLabel>
                    <FormControl>
                      <Input 
                        type="number" 
                        placeholder="Enter quantity to recycle" 
                        min="1"
                        max={recyclingProduct?.quantity || 1}
                        value={field.value || 1}
                        onChange={(e) => field.onChange(parseInt(e.target.value) || 1)}
                        onBlur={field.onBlur}
                        name={field.name}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormMessage />
                    <p className="text-xs text-muted-foreground">
                      Maximum: {recyclingProduct?.quantity} units
                    </p>
                  </FormItem>
                )}
              />
              <FormField
                control={recycleForm.control}
                name="remarks"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Reason for Recycling</FormLabel>
                    <FormControl>
                      <Input 
                        placeholder="Enter reason for recycling (optional)" 
                        value={field.value || ""}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        name={field.name}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormMessage />
                    <p className="text-xs text-muted-foreground">
                      Optional: Explain why this item is being recycled
                    </p>
                  </FormItem>
                )}
              />
              <div className="flex gap-2">
                <Button 
                  type="submit" 
                  className="flex-1 bg-orange-600 hover:bg-orange-700 text-white font-medium"
                  disabled={false}
                  onClick={() => console.log("Done button clicked!")}
                >
                  Done
                </Button>
                <Button 
                  type="button" 
                  variant="outline" 
                  onClick={() => setRecyclingProduct(null)}
                  className="px-6"
                >
                  Cancel
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Delete Product Dialog */}
      <Dialog open={!!deletingProduct} onOpenChange={() => setDeletingProduct(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Product</DialogTitle>
            <DialogDescription>Permanently delete "{deletingProduct?.productName}" from inventory</DialogDescription>
          </DialogHeader>
          <Form {...deleteForm}>
            <form onSubmit={deleteForm.handleSubmit(onDeleteSubmit)} className="space-y-4">
              <div className="bg-red-50 border border-red-200 p-3 rounded-lg">
                <p className="text-sm text-red-800">
                  <strong>Warning:</strong> This action will permanently delete the product from inventory.
                </p>
                <div className="mt-2 text-sm">
                  <p><strong>Product:</strong> {deletingProduct?.productName}</p>
                  <p><strong>Quantity:</strong> {deletingProduct?.quantity} units</p>
                  <p><strong>Status:</strong> {deletingProduct?.status}</p>
                </div>
              </div>
              <FormField
                control={deleteForm.control}
                name="reason"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Reason for Deletion *</FormLabel>
                    <FormControl>
                      <Input 
                        placeholder="Enter reason for deleting this product" 
                        value={field.value || ""}
                        onChange={field.onChange}
                        onBlur={field.onBlur}
                        name={field.name}
                        ref={field.ref}
                      />
                    </FormControl>
                    <FormMessage />
                    <p className="text-xs text-muted-foreground">
                      Required: Explain why this product is being deleted
                    </p>
                  </FormItem>
                )}
              />
              <div className="flex gap-2">
                <Button 
                  type="submit" 
                  className="flex-1 bg-red-600 hover:bg-red-700 text-white font-medium"
                >
                  Delete Product
                </Button>
                <Button 
                  type="button" 
                  variant="outline" 
                  onClick={() => setDeletingProduct(null)}
                  className="px-6"
                >
                  Cancel
                </Button>
              </div>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      {/* Edit Product with Log Dialog */}
      <Dialog open={!!editingProductWithLog} onOpenChange={() => setEditingProductWithLog(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit Product with Log</DialogTitle>
            <DialogDescription>Update product details and provide reason for changes</DialogDescription>
          </DialogHeader>
          <div className="space-y-6">
            {/* Product Info Display */}
            <div className="bg-blue-50 border border-blue-200 p-3 rounded-lg">
              <p className="text-sm text-blue-800">
                <strong>Editing:</strong> {editingProductWithLog?.productName}
              </p>
              <div className="mt-2 text-sm">
                <p><strong>Current Quantity:</strong> {editingProductWithLog?.quantity} units</p>
                <p><strong>Current Status:</strong> {editingProductWithLog?.status}</p>
                <p><strong>Date Added:</strong> {formatDate(editingProductWithLog?.dateAdded)}</p>
              </div>
            </div>

            {/* Edit Form */}
            <Form {...editForm}>
              <form onSubmit={editForm.handleSubmit((editValues) => {
                // Handle edit form submission
                editLogForm.handleSubmit(onEditWithLogSubmit)();
              })} className="space-y-4">
                <div className="grid gap-4 md:grid-cols-2">
                  <FormField
                    control={editForm.control}
                    name="productName"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Product Name</FormLabel>
                        <FormControl>
                          <Input placeholder="Enter product name" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={editForm.control}
                    name="quantity"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Quantity</FormLabel>
                        <FormControl>
                          <Input 
                            type="number" 
                            placeholder="Enter quantity" 
                            {...field}
                            onChange={(e) => field.onChange(parseInt(e.target.value) || 0)}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <div>
                  <Label htmlFor="admin-edit-log-expiry">Expiry date (optional)</Label>
                  <Input
                    id="admin-edit-log-expiry"
                    type="date"
                    value={editExpiryDate}
                    onChange={(event) => setEditExpiryDate(event.target.value)}
                    className="mt-1"
                  />
                  {editingProductWithLog?.source === "shopify" ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      This expiry is stored in PrepCorex and preserved during normal Shopify sync.
                    </p>
                  ) : null}
                </div>

                <ProductUnitMeasurementsFields
                  compact
                  idPrefix="admin-edit-log-m"
                  value={editUnitMeasurements}
                  onChange={setEditUnitMeasurements}
                />

                {/* Reason for Edit */}
                <FormField
                  control={editLogForm.control}
                  name="reason"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Reason for Edit *</FormLabel>
                      <FormControl>
                        <Input 
                          placeholder="Enter reason for editing this product" 
                          value={field.value || ""}
                          onChange={field.onChange}
                          onBlur={field.onBlur}
                          name={field.name}
                          ref={field.ref}
                        />
                      </FormControl>
                      <FormMessage />
                      <p className="text-xs text-muted-foreground">
                        Required: Explain why this product is being edited
                      </p>
                    </FormItem>
                  )}
                />

                <div className="flex gap-2">
                  <Button 
                    type="submit" 
                    className="flex-1 bg-blue-600 hover:bg-blue-700 text-white font-medium"
                  >
                    Update Product
                  </Button>
                  <Button 
                    type="button" 
                    variant="outline" 
                    onClick={() => setEditingProductWithLog(null)}
                    className="px-6"
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </Form>
          </div>
        </DialogContent>
      </Dialog>

      {/* Remarks Dialog */}
      <Dialog open={isRemarksDialogOpen} onOpenChange={setIsRemarksDialogOpen}>
        <DialogContent className="max-w-sm sm:max-w-md md:max-w-lg lg:max-w-xl xl:max-w-2xl max-h-[80vh] overflow-hidden">
          <DialogHeader>
            <DialogTitle>Full Remarks</DialogTitle>
            <DialogDescription>Complete remarks for this shipment</DialogDescription>
          </DialogHeader>
          <div className="mt-4 overflow-y-auto max-h-[60vh]">
            <div className="bg-gray-50 p-4 rounded-lg">
              <p className="text-sm whitespace-pre-wrap break-words overflow-wrap-anywhere">
                {selectedRemarks || "No remarks available"}
              </p>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
    </TooltipProvider>
  );
}

