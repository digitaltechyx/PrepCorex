"use client";

import { useEffect, useState, useMemo } from "react";
import type { ShipmentRequest, UserProfile, InventoryItem, InventoryTransfer, UserPricing, UserBoxForwardingPricing, UserPalletForwardingPricing, UserAdditionalServicesPricing, WarehouseDoc } from "@/types";
import { formatShipmentPreferenceLabel } from "@/types";
import { useCollection } from "@/hooks/use-collection";
import { useOrgScopedLocations, useOrgScopedWarehouses } from "@/hooks/use-org-scoped-warehouses";
import { useAuth } from "@/hooks/use-auth";
import { useUserPricingCollections } from "@/hooks/use-user-pricing-collections";
import { calculatePrepUnitPrice } from "@/lib/pricing-utils";
import {
  compareQueueSortKeys,
  isShipmentRequestActionable,
  queueSortKey,
} from "@/lib/user-request-queue-sort";
import {
  catalogFromPricingDoc,
  unitPriceForServiceKey,
  isLegacyAdditionalServiceKey,
} from "@/lib/additional-services-catalog";
import {
  adminInvoiceServicesTotal,
  collapseExtraServicesByLabel,
  normalizeAdminInvoiceServiceLines,
  outboundAdditionalServicesToAdminInvoiceLines,
} from "@/lib/shipment-utils";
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
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { db } from "@/lib/firebase";
import { doc, updateDoc, collection, Timestamp, runTransaction, addDoc, getDoc, getDocs } from "firebase/firestore";
import { getCommittedOutboundUnits, restoreClientInventoryForOutboundRequest, backfillClientInventoryReserveForOpenOutbounds, isOpenOutboundEligibleForReserveBackfill } from "@/lib/client-inventory-outbound-sync";
import { isIntegrationInventorySource } from "@/lib/integration-inventory-sources";
import {
  findInventoryItemForPrepLine,
  isPrepOutboundProductId,
  resolvePrepOutboundShipmentsForConfirm,
  shipmentRequestIsPrepOutbound,
} from "@/lib/prep-outbound";
import {
  fulfillHeldOutboundLines,
  outboundActiveFulfillmentLines,
  outboundHasHeldLines,
  outboundHeldLineIndexes,
  outboundHoldIndexesForFulfillmentStart,
  outboundLineIsHeld,
  outboundLineIsOpenRemaining,
  outboundShipmentsFromData,
  outboundWaveIsIdle,
} from "@/lib/outbound-partial-fulfill";
import {
  addOutboundLineAtWarehouse,
  editOutboundLineAtWarehouse,
} from "@/lib/warehouse-outbound-ops";
import { format } from "date-fns";
import { BookmarkPlus, Check, X, Eye, Loader2, FileText, Pencil, Plus, Trash2 } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { DatePicker } from "@/components/ui/date-picker";
import { BoxSuggestionCard } from "@/components/inventory/box-suggestion-card";
import { readProductUnitMeasurements } from "@/lib/box-suggestion";
import { formatWarehouseDisplayName, isDefaultNj2Warehouse } from "@/lib/warehouse-display";
import { AdminWarehouseActionsPanel } from "@/components/admin/admin-warehouse-actions-panel";
import { lotRowsFromShipment } from "@/lib/warehouse-outbound-lines";
import {
  CreateOutboundInvoiceDialog,
  loadShippedForRequest,
} from "@/components/admin/create-outbound-invoice-dialog";
import {
  addInvoiceCatalogLine,
  catalogLineLabel,
  listInvoiceCatalogLines,
  shipmentRequestNeedsCrmDraftServices,
  shipmentRequestNeedsOutboundInvoice,
} from "@/lib/invoice-line-catalog";
import { allowsPrepcorexCreateInvoice } from "@/lib/outbound-billing";
import type { ShippedItem } from "@/types";

type LocationDoc = { id: string; name?: string; active?: boolean };

function formatDate(date: ShipmentRequest["date"] | ShipmentRequest["requestedAt"]) {
  if (typeof date === 'string') {
    return format(new Date(date), "PPP");
  }
  if (date && typeof date === 'object' && 'seconds' in date) {
    return format(new Date(date.seconds * 1000), "PPP");
  }
  return "N/A";
}

type PerShipmentAdditionalQty = {
  bubbleWrapFeet: number;
  stickerRemovalItems: number;
  warningLabels: number;
  extra: Record<string, number>;
};

function emptyPerShipmentQty(): PerShipmentAdditionalQty {
  return { bubbleWrapFeet: 0, stickerRemovalItems: 0, warningLabels: 0, extra: {} };
}

function positiveServiceQty(value: unknown): number {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Keys the client selected on a line (array + any qty-map entries). */
function serviceKeysFromShipmentLine(shipment: any): string[] {
  const keys = new Set<string>();
  const selected = Array.isArray(shipment?.selectedAdditionalServices)
    ? shipment.selectedAdditionalServices
    : [];
  selected.forEach((k: unknown) => {
    const key = String(k || "").trim();
    if (key) keys.add(key);
  });
  const qtyMap =
    shipment?.additionalServiceQuantities &&
    typeof shipment.additionalServiceQuantities === "object"
      ? (shipment.additionalServiceQuantities as Record<string, unknown>)
      : {};
  Object.entries(qtyMap).forEach(([key, qty]) => {
    if (String(key || "").trim() && positiveServiceQty(qty) > 0) keys.add(key);
  });
  return Array.from(keys);
}

/** Explicit whole-request selection only (does not read priced aggregate — avoids double-count with lines). */
function serviceKeysFromRequestLevelSelection(request: any): string[] {
  const keys = new Set<string>();
  const selected = Array.isArray(request?.requestSelectedAdditionalServices)
    ? request.requestSelectedAdditionalServices
    : Array.isArray(request?.selectedAdditionalServices)
      ? request.selectedAdditionalServices
      : [];
  selected.forEach((k: unknown) => {
    const key = String(k || "").trim();
    if (key) keys.add(key);
  });
  if (positiveServiceQty(request?.bubbleWrapFeet) > 0) keys.add("bubbleWrap");
  if (positiveServiceQty(request?.stickerRemovalItems) > 0) keys.add("stickerRemoval");
  if (positiveServiceQty(request?.warningLabels) > 0) keys.add("warningLabels");
  const qtyMap =
    (request?.requestAdditionalServiceQuantities &&
    typeof request.requestAdditionalServiceQuantities === "object"
      ? (request.requestAdditionalServiceQuantities as Record<string, unknown>)
      : null) ||
    (request?.additionalServiceQuantities &&
    typeof request.additionalServiceQuantities === "object"
      ? (request.additionalServiceQuantities as Record<string, unknown>)
      : {});
  Object.entries(qtyMap).forEach(([key, qty]) => {
    if (String(key || "").trim() && positiveServiceQty(qty) > 0) keys.add(key);
  });
  return Array.from(keys);
}

function serviceKeysFromRequestLevel(request: any): string[] {
  const keys = new Set<string>(serviceKeysFromRequestLevelSelection(request));
  const stored = request?.adminAdditionalServices || request?.additionalServices;
  if (stored && typeof stored === "object") {
    if (positiveServiceQty(stored.bubbleWrapFeet) > 0) keys.add("bubbleWrap");
    if (positiveServiceQty(stored.stickerRemovalItems) > 0) keys.add("stickerRemoval");
    if (positiveServiceQty(stored.warningLabels) > 0) keys.add("warningLabels");
    const extras = stored.extraServiceQuantities;
    if (extras && typeof extras === "object") {
      Object.entries(extras as Record<string, unknown>).forEach(([key, qty]) => {
        if (String(key || "").trim() && positiveServiceQty(qty) > 0) keys.add(key);
      });
    }
  }
  return Array.from(keys);
}

function initExtraQtyForKeys(keys: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  keys.filter((k) => !isLegacyAdditionalServiceKey(k)).forEach((k) => {
    out[k] = 0;
  });
  return out;
}

function subtotalAdditionalForLine(
  q: PerShipmentAdditionalQty,
  priceFor: (key: string) => number
): number {
  let sum =
    (q.bubbleWrapFeet || 0) * priceFor("bubbleWrap") +
    (q.stickerRemovalItems || 0) * priceFor("stickerRemoval") +
    (q.warningLabels || 0) * priceFor("warningLabels");
  Object.entries(q.extra || {}).forEach(([key, qty]) => {
    sum += (Number(qty) || 0) * priceFor(key);
  });
  return sum;
}

export function ShipmentRequestsManagement({ 
  selectedUser,
  inventory: inventoryProp,
  initialRequestId,
  standaloneMode = false,
  onStandaloneClose,
  onStandaloneResolved,
}: { 
  selectedUser: UserProfile | null;
  inventory?: InventoryItem[];
  initialRequestId?: string;
  standaloneMode?: boolean;
  onStandaloneClose?: () => void;
  onStandaloneResolved?: () => void;
}) {
  const { toast } = useToast();
  const { user: authUser, userProfile: adminProfile } = useAuth();
  const [selectedRequest, setSelectedRequest] = useState<ShipmentRequest | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [selectedRemarks, setSelectedRemarks] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [isBackfillingReserve, setIsBackfillingReserve] = useState(false);
  const [invoiceRequest, setInvoiceRequest] = useState<ShipmentRequest | null>(null);
  const [invoiceShipments, setInvoiceShipments] = useState<ShippedItem[]>([]);
  const [invoiceLoading, setInvoiceLoading] = useState(false);

  // Normalize user ID (handle both id and uid fields) - ensure it's a valid string
  const userId = selectedUser?.uid || selectedUser?.id;
  const isValidUserId = userId && typeof userId === 'string' && userId.trim() !== '';
  
  const { data: requests, loading } = useCollection<ShipmentRequest>(
    isValidUserId ? `users/${userId}/shipmentRequests` : ""
  );
  const { data: loadedInventory } = useCollection<InventoryItem>(
    isValidUserId ? `users/${userId}/inventory` : ""
  );
  const inventory = inventoryProp ?? loadedInventory;
  const { data: locationDocs = [] } = useOrgScopedLocations<LocationDoc>();
  const { data: inventoryTransfers = [] } = useCollection<InventoryTransfer>(
    isValidUserId ? `users/${userId}/inventoryTransfers` : ""
  );
  const warehouseNameById = useMemo(() => {
    const map: Record<string, string> = {};
    locationDocs.forEach((loc) => {
      map[loc.id] = formatWarehouseDisplayName(loc.name || loc.id);
    });
    inventoryTransfers.forEach((row) => {
      const fromId = String(row.fromLocationId || "").trim();
      const toId = String(row.toLocationId || "").trim();
      const fromName = String(row.fromLocationName || "").trim();
      const toName = String(row.toLocationName || "").trim();
      if (fromId && fromName && !map[fromId]) {
        map[fromId] = formatWarehouseDisplayName(fromName);
      }
      if (toId && toName && !map[toId]) {
        map[toId] = formatWarehouseDisplayName(toName);
      }
    });
    return map;
  }, [locationDocs, inventoryTransfers]);

  // Auto-open a request when coming from Notifications
  const [didAutoOpen, setDidAutoOpen] = useState(false);

  const openCreateInvoice = async (request: ShipmentRequest): Promise<boolean> => {
    if (!userId) return false;
    setInvoiceLoading(true);
    try {
      const shippedRows = await loadShippedForRequest(userId, request.id);
      if (shippedRows.length > 0) {
        // Ensure shipped rows still expose client/admin services (incl. extras) for invoice seed.
        const {
          applyCatalogPricesToAdditionalServices,
          mergeOutboundAdditionalServicesPayloads,
          resolveOutboundAdditionalServicesPayload,
        } = await import("@/lib/shipment-utils");
        const { catalogFromPricingDoc, unitPriceForServiceKey } = await import(
          "@/lib/additional-services-catalog"
        );
        const catalog = catalogFromPricingDoc(
          (effectiveAdditionalServicesPricing?.[0] as any) || null
        );
        const requestServices = resolveOutboundAdditionalServicesPayload(request);
        setInvoiceShipments(
          shippedRows.map((row) => {
            // Merge shipped + request so client extras on the request are never dropped.
            const resolved = mergeOutboundAdditionalServicesPayloads([
              resolveOutboundAdditionalServicesPayload(row),
              requestServices,
            ]);
            const priced = applyCatalogPricesToAdditionalServices(resolved, (key) =>
              unitPriceForServiceKey(key, catalog)
            );
            return priced
              ? {
                  ...row,
                  additionalServices: priced as any,
                  adminInvoiceServices:
                    (row as { adminInvoiceServices?: unknown }).adminInvoiceServices ||
                    (request as { adminInvoiceServices?: unknown }).adminInvoiceServices,
                }
              : {
                  ...row,
                  adminInvoiceServices:
                    (row as { adminInvoiceServices?: unknown }).adminInvoiceServices ||
                    (request as { adminInvoiceServices?: unknown }).adminInvoiceServices,
                };
          })
        );
      } else {
        // Pre-dispatch: build lines from the request, including client/admin additional services.
        const {
          applyCatalogPricesToAdditionalServices,
          resolveOutboundAdditionalServicesPayload,
          shippedItemFromShipmentRequest,
        } = await import("@/lib/shipment-utils");
        const { catalogFromPricingDoc, unitPriceForServiceKey } = await import(
          "@/lib/additional-services-catalog"
        );
        const fromRequest = shippedItemFromShipmentRequest(request);
        const catalog = catalogFromPricingDoc(
          (effectiveAdditionalServicesPricing?.[0] as any) || null
        );
        const pricedServices = applyCatalogPricesToAdditionalServices(
          resolveOutboundAdditionalServicesPayload(request) ||
            (fromRequest.additionalServices as any),
          (key) => unitPriceForServiceKey(key, catalog)
        );
        setInvoiceShipments([
          {
            ...fromRequest,
            ...(pricedServices ? { additionalServices: pricedServices as any } : {}),
            adminInvoiceServices: (request as { adminInvoiceServices?: unknown })
              .adminInvoiceServices,
            id: `request-${request.id}`,
            shipmentRequestId: request.id,
          } as typeof shippedRows[number],
        ]);
      }
      setInvoiceRequest(request);
      return true;
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Could not load shipment for invoice",
        description: err instanceof Error ? err.message : "Try again",
      });
      return false;
    } finally {
      setInvoiceLoading(false);
    }
  };
  useEffect(() => {
    if (didAutoOpen) return;
    if (!initialRequestId) return;
    if (!requests || requests.length === 0) return;
    const match = requests.find((r: any) => r.id === initialRequestId);
    if (match) {
      setSelectedRequest(match);
      setDidAutoOpen(true);
    }
  }, [didAutoOpen, initialRequestId, requests]);

  // Keep dialog in sync after pick/pack/dispatch updates Firestore.
  useEffect(() => {
    if (!selectedRequest?.id || !requests?.length) return;
    const fresh = requests.find((r) => r.id === selectedRequest.id);
    if (!fresh) return;
    const syncFields: (keyof ShipmentRequest)[] = [
      "status",
      "warehousePickStatus",
      "warehousePackStatus",
      "warehouseDispatchStatus",
      "warehouseAdminInventoryOnlyFulfillment",
      "warehouseCourierTracking",
      "fbaPackPhase",
      "fbaLabelWorkflow",
      "invoiceStatus",
      "invoiceId",
      "invoiceNumber",
    ];
    if (syncFields.some((key) => fresh[key] !== selectedRequest[key])) {
      setSelectedRequest(fresh);
    }
  }, [requests, selectedRequest]);

  const pricingUser = useMemo(
    () =>
      isValidUserId && selectedUser
        ? {
            uid: userId as string,
            pricingProfileId: selectedUser.pricingProfileId,
          }
        : null,
    [isValidUserId, userId, selectedUser?.pricingProfileId]
  );
  const {
    pricingRules: effectivePricingRules,
    additionalServicesPricing: effectiveAdditionalServicesPricing,
    boxForwardingPricing: effectiveBoxForwardingPricing,
    palletForwardingPricing: effectivePalletForwardingPricing,
  } = useUserPricingCollections(pricingUser);
  
  const filteredRequests = useMemo(() => {
    let filtered =
      statusFilter === "all"
        ? requests
        : statusFilter === "pending"
          ? requests.filter(
              (req) =>
                req.status === "pending" || req.status === "awaiting_label_upload"
            )
          : requests.filter((req) => req.status === statusFilter);
    
    // Actionable (pending / awaiting label) on top; confirmed/rejected fall back to date.
    filtered = [...filtered].sort((a, b) => {
      const key = (req: ShipmentRequest) =>
        queueSortKey({
          actionable: isShipmentRequestActionable(req),
          actionDate: (req as { approvedAt?: unknown }).approvedAt ?? req.confirmedAt,
          requestDate: req.requestedAt ?? req.date,
        });
      return compareQueueSortKeys(key(a), key(b));
    });
    
    return filtered;
  }, [requests, statusFilter]);

  const pendingCount = requests.filter(
    (req) => req.status === "pending" || req.status === "awaiting_label_upload"
  ).length;
  const confirmedCount = requests.filter(req => req.status === "confirmed").length;
  const rejectedCount = requests.filter(req => req.status === "rejected").length;
  const cancelledCount = requests.filter(req => req.status === "cancelled").length;

  // Helper function to remove undefined values from objects (Firestore doesn't allow undefined)
  const removeUndefined = (obj: any): any => {
    if (obj === null || obj === undefined) {
      return null;
    }
    // Preserve Firestore Timestamp objects
    if (obj && typeof obj === 'object' && ('seconds' in obj || 'toDate' in obj || obj.constructor?.name === 'Timestamp')) {
      return obj;
    }
    // Preserve Date objects
    if (obj instanceof Date) {
      return obj;
    }
    if (Array.isArray(obj)) {
      return obj.map(removeUndefined).filter(item => item !== undefined);
    }
    if (typeof obj === 'object') {
      const cleaned: any = {};
      for (const key in obj) {
        if (obj[key] !== undefined) {
          cleaned[key] = removeUndefined(obj[key]);
        }
      }
      return cleaned;
    }
    return obj;
  };

  const handleConfirm = async (
    request: ShipmentRequest,
    adminRemarks?: string,
    shippingDate?: Date,
    additionalServices?: {
      bubbleWrapFeet?: number;
      stickerRemovalItems?: number;
      warningLabels?: number;
      pricePerFoot?: number;
      pricePerItem?: number;
      pricePerLabel?: number;
      totalAdditionalCost?: number;
      customProductPricing?: Record<number, { unitPrice: number; packOf: number; packOfPrice: number }>;
      extraServiceQuantities?: Record<string, number>;
      extraServiceUnitPrices?: Record<string, number>;
      extraServiceNames?: Record<string, string>;
      crossdockHoldFulfillment?: boolean;
    }
  ) => {
    if (!selectedUser || !adminProfile) return;
    const targetUserId = selectedUser?.uid || (selectedUser as any)?.id;
    if (!targetUserId || typeof targetUserId !== "string" || targetUserId.trim() === "") return;

    setIsProcessing(true);
    try {
      const bubbleWrapFeet = additionalServices?.bubbleWrapFeet || 0;
      const stickerRemovalItems = additionalServices?.stickerRemovalItems || 0;
      const warningLabels = additionalServices?.warningLabels || 0;
      const pricePerFoot = additionalServices?.pricePerFoot || 0;
      const pricePerItem = additionalServices?.pricePerItem || 0;
      const pricePerLabel = additionalServices?.pricePerLabel || 0;
      const additionalServicesTotal = additionalServices?.totalAdditionalCost || 0;
      const extraServiceQuantities = additionalServices?.extraServiceQuantities;
      const extraServiceUnitPrices = additionalServices?.extraServiceUnitPrices;
      const extraServiceNames = additionalServices?.extraServiceNames;
      const crossdockHoldFulfillment = additionalServices?.crossdockHoldFulfillment === true;
      const servicesPayload = {
        bubbleWrapFeet,
        stickerRemovalItems,
        warningLabels,
        pricePerFoot,
        pricePerItem,
        pricePerLabel,
        total: additionalServicesTotal,
        ...(extraServiceQuantities && Object.keys(extraServiceQuantities).length > 0
          ? { extraServiceQuantities }
          : {}),
        ...(extraServiceUnitPrices && Object.keys(extraServiceUnitPrices).length > 0
          ? { extraServiceUnitPrices }
          : {}),
        ...(extraServiceNames && Object.keys(extraServiceNames).length > 0
          ? { extraServiceNames }
          : {}),
      };
      const adminInvoiceServices =
        outboundAdditionalServicesToAdminInvoiceLines(servicesPayload);

      const alreadyReservedAtCreate = Boolean(
        (request as ShipmentRequest & { clientInventoryDeductedAt?: unknown }).clientInventoryDeductedAt
      );

      const committedByProduct = new Map<string, number>();
      const requestData = request as unknown as Record<string, unknown>;
      const resolvedShipments = await resolvePrepOutboundShipmentsForConfirm({
        clientUserId: targetUserId,
        requestData: {
          ...requestData,
          shipments: request.shipments as unknown as Array<Record<string, unknown>>,
        },
      });
      if (!crossdockHoldFulfillment && !alreadyReservedAtCreate) {
      for (const shipment of resolvedShipments) {
        const productId = String(shipment.productId ?? "").trim();
        if (!productId || committedByProduct.has(productId)) continue;
        committedByProduct.set(
          productId,
          await getCommittedOutboundUnits(targetUserId, productId, request.id)
        );
      }
      }

      const confirmedAt = Timestamp.now();
      await runTransaction(db, async (transaction) => {
        const requestRef = doc(db, `users/${targetUserId}/shipmentRequests`, request.id);

        // Validate stock when not already reserved at create.
        const isCustomProduct =
          String(request.productType || "").toLowerCase() === "custom" &&
          String(request.shipmentType || "").toLowerCase() === "product";

        if (!crossdockHoldFulfillment && !alreadyReservedAtCreate) {
        await Promise.all(
          resolvedShipments.map(async (shipment, index) => {
            const productId = String(shipment.productId ?? "").trim();
            const inventoryDocRef = doc(db, `users/${targetUserId}/inventory`, productId);
            const inventoryDoc = await transaction.get(inventoryDocRef);

            if (!inventoryDoc.exists()) {
              throw new Error(`Product ${productId} not found in inventory.`);
            }

            const currentInventory = inventoryDoc.data() as Omit<InventoryItem, "id">;
            const effectivePackOf =
              isCustomProduct && additionalServices?.customProductPricing?.[index]?.packOf
                ? additionalServices.customProductPricing[index].packOf
                : Number(shipment.packOf) || 1;
            const totalUnitsShipped = Number(shipment.quantity) * effectivePackOf;
            const selectedSourceLocationId = String((shipment as any).sourceLocationId || "").trim();
            const committed = committedByProduct.get(productId) ?? 0;
            const sellableQty = Math.max(0, currentInventory.quantity - committed);

            if (sellableQty < totalUnitsShipped) {
              throw new Error(
                `Not enough stock for ${currentInventory.productName}. Available: ${sellableQty}, Requested: ${totalUnitsShipped}.`
              );
            }

            const incoming = (currentInventory as any).locationQuantities;
            const locationQuantities: Record<string, number> = {};
            if (incoming && typeof incoming === "object") {
              for (const [key, value] of Object.entries(incoming as Record<string, unknown>)) {
                const id = String(key || "").trim();
                const qtyValue = Number(value);
                if (!id || !Number.isFinite(qtyValue) || qtyValue <= 0) continue;
                locationQuantities[id] = qtyValue;
              }
            }
            const fallbackLocationId = String((currentInventory as any).locationId || "").trim();
            if (Object.keys(locationQuantities).length === 0 && fallbackLocationId) {
              locationQuantities[fallbackLocationId] = Number(currentInventory.quantity) || 0;
            }
            const locationIds = Object.keys(locationQuantities);
            const requiresSourceSelection = locationIds.length > 1;
            const effectiveSourceLocationId =
              selectedSourceLocationId || locationIds[0] || fallbackLocationId;

            if (requiresSourceSelection && !selectedSourceLocationId) {
              throw new Error(`Please select ship-from location for ${currentInventory.productName}.`);
            }
            const hasTrackedLocations = locationIds.length > 0;
            const sourceAvailable = hasTrackedLocations
              ? Number(locationQuantities[effectiveSourceLocationId] || 0)
              : Number(currentInventory.quantity || 0);
            if (hasTrackedLocations && sourceAvailable < totalUnitsShipped) {
              throw new Error(
                `Not enough stock in selected location for ${currentInventory.productName}. Available: ${sourceAvailable}, Requested: ${totalUnitsShipped}.`
              );
            }

            return {
              shipment,
              effectivePackOf,
              inventoryDocRef,
              currentInventory,
              totalUnitsShipped,
              selectedSourceLocationId: effectiveSourceLocationId,
              locationQuantities,
              hasTrackedLocations,
            };
          })
        );
        }

        // Approve for warehouse — client inventory already reserved at create when timing is "create".
        const existingTiming = (request as ShipmentRequest).clientInventoryDeductionTiming;
        const alreadyReserved = Boolean(
          (request as ShipmentRequest & { clientInventoryDeductedAt?: unknown }).clientInventoryDeductedAt
        );
        transaction.update(requestRef, {
          status: "confirmed",
          confirmedBy: adminProfile.uid,
          confirmedAt,
          warehousePickStatus: "ready",
          warehousePackStatus: "pending",
          shipments: resolvedShipments,
          outboundPartialOpen: resolvedShipments.some((s) => Boolean((s as { warehouseLineHeld?: unknown }).warehouseLineHeld)),
          outboundFulfillmentWave: 1,
          // Persist admin-selected ship date so dispatch / stock history use it (not the client's original request date).
          ...(shippingDate && !Number.isNaN(shippingDate.getTime())
            ? { date: Timestamp.fromDate(shippingDate) }
            : {}),
          ...(crossdockHoldFulfillment
            ? { crossdockFulfillment: true }
            : alreadyReserved || existingTiming === "create"
              ? { clientInventoryDeductionTiming: "create" }
              : { clientInventoryDeductionTiming: "dispatch" }),
          adminRemarks: adminRemarks || "",
          ...(typeof (request as any).customDimensions === "string"
            ? { customDimensions: (request as any).customDimensions.trim() }
            : {}),
          ...(isCustomProduct && additionalServices?.customProductPricing
            ? { adminCustomProductPricing: additionalServices.customProductPricing }
            : {}),
          // Keep Confirm in sync with Save additional services (priced blob + invoice lines).
          adminAdditionalServices: servicesPayload,
          additionalServices: servicesPayload,
          adminInvoiceServices,
          ...(Array.isArray((request as any).selectedAdditionalServices)
            ? { selectedAdditionalServices: (request as any).selectedAdditionalServices }
            : {}),
          ...(Array.isArray((request as any).requestSelectedAdditionalServices)
            ? {
                requestSelectedAdditionalServices: (request as any)
                  .requestSelectedAdditionalServices,
              }
            : {}),
          ...((request as any).requestAdditionalServiceQuantities &&
          typeof (request as any).requestAdditionalServiceQuantities === "object"
            ? {
                requestAdditionalServiceQuantities: (request as any)
                  .requestAdditionalServiceQuantities,
                additionalServiceQuantities: (request as any)
                  .requestAdditionalServiceQuantities,
              }
            : {}),
          bubbleWrapFeet: Number(bubbleWrapFeet) || 0,
          stickerRemovalItems: Number(stickerRemovalItems) || 0,
          warningLabels: Number(warningLabels) || 0,
        });

      });

      await addDoc(collection(db, `users/${targetUserId}/notifications`), {
        type: "shipment_request",
        title: "Outbound shipment request approved",
        message: "Your outbound shipment request was approved and sent to the warehouse for fulfillment.",
        isRead: false,
        targetUrl: "/dashboard/create-shipment-with-labels",
        relatedRequestId: request.id,
        createdAt: Timestamp.now(),
        createdBy: adminProfile.uid,
      });

      toast({
        title: "Success",
        description: resolvedShipments.some((s) => Boolean((s as { warehouseLineHeld?: unknown }).warehouseLineHeld))
          ? "Confirmed — ship the current products now. Held products stay on this request for later."
          : alreadyReservedAtCreate
            ? "Confirmed — complete pick & pack below or ship from inventory, then scan tracking to dispatch."
            : "Confirmed — complete fulfillment below, then scan tracking to dispatch.",
      });
      setSelectedRequest({
        ...request,
        status: "confirmed",
        confirmedBy: adminProfile.uid,
        confirmedAt: confirmedAt as ShipmentRequest["confirmedAt"],
        warehousePickStatus: "ready",
        warehousePackStatus: "pending",
        shipments: resolvedShipments as ShipmentRequest["shipments"],
        adminAdditionalServices: servicesPayload,
        additionalServices: servicesPayload,
        adminInvoiceServices,
        ...(shippingDate && !Number.isNaN(shippingDate.getTime())
          ? { date: Timestamp.fromDate(shippingDate) as ShipmentRequest["date"] }
          : {}),
      } as ShipmentRequest);
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to confirm shipment request.",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const closeSelectedRequest = () => {
    setSelectedRequest(null);
    if (standaloneMode) {
      onStandaloneResolved?.();
      onStandaloneClose?.();
    }
  };

  const handleReject = async (request: ShipmentRequest, reason: string) => {
    if (!selectedUser || !adminProfile) return;
    const targetUserId = selectedUser?.uid || (selectedUser as any)?.id;
    if (!targetUserId || typeof targetUserId !== "string" || targetUserId.trim() === "") return;

    setIsProcessing(true);
    try {
      await runTransaction(db, async (transaction) => {
        const requestRef = doc(db, `users/${targetUserId}/shipmentRequests`, request.id);
        transaction.update(requestRef, {
          status: "rejected",
          rejectedBy: adminProfile.uid,
          rejectedAt: Timestamp.now(),
          rejectionReason: reason,
        });
      });

      const restoreHints = await restoreClientInventoryForOutboundRequest({
        clientUserId: targetUserId,
        shipmentRequestId: request.id,
        reason,
      });

      if (restoreHints.length > 0 && authUser) {
              const token = await authUser.getIdToken();
        for (const hint of restoreHints) {
          try {
            if (hint.source === "shopify" && hint.shop && hint.shopifyVariantId) {
              const res = await fetch("/api/shopify/sync-inventory", {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                  userId: targetUserId,
                  shop: hint.shop,
                  shopifyVariantId: hint.shopifyVariantId,
                  shopifyInventoryItemId: hint.shopifyInventoryItemId,
                  newQuantity: hint.newQuantity,
                }),
              });
              if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                toast({
                  variant: "destructive",
                  title: "Quantities restored in PrepCorex; Shopify did not update",
                  description: typeof data.error === "string" ? data.error : "Re-connect the store.",
                });
              }
            } else if (
              hint.source === "woocommerce" &&
              hint.woocommerceConnectionId &&
              hint.woocommerceProductId
            ) {
              const res = await fetch("/api/integrations/woocommerce/sync-inventory", {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                  userId: targetUserId,
                  connectionId: hint.woocommerceConnectionId,
                  productId: hint.woocommerceProductId,
                  variationId: hint.woocommerceVariationId,
                  newQuantity: hint.newQuantity,
                }),
              });
              if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                toast({
                  variant: "destructive",
                  title: "Quantities restored in PrepCorex; WooCommerce did not update",
                  description:
                    typeof data.error === "string" ? data.error : "Re-connect the store.",
                });
              }
            } else if (
              hint.source === "tiktok" &&
              hint.tiktokProductId &&
              hint.tiktokSkuId &&
              (hint.tiktokConnectionId || hint.tiktokShopId)
            ) {
              const res = await fetch("/api/tiktok/sync-inventory", {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                  userId: targetUserId,
                  connectionId: hint.tiktokConnectionId,
                  tiktokShopId: hint.tiktokShopId,
                  productId: hint.tiktokProductId,
                  skuId: hint.tiktokSkuId,
                  newQuantity: hint.newQuantity,
                }),
              });
              if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                toast({
                  variant: "destructive",
                  title: "Quantities restored in PrepCorex; TikTok Shop did not update",
                  description:
                    [data.error, data.detail].filter(Boolean).join(" — ") ||
                    "Re-connect TikTok in Integrations.",
                });
              }
            } else if (
              hint.source === "etsy" &&
              hint.etsyListingId &&
              (hint.etsyConnectionId || hint.etsyShopId)
            ) {
              const res = await fetch("/api/etsy/sync-inventory", {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                  userId: targetUserId,
                  connectionId: hint.etsyConnectionId,
                  etsyShopId: hint.etsyShopId,
                  listingId: hint.etsyListingId,
                  newQuantity: hint.newQuantity,
                }),
              });
              if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                toast({
                  variant: "destructive",
                  title: "Quantities restored in PrepCorex; Etsy did not update",
                  description:
                    typeof data.error === "string"
                      ? data.error
                      : "Re-connect Etsy in Integrations.",
                });
              }
            } else if (
              hint.source === "ebay" &&
              hint.ebayConnectionId &&
              (hint.ebayOfferId || hint.ebayListingId)
            ) {
              const res = await fetch("/api/integrations/ebay/sync-inventory", {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                body: JSON.stringify({
                  userId: targetUserId,
                  connectionId: hint.ebayConnectionId,
                  offerId: hint.ebayOfferId,
                  listingId: hint.ebayListingId,
                  newQuantity: hint.newQuantity,
                }),
              });
              if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                toast({
                  variant: "destructive",
                  title: "Quantities restored in PrepCorex; eBay did not update",
                  description:
                    typeof data.error === "string"
                      ? data.error
                      : "Reconnect eBay with write scopes in Integrations.",
                });
              }
              }
            } catch (e) {
              toast({
                variant: "destructive",
              title: "Channel inventory sync failed after restore",
                description: e instanceof Error ? e.message : "Re-connect the store in Integrations.",
              });
          }
        }
      }

      await addDoc(collection(db, `users/${targetUserId}/notifications`), {
        type: "shipment_request",
        title: "Outbound shipment request rejected",
        message: `Your outbound shipment request was rejected. Reason: ${reason}`,
        isRead: false,
        targetUrl: "/dashboard/create-shipment-with-labels",
        relatedRequestId: request.id,
        createdAt: Timestamp.now(),
        createdBy: adminProfile.uid,
      });

      toast({
        title: "Success",
        description: "Shipment request rejected and quantities restored if needed.",
      });
      closeSelectedRequest();
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to reject shipment request.",
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleApproveForLabelUpload = async (
    request: ShipmentRequest,
    adminRemarks: string
  ) => {
    if (!selectedUser || !adminProfile) return;
    const targetUserId = selectedUser?.uid || (selectedUser as any)?.id;
    if (!targetUserId || typeof targetUserId !== "string" || targetUserId.trim() === "") return;
    if (!adminRemarks.trim()) {
      toast({
        variant: "destructive",
        title: "Admin remarks required",
        description: "Please add admin remarks before approving custom request for label upload.",
      });
      return;
    }

    setIsProcessing(true);
    try {
      const approvePayload: any = {
        status: "awaiting_label_upload",
        approvedForLabelBy: adminProfile.uid,
        approvedForLabelAt: Timestamp.now(),
        adminRemarks: adminRemarks.trim(),
      };
      if (typeof (request as any).customDimensions === "string") {
        approvePayload.customDimensions = (request as any).customDimensions.trim();
      }
      await updateDoc(doc(db, `users/${targetUserId}/shipmentRequests`, request.id), approvePayload);

      await addDoc(collection(db, `users/${targetUserId}/notifications`), {
        type: "shipment_request",
        title: "Label upload needed",
        message:
          "Your custom shipment was reviewed. Please upload your shipping label so admin can complete this request.",
        isRead: false,
        targetUrl: "/dashboard/create-shipment-with-labels",
        relatedRequestId: request.id,
        createdAt: Timestamp.now(),
        createdBy: adminProfile.uid,
      });

      toast({
        title: "Approved for label upload",
        description: "Custom request moved to waiting-label stage.",
      });
      setSelectedRequest(null);
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error?.message || "Failed to approve request for label upload.",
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
          <p className="text-muted-foreground text-center">Select a user to manage their outbound requests.</p>
        </CardContent>
      </Card>
    );
  }

  const refreshSelectedRequest = async () => {
    if (!selectedRequest?.id || !userId) return;
    try {
      const snap = await getDoc(doc(db, `users/${userId}/shipmentRequests`, selectedRequest.id));
      if (snap.exists()) {
        setSelectedRequest({ id: snap.id, ...snap.data() } as ShipmentRequest);
      }
    } catch {
      /* keep current selection */
    }
  };

  const reviewDialog =
    selectedRequest && userId ? (
      <ReviewShipmentDialog
        request={selectedRequest}
        clientUserId={userId}
        inventory={inventory}
        warehouseNameById={warehouseNameById}
        onConfirm={handleConfirm}
        onReject={handleReject}
        onApproveForLabelUpload={handleApproveForLabelUpload}
        onClose={closeSelectedRequest}
        onRequestCorrected={() => void refreshSelectedRequest()}
        onCreateInvoice={(req) => {
          // Keep fulfillment open for CRM-draft clients so Add services → CRM stays visible
          // after dispatch; PrepCorex Create Invoice can close the sheet once the dialog opens.
          void (async () => {
            const opened = await openCreateInvoice(req);
            if (opened && allowsPrepcorexCreateInvoice(selectedUser)) {
              setSelectedRequest(null);
            }
          })();
        }}
        invoiceOpening={invoiceLoading}
        allowPrepcorexCreateInvoice={allowsPrepcorexCreateInvoice(selectedUser)}
        onFulfillmentComplete={
          standaloneMode
            ? () => {
                onStandaloneResolved?.();
              }
            : undefined
        }
        isProcessing={isProcessing}
        additionalServicesPricing={effectiveAdditionalServicesPricing || []}
        pricingRules={effectivePricingRules || []}
        boxForwardingPricing={effectiveBoxForwardingPricing}
        palletForwardingPricing={effectivePalletForwardingPricing}
      />
    ) : null;

  const clearInvoiceDialog = () => {
    setInvoiceRequest(null);
    setInvoiceShipments([]);
    // Standalone host stays mounted while invoicing; close it once the invoice UI is done.
    if (standaloneMode) {
      onStandaloneClose?.();
    }
  };

  // Render after reviewDialog so the portal stacks above the fulfillment dialog.
  const invoiceDialog =
    selectedUser && invoiceRequest ? (
      <CreateOutboundInvoiceDialog
        open={Boolean(invoiceRequest)}
        onOpenChange={(open) => {
          if (!open) clearInvoiceDialog();
        }}
        clientUser={selectedUser}
        shipments={invoiceShipments}
        shipmentRequestId={invoiceRequest.id}
        mode={
          allowsPrepcorexCreateInvoice(selectedUser) ? "prepcorex" : "crm_draft"
        }
        onCreated={clearInvoiceDialog}
      />
    ) : null;

  if (standaloneMode) {
    if (loading) {
      return (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      );
    }
    if (didAutoOpen && !selectedRequest && !invoiceRequest) {
      return (
        <div className="py-8 text-center text-sm text-muted-foreground">
          Request not found or no longer available.
        </div>
      );
    }
    return (
      <>
        {reviewDialog}
        {invoiceDialog}
      </>
    );
  }

  return (
    <div className="min-w-0 space-y-3 sm:space-y-4">
      {/* Stats */}
      <div className="grid grid-cols-3 gap-2 sm:gap-4">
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
            <CardTitle className="text-[11px] font-medium sm:text-sm">Confirmed</CardTitle>
          </CardHeader>
          <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0">
            <div className="text-xl font-bold text-green-600 sm:text-2xl">{confirmedCount}</div>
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

      {/* Filter */}
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-4">
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="h-9 w-full sm:w-[180px]">
            <SelectValue placeholder="Filter by status" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Status</SelectItem>
            <SelectItem value="pending">Pending</SelectItem>
            <SelectItem value="confirmed">Confirmed</SelectItem>
            <SelectItem value="rejected">Rejected</SelectItem>
            <SelectItem value="cancelled">Cancelled</SelectItem>
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="outline"
          className="h-9 w-full whitespace-normal text-left sm:w-auto sm:whitespace-nowrap"
          disabled={!isValidUserId || isBackfillingReserve || isProcessing}
          onClick={() => {
            void (async () => {
              if (!isValidUserId || !userId) return;
              const openCount = (requests || []).filter((req) =>
                isOpenOutboundEligibleForReserveBackfill(req as unknown as Record<string, unknown>)
              ).length;
              if (
                !window.confirm(
                  `Reserve sellable stock for this client's open outbound requests only (pending / awaiting label / confirmed, not dispatched)?\n\nOpen requests found: ${openCount}\nAlready-reserved requests are skipped.`
                )
              ) {
                return;
              }
              setIsBackfillingReserve(true);
              try {
                const result = await backfillClientInventoryReserveForOpenOutbounds({
                  clientUserId: userId,
                });
                toast({
                  title: "Open outbound reserve backfill finished",
                  description: `Reserved: ${result.reserved}. Skipped: ${result.skipped}. Failed: ${result.failed}.`,
                  variant: result.failed > 0 ? "destructive" : "default",
                });
                if (result.failed > 0) {
                  const firstFail = result.results.find((r) => r.outcome === "failed");
                  if (firstFail?.error) {
                    toast({
                      title: "Example failure",
                      description: `${firstFail.requestId}: ${firstFail.error}`,
                      variant: "destructive",
                    });
                  }
                }
              } catch (e) {
                toast({
                  title: "Backfill failed",
                  description: e instanceof Error ? e.message : "Unknown error",
                  variant: "destructive",
                });
              } finally {
                setIsBackfillingReserve(false);
              }
            })();
          }}
        >
          {isBackfillingReserve ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Reserving open…
            </>
          ) : (
            "Reserve stock on open requests"
          )}
        </Button>
      </div>

      {/* Requests Table */}
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="px-3 py-3 sm:px-6 sm:py-4">
          <CardTitle className="text-base sm:text-lg">Outbound Requests</CardTitle>
          <CardDescription className="text-xs sm:text-sm">
            Review and confirm outbound requests from {selectedUser.name}
          </CardDescription>
        </CardHeader>
        <CardContent className="min-w-0 px-3 sm:px-6">
          {loading ? (
            <div className="space-y-3">
              <Skeleton className="h-16 w-full sm:h-12" />
              <Skeleton className="h-16 w-full sm:h-12" />
              <Skeleton className="h-16 w-full sm:h-12" />
            </div>
          ) : filteredRequests.length === 0 ? (
            <p className="py-8 text-center text-muted-foreground">No outbound requests found.</p>
          ) : (
            <>
              <div className="space-y-2 md:hidden">
                {filteredRequests.map((request) => (
                  <div
                    key={request.id}
                    className="min-w-0 space-y-2 rounded-lg border p-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs text-muted-foreground">
                          Requested {formatDate(request.requestedAt)}
                        </p>
                        <p className="mt-0.5 break-words text-sm font-medium">
                          {request.remarks || "—"}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <Badge
                          variant={
                            request.status === "confirmed"
                              ? "default"
                              : request.status === "rejected"
                                ? "destructive"
                                : "secondary"
                          }
                          className="capitalize"
                        >
                          {request.status}
                        </Badge>
                        {shipmentRequestIsPrepOutbound(
                          request as unknown as Record<string, unknown>
                        ) ? (
                          <Badge
                            variant="outline"
                            className="border-amber-400 text-[10px] text-amber-800"
                          >
                            Pre outbound
                          </Badge>
                        ) : null}
                      </div>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {request.shipments.length} product(s) · Ship{" "}
                      {formatDate(request.date)}
                    </p>
                    {request.remarks ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 px-2 text-xs"
                        onClick={() => setSelectedRemarks(request.remarks || null)}
                      >
                        <Eye className="mr-1 h-3.5 w-3.5" />
                        View remarks
                      </Button>
                    ) : null}
                    <div className="flex flex-col gap-1.5">
                      {request.status === "pending" ||
                      request.status === "awaiting_label_upload" ? (
                        <Button
                          variant="default"
                          size="sm"
                          className="h-9 w-full"
                          onClick={() => setSelectedRequest(request)}
                        >
                          <Eye className="mr-1 h-4 w-4" />
                          Review
                        </Button>
                      ) : request.status === "confirmed" ? (
                        <Button
                          variant="default"
                          size="sm"
                          className="h-9 w-full"
                          onClick={() => setSelectedRequest(request)}
                        >
                          <Eye className="mr-1 h-4 w-4" />
                          Continue fulfillment
                        </Button>
                      ) : (
                        <p className="break-words text-xs text-muted-foreground">
                          {request.status === "cancelled"
                            ? `Cancelled ${
                                (request as any).cancelledAt
                                  ? formatDate((request as any).cancelledAt)
                                  : ""
                              }${
                                (request as any).cancellationReason
                                  ? ` — ${(request as any).cancellationReason}`
                                  : ""
                              }`
                            : `Rejected ${
                                request.rejectedAt ? formatDate(request.rejectedAt) : ""
                              }`}
                        </p>
                      )}
                      {(request.status === "pending" ||
                        request.status === "awaiting_label_upload" ||
                        request.status === "awaiting_label" ||
                        (request.status === "confirmed" &&
                          String((request as ShipmentRequest).warehouseDispatchStatus ?? "")
                            .trim()
                            .toLowerCase() !== "dispatched")) && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-9 w-full"
                          title="Correct qty, pack size, or remove a line"
                          onClick={() => setSelectedRequest(request)}
                        >
                          <Pencil className="mr-1 h-3.5 w-3.5" />
                          Correct
                        </Button>
                      )}
                      {shipmentRequestNeedsOutboundInvoice(request, {
                        allowPrepcorexCreateInvoice: allowsPrepcorexCreateInvoice(selectedUser),
                      }) ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-9 w-full"
                          disabled={invoiceLoading}
                          onClick={() => void openCreateInvoice(request)}
                        >
                          <FileText className="mr-1 h-3.5 w-3.5" />
                          Create Invoice
                        </Button>
                      ) : null}
                      {shipmentRequestNeedsCrmDraftServices(request, {
                        allowPrepcorexCreateInvoice: allowsPrepcorexCreateInvoice(selectedUser),
                      }) ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          className="h-9 w-full"
                          disabled={invoiceLoading}
                          onClick={() => void openCreateInvoice(request)}
                        >
                          <FileText className="mr-1 h-3.5 w-3.5" />
                          {String(request.invoiceStatus || "")
                            .trim()
                            .toLowerCase() === "crm_draft" || request.crmExternalInvoiceId
                            ? "Update CRM draft"
                            : "Add services → CRM"}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Requested Date</TableHead>
                      <TableHead>Ship Date</TableHead>
                      <TableHead>Remarks</TableHead>
                      <TableHead>Items</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredRequests.map((request) => (
                      <TableRow key={request.id}>
                        <TableCell>{formatDate(request.requestedAt)}</TableCell>
                        <TableCell>{formatDate(request.date)}</TableCell>
                        <TableCell className="font-medium">
                          <div className="flex items-center gap-2">
                            <span className="max-w-[200px] truncate">
                              {request.remarks || "—"}
                            </span>
                            {request.remarks && (
                              <Button
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6 shrink-0"
                                onClick={() => setSelectedRemarks(request.remarks || null)}
                              >
                                <Eye className="h-4 w-4" />
                              </Button>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>{request.shipments.length} product(s)</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1">
                            <Badge
                              variant={
                                request.status === "confirmed"
                                  ? "default"
                                  : request.status === "rejected"
                                    ? "destructive"
                                    : request.status === "cancelled"
                                      ? "secondary"
                                      : "secondary"
                              }
                            >
                              {request.status}
                            </Badge>
                            {shipmentRequestIsPrepOutbound(
                              request as unknown as Record<string, unknown>
                            ) ? (
                              <Badge
                                variant="outline"
                                className="border-amber-400 text-amber-800"
                              >
                                Pre outbound
                              </Badge>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1">
                            {request.status === "pending" ||
                            request.status === "awaiting_label_upload" ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setSelectedRequest(request)}
                              >
                                <Eye className="mr-1 h-4 w-4" />
                                Review
                              </Button>
                            ) : request.status === "confirmed" ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => setSelectedRequest(request)}
                              >
                                <Eye className="mr-1 h-4 w-4" />
                                Continue fulfillment
                              </Button>
                            ) : (
                              <span className="text-sm text-muted-foreground">
                                {request.status === "cancelled"
                                  ? `Cancelled ${
                                      (request as any).cancelledAt
                                        ? formatDate((request as any).cancelledAt)
                                        : ""
                                    }${
                                      (request as any).cancellationReason
                                        ? ` — ${(request as any).cancellationReason}`
                                        : ""
                                    }`
                                  : `Rejected ${
                                      request.rejectedAt ? formatDate(request.rejectedAt) : ""
                                    }`}
                              </span>
                            )}
                            {(request.status === "pending" ||
                              request.status === "awaiting_label_upload" ||
                              request.status === "awaiting_label" ||
                              (request.status === "confirmed" &&
                                String(
                                  (request as ShipmentRequest).warehouseDispatchStatus ?? ""
                                )
                                  .trim()
                                  .toLowerCase() !== "dispatched")) && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-8"
                                title="Correct qty, pack size, or remove a line"
                                onClick={() => setSelectedRequest(request)}
                              >
                                <Pencil className="mr-1 h-3.5 w-3.5" />
                                Correct
                              </Button>
                            )}
                            {shipmentRequestNeedsOutboundInvoice(request, {
                              allowPrepcorexCreateInvoice:
                                allowsPrepcorexCreateInvoice(selectedUser),
                            }) ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                className="h-8"
                                disabled={invoiceLoading}
                                onClick={() => void openCreateInvoice(request)}
                              >
                                <FileText className="mr-1 h-3.5 w-3.5" />
                                Create Invoice
                              </Button>
                            ) : null}
                            {shipmentRequestNeedsCrmDraftServices(request, {
                              allowPrepcorexCreateInvoice:
                                allowsPrepcorexCreateInvoice(selectedUser),
                            }) ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                className="h-8"
                                disabled={invoiceLoading}
                                onClick={() => void openCreateInvoice(request)}
                              >
                                <FileText className="mr-1 h-3.5 w-3.5" />
                                {String(request.invoiceStatus || "")
                                  .trim()
                                  .toLowerCase() === "crm_draft" ||
                                request.crmExternalInvoiceId
                                  ? "Update CRM draft"
                                  : "Add services → CRM"}
                              </Button>
                            ) : null}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {reviewDialog}
      {invoiceDialog}

      {/* Remarks Dialog */}
      <Dialog open={selectedRemarks !== null} onOpenChange={(open) => !open && setSelectedRemarks(null)}>
        <DialogContent className="max-w-md max-h-[80vh] overflow-hidden flex flex-col">
          <DialogHeader>
            <DialogTitle>Remarks</DialogTitle>
            <DialogDescription>
              Additional remarks or notes for this shipment
            </DialogDescription>
          </DialogHeader>
          <div className="py-4 overflow-y-auto flex-1 min-h-0">
            <p className="text-sm font-medium break-words break-all overflow-wrap-anywhere whitespace-pre-wrap">{selectedRemarks}</p>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ReviewShipmentDialog({
  request,
  clientUserId,
  inventory,
  warehouseNameById,
  onConfirm,
  onReject,
  onApproveForLabelUpload,
  onClose,
  onFulfillmentComplete,
  onRequestCorrected,
  onCreateInvoice,
  invoiceOpening = false,
  allowPrepcorexCreateInvoice = true,
  isProcessing,
  additionalServicesPricing,
  pricingRules,
  boxForwardingPricing,
  palletForwardingPricing,
}: {
  request: ShipmentRequest;
  clientUserId: string;
  inventory: InventoryItem[];
  warehouseNameById: Record<string, string>;
  onFulfillmentComplete?: () => void;
  /** After admin corrects lines (qty / remove) — refresh request snapshot. */
  onRequestCorrected?: () => void;
  /** Open Create Invoice after dispatch (or later from the list). */
  onCreateInvoice?: (request: ShipmentRequest) => void;
  /** True while shipment lines are loading for the invoice dialog. */
  invoiceOpening?: boolean;
  /** When false, post-dispatch offers Add services → CRM draft instead. */
  allowPrepcorexCreateInvoice?: boolean;
  onConfirm: (
    request: ShipmentRequest,
    adminRemarks?: string,
    shippingDate?: Date,
    additionalServices?: {
      bubbleWrapFeet?: number;
      stickerRemovalItems?: number;
      warningLabels?: number;
      pricePerFoot?: number;
      pricePerItem?: number;
      pricePerLabel?: number;
      totalAdditionalCost?: number;
      customProductPricing?: Record<number, { unitPrice: number; packOf: number; packOfPrice: number }>;
      extraServiceQuantities?: Record<string, number>;
      extraServiceUnitPrices?: Record<string, number>;
      crossdockHoldFulfillment?: boolean;
    }
  ) => void;
  onReject: (request: ShipmentRequest, reason: string) => void;
  onApproveForLabelUpload: (request: ShipmentRequest, adminRemarks: string) => void;
  onClose: () => void;
  isProcessing: boolean;
  additionalServicesPricing: UserAdditionalServicesPricing[] | null;
  pricingRules: UserPricing[] | null;
  boxForwardingPricing?: UserBoxForwardingPricing[] | null;
  palletForwardingPricing?: UserPalletForwardingPricing[] | null;
}) {
  const { toast } = useToast();
  const { user } = useAuth();
  const { data: warehouses } = useOrgScopedWarehouses<WarehouseDoc>();
  const correctWarehouseId = useMemo(() => {
    const fromRequest = String((request as ShipmentRequest & { warehouseId?: string }).warehouseId ?? "").trim();
    if (fromRequest) return fromRequest;
    const active = warehouses.filter((w) => w.active !== false);
    const nj2 = active.find(
      (w) => isDefaultNj2Warehouse(w.name) || isDefaultNj2Warehouse(w.code)
    );
    return nj2?.id || active[0]?.id || "";
  }, [request, warehouses]);
  const [adminRemarks, setAdminRemarks] = useState("");
  const [crossdockHoldFulfillment, setCrossdockHoldFulfillment] = useState(false);
  const [adminCustomDimensions, setAdminCustomDimensions] = useState(
    String((request as any).customDimensions || "")
  );
  const [rejectionReason, setRejectionReason] = useState("");
  const [action, setAction] = useState<"confirm" | "reject" | "approve_for_label" | null>(null);
  const [shippingDate, setShippingDate] = useState<Date | undefined>(() => {
    // Initialize with request date if available
    if (request.date) {
      if (typeof request.date === 'string') {
        return new Date(request.date);
      } else if (request.date && typeof request.date === 'object' && 'seconds' in request.date) {
        return new Date(request.date.seconds * 1000);
      }
    }
    return new Date(); // Default to today
  });
  
  // Per-line services can coexist with whole-request services (both counted).
  const hasPerShipmentServices = request.shipments.some(
    (shipment: any) => serviceKeysFromShipmentLine(shipment).length > 0
  );

  const explicitRequestLevelServices = serviceKeysFromRequestLevelSelection(request);
  // When lines already carry services, do not seed whole-request keys from the priced aggregate
  // (that aggregate includes line totals and would double-count).
  const requestLevelServices = hasPerShipmentServices
    ? explicitRequestLevelServices
    : serviceKeysFromRequestLevel(request);
  const storedServicesSeed =
    ((request as any).adminAdditionalServices as Record<string, unknown> | undefined) ||
    ((request as any).additionalServices as Record<string, unknown> | undefined) ||
    {};
  const hasOldFormat = !hasPerShipmentServices && requestLevelServices.length > 0;

  // Initialize per-shipment admin quantities (seed from client-entered qty when present)
  const [perShipmentQuantities, setPerShipmentQuantities] = useState<Record<number, PerShipmentAdditionalQty>>(() => {
    const initial: Record<number, PerShipmentAdditionalQty> = {};
    request.shipments.forEach((shipment: any, index: number) => {
      const keys = serviceKeysFromShipmentLine(shipment);
      if (keys.length > 0) {
        const qtyMap =
          shipment.additionalServiceQuantities &&
          typeof shipment.additionalServiceQuantities === "object"
            ? (shipment.additionalServiceQuantities as Record<string, number>)
            : {};
        const qtyFor = (key: string) => {
          const raw = Number(qtyMap[key]);
          // Client selected without qty still shows as 1 so admin sees it clearly.
          if (Number.isFinite(raw) && raw > 0) return Math.floor(raw);
          return keys.includes(key) ? 1 : 0;
        };
        const extra = initExtraQtyForKeys(keys);
        Object.keys(extra).forEach((k) => {
          extra[k] = qtyFor(k);
        });
        initial[index] = {
          bubbleWrapFeet: keys.includes("bubbleWrap") ? qtyFor("bubbleWrap") : 0,
          stickerRemovalItems: keys.includes("stickerRemoval") ? qtyFor("stickerRemoval") : 0,
          warningLabels: keys.includes("warningLabels") ? qtyFor("warningLabels") : 0,
          extra,
        };
      } else {
        initial[index] = { ...emptyPerShipmentQty() };
      }
    });
    return initial;
  });

  /** Mutable per-line service keys so admin can add/remove beyond client selection. */
  const [activeServiceKeysByIndex, setActiveServiceKeysByIndex] = useState<Record<number, string[]>>(
    () => {
      const initial: Record<number, string[]> = {};
      request.shipments.forEach((shipment: any, index: number) => {
        initial[index] = serviceKeysFromShipmentLine(shipment);
      });
      return initial;
    }
  );
  const [addServiceKeyByIndex, setAddServiceKeyByIndex] = useState<Record<number, string>>({});
  const [servicesSaving, setServicesSaving] = useState(false);

  // Whole-request quantities (coexist with per-line)
  const [adminBubbleWrapFeet, setAdminBubbleWrapFeet] = useState(() => {
    if (hasPerShipmentServices) {
      return positiveServiceQty((request as any).bubbleWrapFeet) || 0;
    }
    return (
      positiveServiceQty(storedServicesSeed.bubbleWrapFeet) ||
      positiveServiceQty((request as any).bubbleWrapFeet) ||
      0
    );
  });
  const [adminStickerRemovalItems, setAdminStickerRemovalItems] = useState(() => {
    if (hasPerShipmentServices) {
      return positiveServiceQty((request as any).stickerRemovalItems) || 0;
    }
    return (
      positiveServiceQty(storedServicesSeed.stickerRemovalItems) ||
      positiveServiceQty((request as any).stickerRemovalItems) ||
      0
    );
  });
  const [adminWarningLabels, setAdminWarningLabels] = useState(() => {
    if (hasPerShipmentServices) {
      return positiveServiceQty((request as any).warningLabels) || 0;
    }
    return (
      positiveServiceQty(storedServicesSeed.warningLabels) ||
      positiveServiceQty((request as any).warningLabels) ||
      0
    );
  });
  const [adminExtraServiceQty, setAdminExtraServiceQty] = useState<Record<string, number>>(() => {
    const init: Record<string, number> = {};
    const requestQtyMap =
      ((request as any).requestAdditionalServiceQuantities &&
      typeof (request as any).requestAdditionalServiceQuantities === "object"
        ? ((request as any).requestAdditionalServiceQuantities as Record<string, number>)
        : null) ||
      ((request as any).additionalServiceQuantities &&
      typeof (request as any).additionalServiceQuantities === "object"
        ? ((request as any).additionalServiceQuantities as Record<string, number>)
        : {});
    requestLevelServices.forEach((k) => {
      if (isLegacyAdditionalServiceKey(k)) return;
      const raw = Number(requestQtyMap[k]);
      init[k] = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 1;
    });
    if (!hasPerShipmentServices) {
      const storedExtras =
        storedServicesSeed.extraServiceQuantities &&
        typeof storedServicesSeed.extraServiceQuantities === "object"
          ? (storedServicesSeed.extraServiceQuantities as Record<string, number>)
          : {};
      Object.entries(storedExtras).forEach(([k, qty]) => {
        if (!isLegacyAdditionalServiceKey(k)) init[k] = positiveServiceQty(qty) || init[k] || 0;
      });
    }
    // Seed billed CRM/save lines so fulfillment total matches shipment details.
    normalizeAdminInvoiceServiceLines((request as any).adminInvoiceServices).forEach(
      (line, index) => {
        const key = `inv_${index}_${line.description}`.slice(0, 120);
        init[key] = line.quantity;
      }
    );
    return init;
  });
  /** Whole-request active keys (in addition to any per-line services). */
  const [requestActiveServiceKeys, setRequestActiveServiceKeys] = useState<string[]>(() => {
    const keys = new Set(requestLevelServices);
    normalizeAdminInvoiceServiceLines((request as any).adminInvoiceServices).forEach(
      (line, index) => {
        keys.add(`inv_${index}_${line.description}`.slice(0, 120));
      }
    );
    return Array.from(keys);
  });
  const [requestAddServiceKey, setRequestAddServiceKey] = useState("");
  const [customServiceNames, setCustomServiceNames] = useState<Record<string, string>>({});
  const [myCatalog, setMyCatalog] = useState<
    Array<{ id: string; label: string; description: string; quantity: number; unitPrice: number }>
  >([]);
  const [myCatalogDialogOpen, setMyCatalogDialogOpen] = useState(false);
  const [myCatalogSaving, setMyCatalogSaving] = useState(false);
  const [newCatalogName, setNewCatalogName] = useState("");
  const [newCatalogQty, setNewCatalogQty] = useState("1");
  const [newCatalogPrice, setNewCatalogPrice] = useState("0");
  /** After creating a catalog entry, apply it to this scope. */
  const [catalogApplyTarget, setCatalogApplyTarget] = useState<
    { scope: "line"; index: number } | { scope: "request" } | null
  >(null);
  /** Admin-overridable unit prices keyed by service key (seed catalog / prior confirm). */
  const [adminServiceUnitPrices, setAdminServiceUnitPrices] = useState<Record<string, number>>(
    () => {
      const init: Record<string, number> = {};
      const seedPrice = (key: string, raw: unknown) => {
        const n = Number(raw);
        if (Number.isFinite(n) && n >= 0) init[key] = n;
      };
      seedPrice("bubbleWrap", storedServicesSeed.pricePerFoot);
      seedPrice("stickerRemoval", storedServicesSeed.pricePerItem);
      seedPrice("warningLabels", storedServicesSeed.pricePerLabel);
      const extras =
        storedServicesSeed.extraServiceUnitPrices &&
        typeof storedServicesSeed.extraServiceUnitPrices === "object"
          ? (storedServicesSeed.extraServiceUnitPrices as Record<string, unknown>)
          : {};
      Object.entries(extras).forEach(([k, v]) => {
        if (!isLegacyAdditionalServiceKey(k)) seedPrice(k, v);
      });
      normalizeAdminInvoiceServiceLines((request as any).adminInvoiceServices).forEach(
        (line, index) => {
          seedPrice(`inv_${index}_${line.description}`.slice(0, 120), line.unitPrice);
        }
      );
      return init;
    }
  );

  const isCustomProduct =
    String(request.productType || "").toLowerCase() === "custom" &&
    String(request.shipmentType || "").toLowerCase() === "product";
  const hasLabelUploaded =
    typeof request.labelUrl === "string" && request.labelUrl.trim().length > 0;

  const isPalletExistingInventory =
    String(request.shipmentType || "").toLowerCase() === "pallet" &&
    String(request.palletSubType || "").toLowerCase() === "existing_inventory";

  const readOnly =
    request.status !== "pending" && request.status !== "awaiting_label_upload";
  /** Pending confirm + confirmed (pre/post) can edit & save additional services. */
  const canEditAdditionalServices =
    !readOnly || request.status === "confirmed";
  const confirmedUndispatched =
    request.status === "confirmed" &&
    String((request as ShipmentRequest).warehouseDispatchStatus ?? "")
      .trim()
      .toLowerCase() !== "dispatched";
  const canCorrectLines =
    (request.status === "pending" ||
      request.status === "awaiting_label" ||
      request.status === "awaiting_label_upload" ||
      confirmedUndispatched) &&
    Boolean(correctWarehouseId) &&
    Boolean(user?.uid);
  const requestId = String((request as ShipmentRequest & { id?: string }).id ?? "").trim();
  /** Inline edit on product cards (pending / awaiting label). Confirmed uses warehouse actions panel. */
  const showInlineProductCorrect =
    canCorrectLines &&
    Boolean(requestId) &&
    request.status !== "confirmed";
  const [heldLineIndexes, setHeldLineIndexes] = useState<number[]>(() =>
    (request.shipments || [])
      .map((shipment: any, index: number) => (outboundLineIsHeld(shipment as Record<string, unknown>) ? index : -1))
      .filter((index: number) => index >= 0)
  );
  const [releasingHeld, setReleasingHeld] = useState(false);
  const prepareNextOutboundWave = async () => {
    if (!clientUserId || !requestId) return;
    const data = request as unknown as Record<string, unknown>;
    if (!outboundWaveIsIdle(data)) return;
    const shipments = outboundShipmentsFromData(data);
    const openRemaining = shipments.filter((shipment) => outboundLineIsOpenRemaining(shipment));
    if (openRemaining.length === 0) return;
    const nextHeld = outboundHoldIndexesForFulfillmentStart(shipments, heldLineIndexes);
    const savedHeld = outboundHeldLineIndexes(shipments);
    const activeCount = outboundActiveFulfillmentLines(data).length;
    const selectionChanged =
      savedHeld.length !== nextHeld.length || savedHeld.some((index) => !nextHeld.includes(index));
    if (activeCount > 0 && !selectionChanged) return;
    await fulfillHeldOutboundLines({
      clientUserId,
      shipmentRequestId: requestId,
      heldLineIndexes: nextHeld,
    });
  };
  const remainingOpenLines = (request.shipments || []).filter((shipment: any) =>
    outboundLineIsOpenRemaining(shipment as Record<string, unknown>)
  );
  const canChooseWaveLines =
    (!readOnly ||
      (confirmedUndispatched &&
        remainingOpenLines.length > 0 &&
        outboundWaveIsIdle(request as unknown as Record<string, unknown>) &&
        ((request.shipments || []).some((s: any) => s.warehouseLineShipped) ||
          outboundHasHeldLines(request as unknown as Record<string, unknown>)))) &&
    Boolean(requestId);
  const [lineEditIndex, setLineEditIndex] = useState<number | null>(null);
  const [lineEditQty, setLineEditQty] = useState("");
  const [lineEditPackOf, setLineEditPackOf] = useState("");
  const [lineEditUnitPrice, setLineEditUnitPrice] = useState("");

  useEffect(() => {
    setHeldLineIndexes(
      (request.shipments || [])
        .map((shipment: any, index: number) =>
          outboundLineIsHeld(shipment as Record<string, unknown>) ? index : -1
        )
        .filter((index: number) => index >= 0)
    );
  }, [request.shipments]);
  const [lineCorrectReason, setLineCorrectReason] = useState("");
  const [lineCorrectSaving, setLineCorrectSaving] = useState(false);
  const [addProductId, setAddProductId] = useState("");
  const [addBoxes, setAddBoxes] = useState("1");
  const [addPackOf, setAddPackOf] = useState("1");
  const [addUnitPrice, setAddUnitPrice] = useState("0");
  const [addSaving, setAddSaving] = useState(false);
  const [addProductQuery, setAddProductQuery] = useState("");
  const [firestorePrepcorexInventory, setFirestorePrepcorexInventory] = useState<
    Array<{ id: string; productName: string; sku: string; quantity: number }>
  >([]);
  const [firestoreInventoryLoading, setFirestoreInventoryLoading] = useState(false);
  const [firestoreInventoryRefreshKey, setFirestoreInventoryRefreshKey] = useState(0);

  const onOrderProductIds = useMemo(() => {
    return new Set(
      (request.shipments || [])
        .filter((s: any) => !s.warehouseLineRemoved)
        .map((s: any) => String(s.productId ?? "").trim())
        .filter(Boolean)
    );
  }, [request.shipments]);

  // Load full PrepCorex / manual inventory from Firestore (not parent page filters / Select limits).
  useEffect(() => {
    if (!showInlineProductCorrect || !clientUserId) {
      setFirestorePrepcorexInventory([]);
      setFirestoreInventoryLoading(false);
      return;
    }
    let cancelled = false;
    setFirestoreInventoryLoading(true);
    (async () => {
      try {
        const snap = await getDocs(collection(db, `users/${clientUserId}/inventory`));
        const rows: Array<{
          id: string;
          productName: string;
          sku: string;
          quantity: number;
        }> = [];
        for (const d of snap.docs) {
          const data = d.data() as Record<string, unknown>;
          if (isIntegrationInventorySource(String(data.source ?? ""))) continue;
          const qty = Math.max(0, Math.floor(Number(data.quantity) || 0));
          const sku = String(data.sku ?? "").trim();
          const productName =
            String(data.productName ?? sku).trim() || sku || d.id;
          rows.push({
            id: d.id,
            productName,
            sku: sku || productName,
            quantity: qty,
          });
        }
        rows.sort((a, b) => a.productName.localeCompare(b.productName));
        if (!cancelled) setFirestorePrepcorexInventory(rows);
      } catch {
        if (!cancelled) setFirestorePrepcorexInventory([]);
      } finally {
        if (!cancelled) setFirestoreInventoryLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showInlineProductCorrect, clientUserId, firestoreInventoryRefreshKey]);

  /** Full PrepCorex / manual inventory — prefer live Firestore load; fall back to prop. */
  const prepcorexInventoryForAdd = useMemo(() => {
    if (!showInlineProductCorrect) return [];
    const fromProp = (inventory || [])
      .filter((item) => !isIntegrationInventorySource((item as { source?: string }).source))
      .map((item) => {
        const qty = Math.max(0, Math.floor(Number(item.quantity) || 0));
        const sku = String(item.sku ?? "").trim();
        const productName =
          String(item.productName ?? sku).trim() || sku || item.id;
        return {
          id: item.id,
          productName,
          sku: sku || productName,
          quantity: qty,
        };
      });
    const byId = new Map<string, { id: string; productName: string; sku: string; quantity: number }>();
    for (const row of fromProp) byId.set(row.id, row);
    for (const row of firestorePrepcorexInventory) byId.set(row.id, row);
    return Array.from(byId.values())
      .map((p) => ({
        ...p,
        alreadyOnOrder: onOrderProductIds.has(p.id),
      }))
      .sort((a, b) => {
        // In-stock first; products already on the order stay selectable (extra line/pack).
        const rank = (p: { quantity: number }) => (p.quantity <= 0 ? 1 : 0);
        const diff = rank(a) - rank(b);
        if (diff !== 0) return diff;
        return a.productName.localeCompare(b.productName);
      });
  }, [
    showInlineProductCorrect,
    inventory,
    firestorePrepcorexInventory,
    onOrderProductIds,
  ]);

  const addableProductsFiltered = useMemo(() => {
    const q = addProductQuery.trim().toLowerCase();
    if (!q) return prepcorexInventoryForAdd;
    return prepcorexInventoryForAdd.filter((p) => {
      const hay = `${p.productName} ${p.sku}`.toLowerCase();
      return hay.includes(q);
    });
  }, [prepcorexInventoryForAdd, addProductQuery]);

  /** Client sellable qty was already reserved when this outbound was created. */
  const alreadyReservedAtCreate =
    Boolean((request as ShipmentRequest).clientInventoryDeductedAt) ||
    (request as ShipmentRequest).clientInventoryDeductionTiming === "create";
  const storedAdminServices = (request as any).adminAdditionalServices as
    | {
        bubbleWrapFeet?: number;
        stickerRemovalItems?: number;
        warningLabels?: number;
        pricePerFoot?: number;
        pricePerItem?: number;
        pricePerLabel?: number;
        total?: number;
        extraServiceQuantities?: Record<string, number>;
        extraServiceUnitPrices?: Record<string, number>;
      }
    | undefined;

  const getLocationBreakdownForProduct = (product?: InventoryItem) => {
    if (!product) return [] as Array<{ locationId: string; qty: number }>;
    const locationQuantitiesRaw =
      typeof (product as any).locationQuantities === "object"
        ? ((product as any).locationQuantities as Record<string, unknown>)
        : {};
    const locationBreakdown = Object.entries(locationQuantitiesRaw)
      .map(([locationId, qty]) => ({
        locationId,
        qty: Number(qty) || 0,
      }))
      .filter((entry) => entry.qty > 0);
    if (locationBreakdown.length === 0 && (product as any).locationId) {
      locationBreakdown.push({
        locationId: String((product as any).locationId),
        qty: Number(product.quantity) || 0,
      });
    }
    return locationBreakdown;
  };
  const requiresSourceLocationSelection = (product?: InventoryItem) =>
    getLocationBreakdownForProduct(product).length > 1;
  const prettyLocationLabel = (locationId: string) => {
    const raw = String(locationId || "").trim();
    const mapped = warehouseNameById[raw];
    if (mapped) return mapped;
    const normalized = raw.replace(/[^a-z0-9]/gi, "");
    if (/^[a-z]{2}0*\d+$/i.test(normalized)) {
      return formatWarehouseDisplayName(raw);
    }
    // Unknown legacy id: keep a readable generic label and avoid raw Firestore ids.
    if (!raw) return "Unknown location";
    return "Unknown location";
  };

  const [shipFromLocationByIndex, setShipFromLocationByIndex] = useState<Record<number, string>>(() => {
    const initial: Record<number, string> = {};
    request.shipments.forEach((shipment: any, index: number) => {
      const product = inventory.find((item) => item.id === shipment.productId);
      const options = getLocationBreakdownForProduct(product);
      initial[index] = options[0]?.locationId || "";
    });
    return initial;
  });

  // Admin-set pricing + packOf + packOfPrice for custom products (per shipment)
  const [customProductPricing, setCustomProductPricing] = useState<Record<number, {
    unitPrice: number;
    packOf: number;
    packOfPrice: number;
  }>>(() => {
    const initial: Record<number, { unitPrice: number; packOf: number; packOfPrice: number }> = {};
    request.shipments.forEach((shipment: any, index: number) => {
      // For custom products, initialize with stored values or 0
      if (isCustomProduct) {
        const adminStored = request.adminCustomProductPricing?.[index];
        const stored = (request as any)?.customProductPricing?.[index];
        initial[index] = {
          unitPrice: adminStored?.unitPrice ?? shipment.unitPrice ?? 0,
          packOf: adminStored?.packOf ?? shipment.packOf ?? 1,
          packOfPrice: adminStored?.packOfPrice ?? stored?.packOfPrice ?? 0,
        };
      }
    });
    return initial;
  });

  // Admin-set unit pricing for Pallet Existing Inventory (manual at approval time)
  const [palletExistingUnitPrice, setPalletExistingUnitPrice] = useState<Record<number, number>>(() => {
    const initial: Record<number, number> = {};
    if (!isPalletExistingInventory) return initial;
    request.shipments.forEach((shipment: any, index: number) => {
      initial[index] = typeof shipment.unitPrice === "number" ? shipment.unitPrice : (parseFloat(String(shipment.unitPrice || 0)) || 0);
    });
    return initial;
  });

  const latestAdditionalPricing = useMemo(() => {
    if (!additionalServicesPricing || additionalServicesPricing.length === 0) return null;
    return [...additionalServicesPricing].sort((a, b) => {
      const aUpdated = typeof a.updatedAt === "string" ? new Date(a.updatedAt).getTime() : (a.updatedAt as any)?.seconds ? (a.updatedAt as any).seconds * 1000 : 0;
      const bUpdated = typeof b.updatedAt === "string" ? new Date(b.updatedAt).getTime() : (b.updatedAt as any)?.seconds ? (b.updatedAt as any).seconds * 1000 : 0;
      return bUpdated - aUpdated;
    })[0];
  }, [additionalServicesPricing]);

  const serviceCatalog = useMemo(
    () => catalogFromPricingDoc(latestAdditionalPricing as any),
    [latestAdditionalPricing]
  );

  const reloadMyCatalog = async () => {
    const uid = user?.uid;
    if (!uid) return [] as typeof myCatalog;
    try {
      const rows = await listInvoiceCatalogLines(uid);
      const mapped = rows.map((row) => ({
        id: row.id,
        label: catalogLineLabel(row),
        description: row.description || "",
        quantity: Number(row.quantity) || 1,
        unitPrice: Number(row.unitPrice) || 0,
      }));
      setMyCatalog(mapped);
      return mapped;
    } catch (err) {
      console.warn("[additional-services] my catalog load failed", err);
      return [] as typeof myCatalog;
    }
  };

  useEffect(() => {
    if (!user?.uid) return;
    void reloadMyCatalog();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload when admin uid changes
  }, [user?.uid]);

  // After My catalog loads, backfill names + unit prices for active mycat_* / catalog keys
  // so Save/Confirm persist real prices (not $0 → undercounted shipment details).
  useEffect(() => {
    if (myCatalog.length === 0 && serviceCatalog.length === 0) return;
    setCustomServiceNames((prev) => {
      const next = { ...prev };
      let changed = false;
      const ensureName = (key: string) => {
        if (next[key]?.trim()) return;
        if (key.startsWith("mycat_")) {
          const row = myCatalog.find((r) => r.id === key.slice(6));
          const label = row?.label || row?.description || "";
          if (label) {
            next[key] = label;
            changed = true;
          }
          return;
        }
        const cat = serviceCatalog.find((r) => r.key === key);
        if (cat?.name) {
          next[key] = cat.name;
          changed = true;
        }
      };
      Object.values(activeServiceKeysByIndex).forEach((keys) =>
        (keys || []).forEach(ensureName)
      );
      requestActiveServiceKeys.forEach(ensureName);
      return changed ? next : prev;
    });
    setAdminServiceUnitPrices((prev) => {
      const next = { ...prev };
      let changed = false;
      const ensurePrice = (key: string) => {
        if (next[key] != null && Number.isFinite(next[key]) && next[key]! >= 0) return;
        const p = unitPriceForServiceKey(key, serviceCatalog, myCatalog);
        if (p > 0 || key.startsWith("mycat_")) {
          next[key] = p;
          changed = true;
        }
      };
      Object.values(activeServiceKeysByIndex).forEach((keys) =>
        (keys || []).forEach(ensurePrice)
      );
      requestActiveServiceKeys.forEach(ensurePrice);
      ["bubbleWrap", "stickerRemoval", "warningLabels"].forEach(ensurePrice);
      return changed ? next : prev;
    });
  }, [myCatalog, serviceCatalog, activeServiceKeysByIndex, requestActiveServiceKeys]);

  const openNewCatalogEntry = (
    target: { scope: "line"; index: number } | { scope: "request" }
  ) => {
    setCatalogApplyTarget(target);
    setNewCatalogName("");
    setNewCatalogQty("1");
    setNewCatalogPrice("0");
    setMyCatalogDialogOpen(true);
  };

  const applyMycatKeyToLine = (
    index: number,
    key: string,
    row: { label: string; description: string; quantity: number; unitPrice: number }
  ) => {
    setCustomServiceNames((prev) => ({
      ...prev,
      [key]: row.label || row.description || key,
    }));
    setAdminServiceUnitPrices((prev) => ({
      ...prev,
      [key]: Number(row.unitPrice) || 0,
    }));
    setActiveServiceKeysByIndex((prev) => ({
      ...prev,
      [index]: Array.from(new Set([...(prev[index] || []), key])),
    }));
    setPerShipmentQuantities((prev) => {
      const cur = prev[index] || emptyPerShipmentQty();
      return {
        ...prev,
        [index]: {
          ...cur,
          extra: {
            ...(cur.extra || {}),
            [key]: Math.max(1, Number(row.quantity) || 1),
          },
        },
      };
    });
  };

  const applyMycatKeyToRequest = (
    key: string,
    row: { label: string; description: string; quantity: number; unitPrice: number }
  ) => {
    setCustomServiceNames((prev) => ({
      ...prev,
      [key]: row.label || row.description || key,
    }));
    setAdminServiceUnitPrices((prev) => ({
      ...prev,
      [key]: Number(row.unitPrice) || 0,
    }));
    setAdminExtraServiceQty((prev) => ({
      ...prev,
      [key]: Math.max(1, Number(row.quantity) || 1),
    }));
    setRequestActiveServiceKeys((prev) => Array.from(new Set([...prev, key])));
  };

  const saveNewCatalogEntry = async () => {
    const uid = user?.uid;
    const name = newCatalogName.trim();
    if (!uid) {
      toast({
        variant: "destructive",
        title: "Sign in required",
        description: "Could not save catalog entry.",
      });
      return;
    }
    if (!name) {
      toast({
        variant: "destructive",
        title: "Name required",
        description: "Enter a service name for your catalog.",
      });
      return;
    }
    setMyCatalogSaving(true);
    try {
      const qty = Math.max(1, Math.floor(Number(newCatalogQty) || 1));
      const price = Math.max(0, Number(newCatalogPrice) || 0);
      const id = await addInvoiceCatalogLine(uid, {
        label: name,
        description: name,
        quantity: qty,
        unitPrice: price,
      });
      const rows = await reloadMyCatalog();
      const row = rows.find((r) => r.id === id) || {
        id,
        label: name,
        description: name,
        quantity: qty,
        unitPrice: price,
      };
      const key = `mycat_${id}`;
      if (catalogApplyTarget?.scope === "line") {
        applyMycatKeyToLine(catalogApplyTarget.index, key, row);
      } else if (catalogApplyTarget?.scope === "request") {
        applyMycatKeyToRequest(key, row);
      }
      setMyCatalogDialogOpen(false);
      setCatalogApplyTarget(null);
      toast({
        title: "Saved to my catalog",
        description: `${name} was added and applied.`,
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Could not save catalog entry",
        description: err instanceof Error ? err.message : "Try again",
      });
    } finally {
      setMyCatalogSaving(false);
    }
  };

  const effectiveServiceUnitPrice = (key: string): number => {
    const override = adminServiceUnitPrices[key];
    if (override != null && Number.isFinite(override) && override >= 0) return override;
    return unitPriceForServiceKey(key, serviceCatalog, myCatalog);
  };

  const resolveServiceDisplayName = (key: string): string => {
    if (customServiceNames[key]?.trim()) return customServiceNames[key].trim();
    if (key.startsWith("mycat_")) {
      const row = myCatalog.find((r) => r.id === key.slice(6));
      if (row?.label || row?.description) return row.label || row.description;
    }
    return serviceCatalog.find((r) => r.key === key)?.name || key;
  };

  const setServiceUnitPrice = (key: string, raw: number) => {
    const n = Number(raw);
    setAdminServiceUnitPrices((prev) => ({
      ...prev,
      [key]: Number.isFinite(n) && n >= 0 ? n : 0,
    }));
  };

  const pricePerFoot = effectiveServiceUnitPrice("bubbleWrap");
  const pricePerItem = effectiveServiceUnitPrice("stickerRemoval");
  const pricePerLabel = effectiveServiceUnitPrice("warningLabels");

  const billedServiceLines = normalizeAdminInvoiceServiceLines(
    (request as any).adminInvoiceServices
  );
  const billedServiceDescriptions = new Set(
    billedServiceLines.map((line) => line.description.trim().toLowerCase()).filter(Boolean)
  );
  const serviceKeyLooksBilled = (key: string): boolean => {
    if (key.startsWith("inv_")) return true;
    const named =
      serviceCatalog.find((r) => r.key === key)?.name ||
      (key.startsWith("mycat_")
        ? (() => {
            const id = key.slice(6).trim();
            // Prefer catalog label; never treat Firestore doc id as the service name.
            const row = myCatalog.find((r) => r.id === id);
            if (row) return row.label || row.description || "Catalog service";
            if (/^[A-Za-z0-9_-]{16,}$/.test(id)) return "Catalog service";
            return id.replace(/_/g, " ") || key;
          })()
        : key);
    return billedServiceDescriptions.has(String(named || "").trim().toLowerCase());
  };

  // Totals = per-line services + whole-request services (both can apply).
  let additionalServicesTotal = 0;
  request.shipments.forEach((_: any, index: number) => {
    const keys = activeServiceKeysByIndex[index] || [];
    const q = perShipmentQuantities[index] || emptyPerShipmentQty();
    const filtered: PerShipmentAdditionalQty = {
      bubbleWrapFeet: keys.includes("bubbleWrap") ? q.bubbleWrapFeet || 0 : 0,
      stickerRemovalItems: keys.includes("stickerRemoval") ? q.stickerRemovalItems || 0 : 0,
      warningLabels: keys.includes("warningLabels") ? q.warningLabels || 0 : 0,
      extra: {},
    };
    keys.forEach((k) => {
      if (isLegacyAdditionalServiceKey(k)) return;
      // Skip catalog keys already represented by saved billed inv_* lines.
      if (billedServiceLines.length > 0 && serviceKeyLooksBilled(k) && !k.startsWith("inv_")) {
        return;
      }
      filtered.extra[k] = Number(q.extra?.[k]) || 0;
    });
    additionalServicesTotal += subtotalAdditionalForLine(filtered, effectiveServiceUnitPrice);
  });
  {
    const keys = requestActiveServiceKeys;
    if (keys.includes("bubbleWrap")) {
      additionalServicesTotal += (adminBubbleWrapFeet || 0) * pricePerFoot;
    }
    if (keys.includes("stickerRemoval")) {
      additionalServicesTotal += (adminStickerRemovalItems || 0) * pricePerItem;
    }
    if (keys.includes("warningLabels")) {
      additionalServicesTotal += (adminWarningLabels || 0) * pricePerLabel;
    }
    const liveExtraQty: Record<string, number> = {};
    const liveExtraPrice: Record<string, number> = {};
    Object.entries(adminExtraServiceQty).forEach(([k, qty]) => {
      if (!keys.includes(k)) return;
      if (billedServiceLines.length > 0 && serviceKeyLooksBilled(k) && !k.startsWith("inv_")) {
        return;
      }
      liveExtraQty[k] = Number(qty) || 0;
      liveExtraPrice[k] = effectiveServiceUnitPrice(k);
    });
    const collapsedLive = collapseExtraServicesByLabel(
      liveExtraQty,
      liveExtraPrice,
      customServiceNames
    );
    Object.entries(collapsedLive.quantities).forEach(([k, qty]) => {
      additionalServicesTotal += (Number(qty) || 0) * (collapsedLive.prices[k] || 0);
    });
  }
  // Freeze to stored total only for non-editable read-only views (e.g. rejected).
  // Confirmed stays live so admin add/edit/remove updates the grand total immediately.
  if (readOnly && request.status !== "confirmed" && storedAdminServices?.total != null) {
    additionalServicesTotal = Number(storedAdminServices.total) || 0;
  }
  // Don't undercount vs saved CRM/shipment services.
  {
    const billedTotal = adminInvoiceServicesTotal(billedServiceLines);
    const storedAddTotal =
      Number(
        (
          (request as any).adminAdditionalServices ||
          (request as any).additionalServices ||
          {}
        ).total
      ) || 0;
    const persistedServices = Math.max(billedTotal, storedAddTotal);
    if (persistedServices > additionalServicesTotal) {
      additionalServicesTotal = persistedServices;
    }
  }

  const startLineEdit = (index: number, shipment: any) => {
    setLineEditIndex(index);
    setLineEditQty(String(shipment.quantity ?? 1));
    setLineEditPackOf(String(shipment.packOf ?? 1));
    setLineEditUnitPrice(String(shipment.unitPrice ?? 0));
  };

  const cancelLineEdit = () => {
    setLineEditIndex(null);
    setLineEditQty("");
    setLineEditPackOf("");
    setLineEditUnitPrice("");
  };

  const saveLineEdit = async (index: number, remove: boolean) => {
    if (!user?.uid || !correctWarehouseId || !requestId) {
      toast({ title: "Sign in required", variant: "destructive" });
      return;
    }
    const shipment = request.shipments[index] as any;
    if (!shipment || shipment.warehouseLineRemoved) return;

    const boxQty = remove ? 0 : Math.max(0, Math.floor(Number(lineEditQty) || 0));
    const packOf = remove
      ? Math.max(1, Math.floor(Number(shipment.packOf) || 1))
      : Math.max(1, Math.floor(Number(lineEditPackOf) || 0) || 1);
    const priceNum = Number(lineEditUnitPrice);
    const unitPrice = Number.isFinite(priceNum) ? Math.max(0, priceNum) : 0;
    if (!remove && boxQty < 1) {
      toast({
        title: "Invalid quantity",
        description: "Use Remove to drop this line, or enter qty of at least 1.",
        variant: "destructive",
      });
      return;
    }

    setLineCorrectSaving(true);
    try {
      let productId = String(shipment.productId ?? "");
      if (!productId || isPrepOutboundProductId(productId)) {
        const matched =
          findInventoryItemForPrepLine(inventory, shipment as Record<string, unknown>) ||
          findInventoryItemForPrepLine(firestorePrepcorexInventory, shipment as Record<string, unknown>);
        if (!matched?.id) {
          throw new Error("This line is not linked to warehouse inventory yet, so qty/price cannot be edited.");
        }
        productId = matched.id;
        const nextShipments = [...request.shipments];
        nextShipments[index] = { ...shipment, productId };
        await updateDoc(doc(db, `users/${clientUserId}/shipmentRequests`, requestId), {
          shipments: nextShipments,
        });
      }
      await editOutboundLineAtWarehouse({
        clientUserId,
        shipmentRequestId: requestId,
        warehouseId: correctWarehouseId,
        lineIndex: index,
        newBoxQuantity: boxQty,
        newPackOf: packOf,
        ...(remove ? {} : { newUnitPrice: unitPrice }),
        editedBy: user.uid,
        reason: lineCorrectReason.trim() || (remove ? "Admin correction — remove line" : "Admin correction"),
        requireReason: false,
      });
      toast({
        title: remove ? "Line removed" : "Line updated",
        description: "Product details and reserved stock updated.",
      });
      cancelLineEdit();
      onRequestCorrected?.();
    } catch (e) {
      toast({
        title: "Correction failed",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setLineCorrectSaving(false);
    }
  };

  const submitAddProduct = async () => {
    if (!user?.uid || !correctWarehouseId || !requestId) {
      toast({ title: "Sign in required", variant: "destructive" });
      return;
    }
    if (!addProductId) {
      toast({
        title: "Select a product",
        description: "Choose a product from inventory to add.",
        variant: "destructive",
      });
      return;
    }
    const boxQty = Math.max(0, Math.floor(Number(addBoxes) || 0));
    const packOf = Math.max(1, Math.floor(Number(addPackOf) || 0) || 1);
    const priceNum = Number(addUnitPrice);
    const unitPrice = Number.isFinite(priceNum) ? Math.max(0, priceNum) : 0;
    if (boxQty < 1) {
      toast({ title: "Invalid quantity", description: "Qty must be at least 1.", variant: "destructive" });
      return;
    }
    setAddSaving(true);
    try {
      await addOutboundLineAtWarehouse({
        clientUserId,
        shipmentRequestId: requestId,
        warehouseId: correctWarehouseId,
        productId: addProductId,
        boxQuantity: boxQty,
        packOf,
        unitPrice,
        editedBy: user.uid,
        reason: lineCorrectReason.trim() || "Admin correction — add product",
      });
      toast({ title: "Product added", description: "Line added to this outbound request." });
      setAddProductId("");
      setAddProductQuery("");
      setAddBoxes("1");
      setAddPackOf("1");
      setAddUnitPrice("0");
      setFirestoreInventoryRefreshKey((k) => k + 1);
      onRequestCorrected?.();
    } catch (e) {
      toast({
        title: "Could not add product",
        description: e instanceof Error ? e.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setAddSaving(false);
    }
  };

  const buildAdditionalServicesPayload = () => {
    const extraAgg: Record<string, number> = {};
    let bubble = 0;
    let sticker = 0;
    let warning = 0;

    // Per-line
    request.shipments.forEach((_: any, index: number) => {
      const keys = activeServiceKeysByIndex[index] || [];
      const q = perShipmentQuantities[index] || emptyPerShipmentQty();
      if (keys.includes("bubbleWrap")) bubble += Number(q.bubbleWrapFeet) || 0;
      if (keys.includes("stickerRemoval")) sticker += Number(q.stickerRemovalItems) || 0;
      if (keys.includes("warningLabels")) warning += Number(q.warningLabels) || 0;
      Object.entries(q.extra || {}).forEach(([k, v]) => {
        if (!keys.includes(k)) return;
        extraAgg[k] = (extraAgg[k] || 0) + (Number(v) || 0);
      });
    });

    // Whole-request
    const reqKeys = requestActiveServiceKeys;
    if (reqKeys.includes("bubbleWrap")) bubble += Number(adminBubbleWrapFeet) || 0;
    if (reqKeys.includes("stickerRemoval")) sticker += Number(adminStickerRemovalItems) || 0;
    if (reqKeys.includes("warningLabels")) warning += Number(adminWarningLabels) || 0;
    Object.entries(adminExtraServiceQty).forEach(([k, v]) => {
      if (!reqKeys.includes(k)) return;
      extraAgg[k] = (extraAgg[k] || 0) + (Number(v) || 0);
    });

    const effectiveFoot = effectiveServiceUnitPrice("bubbleWrap");
    const effectiveItem = effectiveServiceUnitPrice("stickerRemoval");
    const effectiveLabel = effectiveServiceUnitPrice("warningLabels");
    const extraUnitPrices: Record<string, number> = {};
    const extraServiceNames: Record<string, string> = {};
    Object.keys(extraAgg).forEach((k) => {
      extraUnitPrices[k] = effectiveServiceUnitPrice(k);
      const name = resolveServiceDisplayName(k);
      if (name && name !== k) extraServiceNames[k] = name;
    });
    // Collapse boxLarge + inv_* "Box (Large)" duplicates before totaling / saving.
    const collapsedExtras = collapseExtraServicesByLabel(
      extraAgg,
      extraUnitPrices,
      extraServiceNames
    );
    let total =
      bubble * effectiveFoot + sticker * effectiveItem + warning * effectiveLabel;
    Object.entries(collapsedExtras.quantities).forEach(([k, qty]) => {
      total += (Number(qty) || 0) * (collapsedExtras.prices[k] || 0);
    });
    total = Math.round(total * 100) / 100;

    const selectedKeys = Array.from(
      new Set([
        ...Object.values(activeServiceKeysByIndex).flatMap((keys) => keys || []),
        ...requestActiveServiceKeys,
      ])
    );

    const requestQtyMap: Record<string, number> = {};
    requestActiveServiceKeys.forEach((key) => {
      if (key === "bubbleWrap") requestQtyMap[key] = Number(adminBubbleWrapFeet) || 0;
      else if (key === "stickerRemoval") requestQtyMap[key] = Number(adminStickerRemovalItems) || 0;
      else if (key === "warningLabels") requestQtyMap[key] = Number(adminWarningLabels) || 0;
      else requestQtyMap[key] = Number(adminExtraServiceQty[key]) || 0;
    });

    const payload: Record<string, unknown> = {
      bubbleWrapFeet: bubble,
      stickerRemovalItems: sticker,
      warningLabels: warning,
      pricePerFoot: effectiveFoot,
      pricePerItem: effectiveItem,
      pricePerLabel: effectiveLabel,
      total,
    };
    if (Object.keys(collapsedExtras.quantities).length > 0) {
      payload.extraServiceQuantities = collapsedExtras.quantities;
      payload.extraServiceUnitPrices = collapsedExtras.prices;
      const namesOut: Record<string, string> = {};
      Object.keys(collapsedExtras.quantities).forEach((key) => {
        const name = extraServiceNames[key] || resolveServiceDisplayName(key);
        if (name.trim() && name !== key) namesOut[key] = name.trim();
      });
      if (Object.keys(namesOut).length > 0) {
        payload.extraServiceNames = namesOut;
      }
    }
    return {
      payload,
      selectedKeys,
      requestSelectedKeys: [...requestActiveServiceKeys],
      requestQtyMap,
      total,
    };
  };

  const handleConfirmClick = () => {
    if (!shippingDate) {
      toast({
        variant: "destructive",
        title: "Shipping Date Required",
        description: "Please select a shipping date before confirming.",
      });
      return;
    }

    // Validate custom product pricing if applicable
    if (isCustomProduct) {
      if (!adminRemarks.trim()) {
        toast({
          variant: "destructive",
          title: "Admin Remarks Required",
          description: "Please add admin remarks before confirming custom shipment requests.",
        });
        return;
      }
      const hasInvalidPricing = request.shipments.some((shipment: any, index: number) => {
        const pricing = customProductPricing[index];
        return !pricing || pricing.unitPrice <= 0 || pricing.packOf <= 0 || pricing.packOfPrice < 0;
      });
      
      if (hasInvalidPricing) {
        toast({
          variant: "destructive",
          title: "Pricing Required",
          description: "Please set unit price, pack of, and pack-of price for all custom products before confirming.",
        });
        return;
      }
    }

    // Validate pallet existing inventory pricing if applicable
    if (isPalletExistingInventory) {
      const hasMissingPrice = request.shipments.some((shipment: any, index: number) => {
        const price = palletExistingUnitPrice[index] ?? shipment.unitPrice ?? 0;
        return !price || price <= 0;
      });
      if (hasMissingPrice) {
        toast({
          variant: "destructive",
          title: "Pricing Required",
          description: "Please set unit price for all pallet existing-inventory items before confirming.",
        });
        return;
      }
    }

    const shipNowCount = request.shipments.filter((shipment: any, index: number) => {
      if (shipment.warehouseLineRemoved) return false;
      return !heldLineIndexes.includes(index);
    }).length;
    if (shipNowCount < 1) {
      toast({
        variant: "destructive",
        title: "Hold all products",
        description: "Ship at least one product now, or cancel and leave the request pending.",
      });
      return;
    }

    const missingSourceSelection = request.shipments.some((shipment: any, index: number) => {
      if (heldLineIndexes.includes(index) || shipment.warehouseLineRemoved) return false;
      const product = inventory.find((item) => item.id === shipment.productId);
      if (!requiresSourceLocationSelection(product)) return false;
      return !shipFromLocationByIndex[index];
    });
    if (missingSourceSelection) {
      toast({
        variant: "destructive",
        title: "Source Location Required",
        description: "Please select ship-from location for each product before confirming.",
      });
      return;
    }

      const invalidSourceQty = alreadyReservedAtCreate
      ? undefined
      : request.shipments.find((shipment: any, index: number) => {
      if (heldLineIndexes.includes(index) || shipment.warehouseLineRemoved) return false;
      const product = inventory.find((item) => item.id === shipment.productId);
      if (!requiresSourceLocationSelection(product)) return false;
      const selectedLocationId = shipFromLocationByIndex[index];
      const options = getLocationBreakdownForProduct(product);
      const selectedEntry = options.find((entry) => entry.locationId === selectedLocationId);
      const effectivePackOf = isCustomProduct
        ? (customProductPricing[index]?.packOf || shipment.packOf || 1)
        : shipment.packOf;
      const totalUnits = (shipment.quantity || 0) * (effectivePackOf || 1);
      return !selectedEntry || selectedEntry.qty < totalUnits;
    });
    if (invalidSourceQty) {
      toast({
        variant: "destructive",
        title: "Insufficient Source Stock",
        description: "Selected ship-from location does not have enough quantity for one or more products.",
      });
      return;
    }
    
    // Apply manual pallet existing inventory unit prices (if applicable)
    const requestForConfirmBase: ShipmentRequest = isPalletExistingInventory
      ? ({
          ...request,
          shipments: request.shipments.map((s: any, idx: number) => ({
            ...s,
            unitPrice: palletExistingUnitPrice[idx] ?? s.unitPrice ?? 0,
          })),
        } as any)
      : request;
    const requestForConfirm: ShipmentRequest = {
      ...(requestForConfirmBase as any),
      customDimensions: isCustomProduct
        ? (adminCustomDimensions.trim() || undefined)
        : (request as any).customDimensions,
      shipments: (requestForConfirmBase.shipments || []).map((s: any, idx: number) => ({
        ...s,
        sourceLocationId: shipFromLocationByIndex[idx] || "",
      })),
    } as any;

    const { payload, selectedKeys, requestSelectedKeys, requestQtyMap } =
      buildAdditionalServicesPayload();
    // Persist per-line + whole-request services so reopen shows both scopes.
    const shipmentsWithServices = (requestForConfirm.shipments || []).map(
      (shipment: any, index: number) => {
        const keys = activeServiceKeysByIndex[index] || [];
        const q = perShipmentQuantities[index] || emptyPerShipmentQty();
        const qtyMap: Record<string, number> = {};
        keys.forEach((key) => {
          if (key === "bubbleWrap") qtyMap[key] = Number(q.bubbleWrapFeet) || 0;
          else if (key === "stickerRemoval") qtyMap[key] = Number(q.stickerRemovalItems) || 0;
          else if (key === "warningLabels") qtyMap[key] = Number(q.warningLabels) || 0;
          else qtyMap[key] = Number(q.extra?.[key]) || 0;
        });
        return {
          ...shipment,
          selectedAdditionalServices: keys,
          additionalServiceQuantities: qtyMap,
          warehouseLineHeld: heldLineIndexes.includes(index),
        };
      }
    );
    const requestWithServices: ShipmentRequest = {
      ...(requestForConfirm as any),
      shipments: shipmentsWithServices,
      selectedAdditionalServices: selectedKeys,
      requestSelectedAdditionalServices: requestSelectedKeys,
      requestAdditionalServiceQuantities: requestQtyMap,
      additionalServiceQuantities: requestQtyMap,
      bubbleWrapFeet: Number(requestQtyMap.bubbleWrap) || 0,
      stickerRemovalItems: Number(requestQtyMap.stickerRemoval) || 0,
      warningLabels: Number(requestQtyMap.warningLabels) || 0,
    } as any;

    onConfirm(requestWithServices, adminRemarks, shippingDate, {
      bubbleWrapFeet: Number(payload.bubbleWrapFeet) || 0,
      stickerRemovalItems: Number(payload.stickerRemovalItems) || 0,
      warningLabels: Number(payload.warningLabels) || 0,
      pricePerFoot: Number(payload.pricePerFoot) || 0,
      pricePerItem: Number(payload.pricePerItem) || 0,
      pricePerLabel: Number(payload.pricePerLabel) || 0,
      totalAdditionalCost: Number(payload.total) || 0,
      customProductPricing: isCustomProduct ? customProductPricing : undefined,
      crossdockHoldFulfillment,
      ...(payload.extraServiceQuantities
        ? {
            extraServiceQuantities: payload.extraServiceQuantities as Record<string, number>,
            extraServiceUnitPrices: (payload.extraServiceUnitPrices || {}) as Record<
              string,
              number
            >,
            ...(payload.extraServiceNames
              ? {
                  extraServiceNames: payload.extraServiceNames as Record<string, string>,
                }
              : {}),
          }
        : {}),
    });
  };

  const handleRejectClick = () => {
    if (!rejectionReason.trim()) {
      return;
    }
    onReject(request, rejectionReason);
  };

  const handleSaveAdditionalServices = async () => {
    const requestId = String((request as ShipmentRequest & { id?: string }).id ?? "").trim();
    if (!requestId || !clientUserId) return;
    setServicesSaving(true);
    try {
      const { payload, selectedKeys, requestSelectedKeys, requestQtyMap } =
        buildAdditionalServicesPayload();
      const shipmentsUpdate = (request.shipments || []).map((shipment: any, index: number) => {
        const keys = activeServiceKeysByIndex[index] || [];
        const q = perShipmentQuantities[index] || emptyPerShipmentQty();
        const qtyMap: Record<string, number> = {};
        keys.forEach((key) => {
          if (key === "bubbleWrap") qtyMap[key] = Number(q.bubbleWrapFeet) || 0;
          else if (key === "stickerRemoval") qtyMap[key] = Number(q.stickerRemovalItems) || 0;
          else if (key === "warningLabels") qtyMap[key] = Number(q.warningLabels) || 0;
          else qtyMap[key] = Number(q.extra?.[key]) || 0;
        });
        return {
          ...shipment,
          selectedAdditionalServices: keys,
          additionalServiceQuantities: qtyMap,
        };
      });

      const adminInvoiceServices = outboundAdditionalServicesToAdminInvoiceLines(
        payload as any
      );
      await updateDoc(doc(db, `users/${clientUserId}/shipmentRequests`, requestId), {
        adminAdditionalServices: payload,
        additionalServices: payload,
        // Keep shipment-details / CRM preferred field in sync with Save additional services.
        adminInvoiceServices,
        selectedAdditionalServices: selectedKeys,
        requestSelectedAdditionalServices: requestSelectedKeys,
        requestAdditionalServiceQuantities: requestQtyMap,
        additionalServiceQuantities: requestQtyMap,
        shipments: shipmentsUpdate,
        bubbleWrapFeet: Number(requestQtyMap.bubbleWrap) || 0,
        stickerRemovalItems: Number(requestQtyMap.stickerRemoval) || 0,
        warningLabels: Number(requestQtyMap.warningLabels) || 0,
      });

      // Keep shipped order docs in sync when already dispatched.
      const shippedRows = await loadShippedForRequest(clientUserId, requestId);
      await Promise.all(
        shippedRows.map((row) =>
          updateDoc(doc(db, `users/${clientUserId}/shipped`, row.id), {
            additionalServices: payload,
            additionalServicesTotal: Number(payload.total) || 0,
            adminInvoiceServices,
          })
        )
      );

      toast({
        title: "Additional services updated",
        description: "Saved on this outbound request for invoicing / CRM.",
      });
      onRequestCorrected?.();
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Could not save additional services",
        description: err instanceof Error ? err.message : "Try again",
      });
    } finally {
      setServicesSaving(false);
    }
  };

  return (
    <Dialog open={true} onOpenChange={onClose}>
      <DialogContent className="w-[calc(100%-1rem)] max-h-[min(92dvh,92vh)] overflow-y-auto overscroll-contain border-0 bg-gradient-to-b from-slate-50 to-white p-0 shadow-2xl sm:max-w-[760px] dark:from-slate-950 dark:to-slate-900">
        <DialogHeader className="sticky top-0 z-20 border-b bg-white/90 px-4 py-4 pr-12 text-left backdrop-blur-md sm:px-6 dark:bg-slate-950/90">
          <DialogTitle className="text-base font-semibold tracking-tight sm:text-lg">
            {readOnly
              ? confirmedUndispatched
                ? "Confirm & fulfill shipment"
                : String((request as ShipmentRequest).warehouseDispatchStatus ?? "")
                      .trim()
                      .toLowerCase() === "dispatched"
                  ? allowPrepcorexCreateInvoice
                    ? "Dispatched — create invoice"
                    : "Dispatched — add services for CRM"
                  : "Shipment Request Details"
              : "Review outbound request"}
          </DialogTitle>
          <DialogDescription className="text-xs sm:text-sm">
            {readOnly
              ? confirmedUndispatched
                ? allowPrepcorexCreateInvoice
                  ? "Complete pick & pack (or ship from inventory), then dispatch. Create Invoice is available on this fulfillment screen before or after dispatch."
                  : "Complete pick & pack (or ship from inventory), then dispatch. Add services → CRM is available on this fulfillment screen before or after dispatch."
                : "Read-only view of this shipment request and how it was processed."
              : allowPrepcorexCreateInvoice
                ? "Review the shipment request, confirm it, then complete fulfillment below without leaving this screen."
                : "Review and confirm, then finish fulfillment below. Add services → CRM is available on Continue fulfillment (before or after dispatch)."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 px-4 py-4 sm:px-6">
          {!allowPrepcorexCreateInvoice &&
          (request.status === "pending" ||
            request.status === "awaiting_label_upload" ||
            confirmedUndispatched) ? (
            <div className="rounded-xl border border-amber-200/80 bg-amber-50/90 p-3.5 text-xs leading-relaxed text-amber-950 shadow-sm dark:bg-amber-950/30 dark:text-amber-100">
              CRM draft billing: after confirm, use Continue fulfillment for pick → pack → dispatch.{" "}
              <span className="font-medium">Add services → CRM</span> is available there before or
              after dispatch (not Create Invoice). Confirm alone does not mark the order shipped.
            </div>
          ) : null}
          {onCreateInvoice &&
          shipmentRequestNeedsCrmDraftServices(request, {
            allowPrepcorexCreateInvoice,
          }) ? (
            <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 shadow-sm dark:bg-amber-950/40">
              <p className="text-sm font-medium text-amber-950 dark:text-amber-50">
                {String(request.invoiceStatus || "").trim().toLowerCase() === "crm_draft" ||
                request.crmExternalInvoiceId
                  ? "Update CRM draft"
                  : "Add services → CRM draft"}
              </p>
              <Button
                type="button"
                size="sm"
                disabled={invoiceOpening}
                onClick={() => onCreateInvoice(request)}
              >
                {invoiceOpening ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileText className="mr-1.5 h-3.5 w-3.5" />
                )}
                {String(request.invoiceStatus || "").trim().toLowerCase() === "crm_draft" ||
                request.crmExternalInvoiceId
                  ? "Update CRM draft"
                  : "Add services → CRM"}
              </Button>
            </div>
          ) : null}
          {readOnly && (
            <div className="rounded-lg border bg-muted/30 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs uppercase text-muted-foreground">Status</span>
                <Badge variant="outline" className="capitalize">
                  {request.status}
                </Badge>
              </div>
              {request.status === "confirmed" && (
                <div className="mt-2 grid gap-1 text-sm">
                  {request.confirmedAt && (
                    <p>
                      <span className="text-muted-foreground">Confirmed:</span>{" "}
                      {formatDate(request.confirmedAt)}
                    </p>
                  )}
                  {(request as any).adminRemarks && (
                    <p>
                      <span className="text-muted-foreground">Admin remarks:</span>{" "}
                      <span className="whitespace-pre-wrap break-words">{(request as any).adminRemarks}</span>
                    </p>
                  )}
                </div>
              )}
              {request.status === "rejected" && (
                <div className="mt-2">
                  <p className="text-muted-foreground text-xs uppercase">Rejection reason</p>
                  <p className="mt-1 whitespace-pre-wrap break-words">
                    {request.rejectionReason || "—"}
                  </p>
                  {request.rejectedAt && (
                    <p className="mt-1 text-muted-foreground">
                      Rejected: {formatDate(request.rejectedAt)}
                    </p>
                  )}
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

          {/* Request Details */}
          <div className="grid gap-4 py-4">
            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              <div className="min-w-0">
                <label className="text-sm font-medium">Requested Date</label>
                <p className="break-words text-sm font-medium">{formatDate(request.requestedAt)}</p>
              </div>
              <div className="min-w-0">
                <label className="text-sm font-medium">Ship Date</label>
                <p className="break-words text-sm font-medium">{formatDate(request.date)}</p>
              </div>
            </div>
            {request.shipmentPreference && (
              <div>
                <label className="text-sm font-medium">Shipment Preference</label>
                <p className="text-sm font-medium">
                  {formatShipmentPreferenceLabel(request.shipmentPreference)}
                </p>
              </div>
            )}
            {request.remarks && (
              <div>
                <label className="text-sm font-medium">Remarks</label>
                <p className="text-sm font-medium">{request.remarks}</p>
              </div>
            )}
            {/* Show Custom Dimensions if productType is Custom */}
            {request.productType === "Custom" && request.customDimensions && (
              <div>
                <label className="text-sm font-medium">Custom Dimensions</label>
                <div className="mt-1 p-3 bg-blue-50 border border-blue-200 rounded-lg">
                  <p className="text-sm whitespace-pre-wrap">{request.customDimensions}</p>
                </div>
              </div>
            )}
            {(() => {
              // Debug: Log labelUrl to console
              console.log('Label URL for request:', request.id, request.labelUrl, typeof request.labelUrl);
              const hasLabel = request.labelUrl && typeof request.labelUrl === 'string' && request.labelUrl.trim() !== "";
              
              // Helper function to get proper view URL (for viewing, not downloading)
              const getViewUrl = (url: string): string => {
                // If it's a Google Drive link, use preview URL for PDFs or view URL for images
                if (url.includes('drive.google.com/file/d/')) {
                  const fileIdMatch = url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
                  if (fileIdMatch && fileIdMatch[1]) {
                    const fileId = fileIdMatch[1];
                    const isPDF = url.toLowerCase().includes('.pdf') || url.toLowerCase().includes('pdf');
                    // Use preview for PDFs (opens in Google Drive viewer), view for images
                    return isPDF 
                      ? `https://drive.google.com/file/d/${fileId}/preview`
                      : `https://drive.google.com/file/d/${fileId}/view`;
                  }
                }
                // For direct URLs (PDFs or images), return as is - browser will handle viewing
                return url;
              };

              // Support single URL or comma-separated multiple label URLs
              const labelUrls = String(request.labelUrl ?? "")
                .split(",")
                .map((u) => u.trim())
                .filter(Boolean);
              const handleView = (url?: string) => {
                const toOpen = url ?? labelUrls[0];
                if (!toOpen) return;
                window.open(getViewUrl(toOpen), "_blank", "noopener,noreferrer");
              };

              return hasLabel ? (
              <div>
                <label className="text-sm font-medium mb-2 block">Shipping Label{labelUrls.length > 1 ? "s" : ""}</label>
                <div className="border rounded-lg p-4">
                  <div className="flex items-center gap-3">
                    <FileText className="h-8 w-8 text-muted-foreground flex-shrink-0" />
                    <div className="flex-1">
                      <p className="text-sm font-medium mb-1">
                        {String(request.labelUrl).trim().includes("drive.google.com")
                          ? "Label(s) stored in Google Drive"
                          : "Shipping Label(s)"}
                      </p>
                      <div className="flex flex-wrap gap-2 mt-2">
                        {labelUrls.map((url, idx) => (
                          <Button
                            key={idx}
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handleView(url)}
                            className="flex items-center gap-2"
                          >
                            <Eye className="h-4 w-4" />
                            {labelUrls.length > 1 ? `View ${idx + 1}` : "View"}
                          </Button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div>
                <label className="text-sm font-medium mb-2 block">Shipping Label</label>
                <div className="border rounded-lg p-2 bg-gray-50">
                  <div className="flex items-center gap-2 p-4">
                    <FileText className="h-8 w-8 text-muted-foreground" />
                    <div>
                      <p className="text-sm font-medium text-muted-foreground">No label uploaded</p>
                      <p className="text-xs text-muted-foreground">This shipment request does not have a shipping label.</p>
                    </div>
                  </div>
                </div>
              </div>
            );
            })()}
          </div>

          {/* Shipment Items */}
          <div>
            <label className="text-sm font-medium mb-2 block">Products to Ship</label>
            {canChooseWaveLines ? (
              <p className="mb-3 text-xs text-muted-foreground">
                Mark each remaining product Ship now or Hold for later. You can split a held group again on the next wave.
              </p>
            ) : null}
            {outboundHasHeldLines(request as unknown as Record<string, unknown>) || heldLineIndexes.length > 0 ? (
              <div className="mb-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950">
                {heldLineIndexes.length} product(s) held for later.
                {confirmedUndispatched
                  ? " Complete pick & pack ships the held products. Mark Hold for later on any product that should keep waiting."
                  : " Confirm will send only the products marked Ship now."}
              </div>
            ) : null}
            {canChooseWaveLines && confirmedUndispatched && remainingOpenLines.length > 0 ? (
              <div className="mb-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={releasingHeld}
                  onClick={() => {
                    if (!clientUserId || !requestId) return;
                    const shipNowCount = (request.shipments || []).filter((shipment: any, index: number) => {
                      if (!outboundLineIsOpenRemaining(shipment as Record<string, unknown>)) return false;
                      return !heldLineIndexes.includes(index);
                    }).length;
                    if (shipNowCount < 1) {
                      toast({
                        title: "Ship at least one product",
                        description: "Mark at least one remaining product as Ship now.",
                        variant: "destructive",
                      });
                      return;
                    }
                    setReleasingHeld(true);
                    void fulfillHeldOutboundLines({
                      clientUserId,
                      shipmentRequestId: requestId,
                      heldLineIndexes,
                    })
                      .then(() => {
                        toast({
                          title: "Next shipment ready",
                          description: "Pick, pack, and dispatch the products marked Ship now. Held products stay on this request.",
                        });
                        onRequestCorrected?.();
                      })
                      .catch((e) => {
                        toast({
                          title: "Could not start the next shipment",
                          description: e instanceof Error ? e.message : "Unknown error",
                          variant: "destructive",
                        });
                      })
                      .finally(() => setReleasingHeld(false));
                  }}
                >
                  {releasingHeld ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : null}
                  Ship selected products
                </Button>
              </div>
            ) : null}
            {request.shipmentType === "product" || !request.shipmentType ? (
              <div className="mb-3">
                <BoxSuggestionCard
                  lines={request.shipments.flatMap((shipment: any, index: number) => {
                    if (shipment.warehouseLineRemoved || shipment.warehouseLineShipped) {
                      return [];
                    }
                    const product = inventory.find((item) => item.id === shipment.productId);
                    const effectivePackOf = isCustomProduct
                      ? (customProductPricing[index]?.packOf || shipment.packOf || 1)
                      : shipment.packOf || 1;
                    return [{
                      productId: shipment.productId,
                      productName: product?.productName,
                      sku: product?.sku,
                      quantity: (shipment.quantity || 0) * (effectivePackOf || 1),
                      measurements: readProductUnitMeasurements(
                        product as unknown as Record<string, unknown> | undefined
                      ),
                    }];
                  })}
                />
              </div>
            ) : null}
            <div className="space-y-4 rounded-lg border p-3 sm:p-4">
              {showInlineProductCorrect ? (
                <div className="space-y-1 border-b pb-1">
                  <label className="text-xs font-medium text-muted-foreground">
                    Correction reason (optional)
                  </label>
                  <Textarea
                    placeholder="Optional note — defaults to “Admin correction”"
                    value={lineCorrectReason}
                    onChange={(e) => setLineCorrectReason(e.target.value)}
                    className="min-h-[56px] text-xs"
                    disabled={lineCorrectSaving || addSaving}
                  />
                </div>
              ) : null}
              {request.shipments.map((shipment: any, index: number) => {
                if (shipment.warehouseLineRemoved) return null;
                const product =
                  inventory.find(item => item.id === shipment.productId) ||
                  findInventoryItemForPrepLine(inventory, shipment as Record<string, unknown>) ||
                  (findInventoryItemForPrepLine(
                    firestorePrepcorexInventory,
                    shipment as Record<string, unknown>
                  ) as InventoryItem | undefined);
                const isPrepLine =
                  !product &&
                  (Boolean(String(shipment.sourceInventoryRequestId ?? "").trim()) ||
                    String(shipment.productId ?? "").startsWith("prep:"));
                const effectivePackOf = isCustomProduct
                  ? (customProductPricing[index]?.packOf || shipment.packOf || 1)
                  : shipment.packOf;
                const totalUnits = shipment.quantity * effectivePackOf;
                // After create-time reservation, on-hand qty is already reduced — this request still has enough.
                const hasEnoughStock = alreadyReservedAtCreate
                  ? true
                  : product
                    ? product.quantity >= totalUnits
                    : false;
                const locationBreakdown = getLocationBreakdownForProduct(product);
                
                // Client-selected keys (for labels) + admin-editable per-line keys
                const clientSelectedServices = serviceKeysFromShipmentLine(shipment);
                const shipmentSelectedServices =
                  activeServiceKeysByIndex[index] || clientSelectedServices;

                const catalogName = (key: string) =>
                  customServiceNames[key] ||
                  serviceCatalog.find((r) => r.key === key)?.name ||
                  key;
                const catalogRow = (key: string) => serviceCatalog.find((r) => r.key === key);
                const clientQtyHint = (key: string) => {
                  const lineQtyMap =
                    shipment.additionalServiceQuantities &&
                    typeof shipment.additionalServiceQuantities === "object"
                      ? (shipment.additionalServiceQuantities as Record<string, number>)
                      : {};
                  const lineQ = positiveServiceQty(lineQtyMap[key]);
                  if (lineQ > 0) return lineQ;
                  if (!hasPerShipmentServices) {
                    const requestQtyMap =
                      (request as any).additionalServiceQuantities &&
                      typeof (request as any).additionalServiceQuantities === "object"
                        ? ((request as any).additionalServiceQuantities as Record<string, number>)
                        : {};
                    const reqQ = positiveServiceQty(requestQtyMap[key]);
                    if (reqQ > 0) return reqQ;
                  }
                  if (key === "bubbleWrap") return positiveServiceQty((request as any).bubbleWrapFeet);
                  if (key === "stickerRemoval")
                    return positiveServiceQty((request as any).stickerRemovalItems);
                  if (key === "warningLabels") return positiveServiceQty((request as any).warningLabels);
                  return 0;
                };

                // Always allow per-line add/edit; whole-request block is rendered once below.
                const showServicesEditor = !readOnly || request.status === "confirmed";

                const quantities = perShipmentQuantities[index] || emptyPerShipmentQty();
                const shipmentTotal = (() => {
                      const keys = shipmentSelectedServices;
                      const filtered: PerShipmentAdditionalQty = {
                        bubbleWrapFeet: keys.includes("bubbleWrap")
                          ? quantities.bubbleWrapFeet || 0
                          : 0,
                        stickerRemovalItems: keys.includes("stickerRemoval")
                          ? quantities.stickerRemovalItems || 0
                          : 0,
                        warningLabels: keys.includes("warningLabels")
                          ? quantities.warningLabels || 0
                          : 0,
                        extra: {},
                      };
                      keys.forEach((k) => {
                        if (isLegacyAdditionalServiceKey(k)) return;
                        filtered.extra[k] = Number(quantities.extra?.[k]) || 0;
                      });
                      return subtotalAdditionalForLine(filtered, effectiveServiceUnitPrice);
                    })();

                // Calculate unit price and packOfPrice from pricing rules
                let unitPrice = shipment.unitPrice || 0; // Fallback to stored value
                let packOfPrice = 0;
                
                if (readOnly) {
                  const adminPricing = request.adminCustomProductPricing?.[index];
                  if (adminPricing) {
                    unitPrice = adminPricing.unitPrice || 0;
                    packOfPrice = adminPricing.packOfPrice || 0;
                  } else {
                    unitPrice = shipment.unitPrice || 0;
                    packOfPrice = 0;
                  }
                } else if (request.shipmentType === "box" && boxForwardingPricing && boxForwardingPricing.length > 0) {
                  const storedUnitPrice = Number(shipment.unitPrice);
                  if (Number.isFinite(storedUnitPrice) && storedUnitPrice > 0) {
                    unitPrice = storedUnitPrice;
                  } else {
                  // Get the most recent box forwarding pricing
                  const latestBoxPricing = [...boxForwardingPricing].sort((a, b) => {
                    const aUpdated = typeof a.updatedAt === 'string' 
                      ? new Date(a.updatedAt).getTime() 
                      : (a.updatedAt as any)?.seconds ? (a.updatedAt as any).seconds * 1000 : 0;
                    const bUpdated = typeof b.updatedAt === 'string' 
                      ? new Date(b.updatedAt).getTime() 
                      : (b.updatedAt as any)?.seconds ? (b.updatedAt as any).seconds * 1000 : 0;
                    return bUpdated - aUpdated;
                  })[0];
                  if (latestBoxPricing) {
                    unitPrice = latestBoxPricing.price;
                  }
                  }
                } else if (request.shipmentType === "pallet") {
                  const palletSubType = request.palletSubType;
                  if (palletSubType === "forwarding" && palletForwardingPricing && palletForwardingPricing.length > 0) {
                    const storedUnitPrice = Number(shipment.unitPrice);
                    if (Number.isFinite(storedUnitPrice) && storedUnitPrice > 0) {
                      unitPrice = storedUnitPrice;
                    } else {
                    // Get the most recent pallet forwarding pricing
                    const latestPalletForwarding = [...palletForwardingPricing].sort((a, b) => {
                      const aUpdated = typeof a.updatedAt === 'string' 
                        ? new Date(a.updatedAt).getTime() 
                        : (a.updatedAt as any)?.seconds ? (a.updatedAt as any).seconds * 1000 : 0;
                      const bUpdated = typeof b.updatedAt === 'string' 
                        ? new Date(b.updatedAt).getTime() 
                        : (b.updatedAt as any)?.seconds ? (b.updatedAt as any).seconds * 1000 : 0;
                      return bUpdated - aUpdated;
                    })[0];
                    if (latestPalletForwarding) {
                      unitPrice = latestPalletForwarding.price;
                    }
                    }
                  }
                } else if (String(request.shipmentType || "").toLowerCase() === "product" && request.service && request.productType && pricingRules && pricingRules.length > 0) {
                  // For custom products, use admin-set pricing if available
                  if (String(request.productType || "").toLowerCase() === "custom") {
                    const customPricing = customProductPricing[index];
                    if (customPricing) {
                      unitPrice = customPricing.unitPrice || 0;
                      packOfPrice = customPricing.packOfPrice || 0;
                    } else {
                      // Fallback to stored value
                      unitPrice = shipment.unitPrice || 0;
                      packOfPrice = 0;
                    }
                  } else {
                    const storedUnitPrice = Number(shipment.unitPrice);
                    if (Number.isFinite(storedUnitPrice) && storedUnitPrice > 0) {
                      unitPrice = storedUnitPrice;
                      packOfPrice = 0;
                  } else {
                    const calculatedPrice = calculatePrepUnitPrice(
                      pricingRules,
                      request.service,
                      request.productType,
                        shipment.quantity
                    );
                    if (calculatedPrice) {
                      unitPrice = calculatedPrice.rate || shipment.unitPrice || 0;
                        packOfPrice = 0;
                      }
                    }
                  }
                }

                // Pallet Existing Inventory is priced manually by admin at approval time
                if (!readOnly && isPalletExistingInventory) {
                  unitPrice = palletExistingUnitPrice[index] ?? shipment.unitPrice ?? 0;
                }
                
                // Calculate pricing breakdown
                // Formula: (Unit Price x Quantity) + fixed pack add-on.
                const isCustom = String(request.productType || "").toLowerCase() === "custom";
                const baseTotal = isCustom ? unitPrice * shipment.quantity : unitPrice * shipment.quantity; // unitPrice is per-box
                const packCharge = isCustom ? packOfPrice : 0;
                // Always recalculate total - don't use stored shipment.totalPrice as it may be incorrect
                const productTotal = baseTotal + packCharge;

                return (
                  <div
                    key={index}
                    className={`space-y-3 border-b pb-4 last:border-b-0 last:pb-0 ${
                      shipment.warehouseLineShipped
                        ? "rounded-md border border-emerald-200 bg-emerald-50 px-3 pt-3 dark:border-emerald-900 dark:bg-emerald-950/40"
                        : ""
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-base font-medium">{product?.productName || "Unknown Product"}</p>
                        {heldLineIndexes.includes(index) ? (
                          <Badge className="mt-1 border-amber-300 bg-amber-100 text-amber-950 hover:bg-amber-100">Held for later</Badge>
                        ) : null}
                        {shipment.warehouseLineShipped ? (
                          <Badge className="mt-1 ml-1 border-transparent bg-emerald-600 text-white hover:bg-emerald-600">Shipped</Badge>
                        ) : null}
                        
                        {/* Product Details */}
                        <div className="mt-2 space-y-1">
                          <div className="grid grid-cols-1 gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
                            <div>
                              <span className="text-muted-foreground">Product Type:</span>
                              <span className="ml-1 font-medium">{request.productType || "N/A"}</span>
                            </div>
                            <div>
                              <span className="text-muted-foreground">Service:</span>
                              <span className="ml-1 font-medium">{request.service || "N/A"}</span>
                            </div>
                            {((product as any)?.dimension || (product as any)?.dimensions) && (
                              <div>
                                <span className="text-muted-foreground">Dimension:</span>
                                <span className="ml-1 font-medium">{(product as any).dimension || (product as any).dimensions}</span>
                              </div>
                            )}
                            {request.productType === "Custom" && request.customDimensions && (
                              <div className="col-span-2">
                                <span className="text-muted-foreground">Custom Dimensions:</span>
                                <div className="mt-1 p-2 bg-blue-50 border border-blue-200 rounded text-xs">
                                  <p className="whitespace-pre-wrap font-medium">{request.customDimensions}</p>
                                </div>
                              </div>
                            )}
                            <div>
                              <span className="text-muted-foreground">Total Quantity (Quantity x Packs):</span>
                              <span className="ml-1 font-medium">{shipment.quantity} × {shipment.packOf} = {totalUnits} units</span>
                            </div>
                            {(() => {
                              const lotRows = lotRowsFromShipment(
                                shipment as unknown as Record<string, unknown>
                              );
                              const rotation = String(
                                (shipment as { stockRotationPolicy?: string }).stockRotationPolicy ||
                                  (shipment as { stockRotationPolicyApplied?: string })
                                    .stockRotationPolicyApplied ||
                                  ""
                              )
                                .trim()
                                .toUpperCase();
                              if (lotRows.length === 0) return null;
                              return (
                                <div className="col-span-1 mt-2 rounded-md border border-amber-200 bg-amber-50/80 p-2 sm:col-span-2">
                                  <p className="text-xs font-semibold text-amber-950">
                                    Lots for this line
                                    {rotation ? (
                                      <span className="ml-1 font-normal text-amber-800/80">
                                        ({rotation})
                                      </span>
                                    ) : null}
                                  </p>
                                  <ul className="mt-1 space-y-0.5 text-xs text-amber-950">
                                    {lotRows.map((row) => (
                                      <li key={`${row.expiry}-${row.lot || ""}`}>
                                        <span className="font-medium">{row.quantity} units</span>
                                        {" from "}
                                        <span className="font-medium">{row.expiryLabel}</span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              );
                            })()}
                          </div>
                        </div>

                        {/* Pricing Breakdown - Editable for Custom Products / Manual for Pallet Existing Inventory */}
                        {isCustomProduct && !readOnly ? (
                          <div className="mt-3 p-3 bg-yellow-50 border border-yellow-200 rounded-lg space-y-3">
                            <div className="text-xs font-medium text-yellow-800 mb-2">
                              Custom Product - Set Pricing:
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                              <div className="space-y-1">
                                <label className="text-xs text-muted-foreground">Unit Price ($)</label>
                                <Input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={customProductPricing[index]?.unitPrice || 0}
                                  onChange={(e) => {
                                    setCustomProductPricing(prev => ({
                                      ...prev,
                                      [index]: {
                                        ...prev[index] || { unitPrice: 0, packOf: shipment.packOf || 1 },
                                        unitPrice: parseFloat(e.target.value) || 0,
                                      }
                                    }));
                                  }}
                                />
                              </div>
                              <div className="space-y-1">
                                <label className="text-xs text-muted-foreground">Pack Of</label>
                                <Input
                                  type="number"
                                  min="1"
                                  step="1"
                                  value={customProductPricing[index]?.packOf || shipment.packOf || 1}
                                  onChange={(e) => {
                                    setCustomProductPricing(prev => ({
                                      ...prev,
                                      [index]: {
                                        ...prev[index] || { unitPrice: shipment.unitPrice || 0, packOf: shipment.packOf || 1 },
                                        packOf: parseInt(e.target.value) || 1,
                                      }
                                    }));
                                  }}
                                />
                              </div>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                              <div className="space-y-1">
                                <label className="text-xs text-muted-foreground">Pack Of Price ($)</label>
                                <Input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={customProductPricing[index]?.packOfPrice || 0}
                                  onChange={(e) => {
                                    setCustomProductPricing(prev => ({
                                      ...prev,
                                      [index]: {
                                        ...prev[index] || { unitPrice: shipment.unitPrice || 0, packOf: shipment.packOf || 1, packOfPrice: 0 },
                                        packOfPrice: parseFloat(e.target.value) || 0,
                                      }
                                    }));
                                  }}
                                />
                              </div>
                              <div />
                            </div>
                            <div className="text-xs text-muted-foreground">
                              Total units: {shipment.quantity} × {(customProductPricing[index]?.packOf || shipment.packOf || 1)} = {shipment.quantity * (customProductPricing[index]?.packOf || shipment.packOf || 1)}
                            </div>
                            <div className="flex justify-between text-sm font-semibold border-t pt-2 mt-2">
                              <span>Total:</span>
                              <span>${productTotal.toFixed(2)}</span>
                            </div>
                          </div>
                        ) : isPalletExistingInventory && !readOnly ? (
                          <div className="mt-3 p-3 bg-blue-50 border border-blue-200 rounded-lg space-y-3">
                            <div className="text-xs font-medium text-blue-800 mb-2">
                              Pallet Existing Inventory - Set Pricing (manual):
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                              <div className="space-y-1">
                                <label className="text-xs text-muted-foreground">Unit Price ($) per pallet</label>
                                <Input
                                  type="number"
                                  min="0"
                                  step="0.01"
                                  value={palletExistingUnitPrice[index] ?? shipment.unitPrice ?? 0}
                                  onChange={(e) => {
                                    const v = parseFloat(e.target.value);
                                    setPalletExistingUnitPrice((prev) => ({
                                      ...prev,
                                      [index]: Number.isFinite(v) ? v : 0,
                                    }));
                                  }}
                                />
                              </div>
                              <div className="space-y-1">
                                <label className="text-xs text-muted-foreground">Total</label>
                                <Input
                                  readOnly
                                  value={`$${( (palletExistingUnitPrice[index] ?? shipment.unitPrice ?? 0) * shipment.quantity ).toFixed(2)}`}
                                />
                              </div>
                            </div>
                            <div className="text-xs text-muted-foreground">
                              Total: (Unit Price × Quantity) = ${(palletExistingUnitPrice[index] ?? shipment.unitPrice ?? 0).toFixed(2)} × {shipment.quantity}
                            </div>
                          </div>
                        ) : (
                          <div className="mt-3 p-3 bg-muted/50 rounded-lg space-y-1">
                            <div className="flex justify-between text-xs">
                              <span className="text-muted-foreground">Unit Price:</span>
                              <span className="font-medium">${unitPrice.toFixed(2)} × {shipment.quantity}</span>
                            </div>
                            {packOfPrice > 0 && shipment.packOf > 1 && (
                              <div className="flex justify-between text-xs">
                                <span className="text-muted-foreground">Pack Of Price:</span>
                                <span className="font-medium">${packOfPrice.toFixed(2)} (fixed add-on)</span>
                              </div>
                            )}
                            <div className="flex justify-between text-sm font-semibold border-t pt-1 mt-1">
                              <span>Total:</span>
                              <span>${productTotal.toFixed(2)}</span>
                            </div>
                          </div>
                        )}
                      </div>
                      <div className="text-right ml-4">
                        {!readOnly && product ? (
                          <>
                            <p className="text-sm">
                              {alreadyReservedAtCreate ? "Remaining stock" : "Stock"}:{" "}
                              {product.quantity}
                            </p>
                            {alreadyReservedAtCreate ? (
                              <p className="text-[11px] text-muted-foreground">
                                {totalUnits} reserved for this request
                              </p>
                            ) : null}
                            {(() => {
                              const lotRows = lotRowsFromShipment(
                                shipment as unknown as Record<string, unknown>
                              );
                              if (lotRows.length === 0) return null;
                              return (
                                <div className="mt-2 max-w-[220px] text-left text-[11px] leading-snug">
                                  <p className="font-medium text-amber-900">Pick from lots</p>
                                  <ul className="mt-0.5 space-y-0.5 text-muted-foreground">
                                    {lotRows.map((row) => (
                                      <li key={`side-${row.expiry}-${row.lot || ""}`}>
                                        {row.quantity} · {row.expiryLabel}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              );
                            })()}
                            {hasEnoughStock ? (
                              <Badge
                                variant="default"
                                className={
                                  alreadyReservedAtCreate
                                    ? "mt-1 bg-emerald-600 hover:bg-emerald-600"
                                    : "mt-1"
                                }
                              >
                                {alreadyReservedAtCreate ? "Reserved" : "Available"}
                              </Badge>
                            ) : (
                              <Badge variant="destructive" className="mt-1">Insufficient</Badge>
                            )}
                            {locationBreakdown.length > 1 && (
                              <div className="mt-2 text-left">
                                <p className="text-xs font-medium text-muted-foreground">Ship From Location</p>
                                <Select
                                  value={shipFromLocationByIndex[index] || ""}
                                  onValueChange={(value) =>
                                    setShipFromLocationByIndex((prev) => ({ ...prev, [index]: value }))
                                  }
                                >
                                  <SelectTrigger className="mt-1 h-8 text-xs">
                                    <SelectValue placeholder="Select source location" />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {locationBreakdown.map((entry) => (
                                      <SelectItem key={`ship-from-${index}-${entry.locationId}`} value={entry.locationId}>
                                        {prettyLocationLabel(entry.locationId)} ({entry.qty})
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              </div>
                            )}
                            {locationBreakdown.length > 0 && (
                              <div className="mt-2 text-left">
                                <p className="text-xs font-medium text-muted-foreground">Stock by Location</p>
                                <div className="mt-1 space-y-0.5">
                                  {locationBreakdown.map((entry) => (
                                    <p key={entry.locationId} className="text-xs text-muted-foreground">
                                      {prettyLocationLabel(entry.locationId)}: {entry.qty}
                                    </p>
                                  ))}
                                </div>
                              </div>
                            )}
                          </>
                        ) : readOnly && !product ? (
                          <Badge variant="destructive">Not Found</Badge>
                        ) : null}
                      </div>
                    </div>
                    
                    {/* Additional services: show client picks with qty; admin can add/edit/remove at confirm and after. */}
                    {showServicesEditor ? (
                      <div className="space-y-3 rounded-2xl border border-slate-200/80 bg-gradient-to-br from-white to-slate-50/80 p-3.5 shadow-sm dark:border-slate-800 dark:from-slate-950/60 dark:to-slate-900/40">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                            Additional services for this product
                          </label>
                          {clientSelectedServices.length > 0 ? (
                            <span className="text-xs text-muted-foreground text-right">
                              Client selected:{" "}
                              {clientSelectedServices
                                .map((k) => {
                                  const q = clientQtyHint(k);
                                  return q > 0 ? `${catalogName(k)} × ${q}` : catalogName(k);
                                })
                                .join(", ")}
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              No client services — admin can add
                            </span>
                          )}
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
                          {shipmentSelectedServices.map((serviceKey: string) => {
                            const row = catalogRow(serviceKey);
                            const unit = unitPriceForServiceKey(serviceKey, serviceCatalog);
                            const clientSelected = clientSelectedServices.includes(serviceKey);
                            const removeService = () => {
                              setActiveServiceKeysByIndex((prev) => ({
                                ...prev,
                                [index]: (prev[index] || []).filter((k) => k !== serviceKey),
                              }));
                              setPerShipmentQuantities((prev) => {
                                const cur = prev[index] || emptyPerShipmentQty();
                                const extra = { ...(cur.extra || {}) };
                                delete extra[serviceKey];
                                return {
                                  ...prev,
                                  [index]: {
                                    bubbleWrapFeet:
                                      serviceKey === "bubbleWrap" ? 0 : cur.bubbleWrapFeet,
                                    stickerRemovalItems:
                                      serviceKey === "stickerRemoval" ? 0 : cur.stickerRemovalItems,
                                    warningLabels:
                                      serviceKey === "warningLabels" ? 0 : cur.warningLabels,
                                    extra,
                                  },
                                };
                              });
                            };

                            const qtyInput = (
                              value: number,
                              onChange: (v: number) => void,
                              label: string
                            ) => (
                              <div key={serviceKey} className="space-y-1 rounded-md border bg-background/60 p-2">
                                <div className="flex items-start justify-between gap-2">
                                  <label className="text-xs text-muted-foreground">{label}</label>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 px-1.5 text-xs text-destructive"
                                    onClick={removeService}
                                    title="Remove service"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </Button>
                                </div>
                                {clientSelected ? (
                                  <p className="text-[10px] text-primary">
                                    Client requested
                                    {clientQtyHint(serviceKey) > 0
                                      ? ` × ${clientQtyHint(serviceKey)}`
                                      : ""}
                                  </p>
                                ) : null}
                                <div className="grid grid-cols-2 gap-2">
                                  <div className="space-y-0.5">
                                    <label className="text-[10px] text-muted-foreground">Qty</label>
                                    <Input
                                      type="number"
                                      min={0}
                                      value={value}
                                      onChange={(e) =>
                                        onChange(parseInt(e.target.value, 10) || 0)
                                      }
                                    />
                                  </div>
                                  <div className="space-y-0.5">
                                    <label className="text-[10px] text-muted-foreground">
                                      Unit price ($)
                                    </label>
                                    <Input
                                      type="number"
                                      min={0}
                                      step="0.01"
                                      value={effectiveServiceUnitPrice(serviceKey)}
                                      onChange={(e) =>
                                        setServiceUnitPrice(
                                          serviceKey,
                                          parseFloat(e.target.value)
                                        )
                                      }
                                    />
                                  </div>
                                </div>
                                <p className="text-[10px] text-muted-foreground">
                                  Catalog ${unit.toFixed(2)}
                                  {row?.description ? ` · ${row.description}` : ""}
                                  {" · "}
                                  Line $
                                  {(
                                    (Number(value) || 0) *
                                    effectiveServiceUnitPrice(serviceKey)
                                  ).toFixed(2)}
                                </p>
                              </div>
                            );

                            if (serviceKey === "bubbleWrap") {
                              return qtyInput(
                                quantities.bubbleWrapFeet,
                                (v) => {
                                  setPerShipmentQuantities((prev) => ({
                                    ...prev,
                                    [index]: {
                                      ...(prev[index] || emptyPerShipmentQty()),
                                      bubbleWrapFeet: v,
                                    },
                                  }));
                                },
                                "Bubble Wrap (feet)"
                              );
                            }
                            if (serviceKey === "stickerRemoval") {
                              return qtyInput(
                                quantities.stickerRemovalItems,
                                (v) => {
                                  setPerShipmentQuantities((prev) => ({
                                    ...prev,
                                    [index]: {
                                      ...(prev[index] || emptyPerShipmentQty()),
                                      stickerRemovalItems: v,
                                    },
                                  }));
                                },
                                "Sticker Removal (items)"
                              );
                            }
                            if (serviceKey === "warningLabels") {
                              return qtyInput(
                                quantities.warningLabels,
                                (v) => {
                                  setPerShipmentQuantities((prev) => ({
                                    ...prev,
                                    [index]: {
                                      ...(prev[index] || emptyPerShipmentQty()),
                                      warningLabels: v,
                                    },
                                  }));
                                },
                                "Warning Labels (count)"
                              );
                            }

                            return qtyInput(
                              quantities.extra[serviceKey] ?? 0,
                              (v) => {
                                setPerShipmentQuantities((prev) => ({
                                  ...prev,
                                  [index]: {
                                    ...(prev[index] || emptyPerShipmentQty()),
                                    extra: {
                                      ...(prev[index]?.extra || {}),
                                      [serviceKey]: v,
                                    },
                                  },
                                }));
                              },
                              `${customServiceNames[serviceKey] || row?.name || serviceKey} (qty)`
                            );
                          })}
                        </div>
                        <div className="flex flex-wrap items-end gap-2 border-t pt-2">
                          <div className="min-w-[160px] flex-1 space-y-1">
                            <label className="text-xs text-muted-foreground">
                              Add service (pricing or my catalog)
                            </label>
                            <Select
                              value={addServiceKeyByIndex[index] || ""}
                              onValueChange={(v) => {
                                setAddServiceKeyByIndex((prev) => ({ ...prev, [index]: v }));
                              }}
                            >
                              <SelectTrigger className="h-8">
                                <SelectValue placeholder="Choose from catalog" />
                              </SelectTrigger>
                              <SelectContent>
                                {serviceCatalog
                                  .filter((svc) => !shipmentSelectedServices.includes(svc.key))
                                  .map((svc) => (
                                    <SelectItem key={svc.key} value={svc.key}>
                                      {svc.name} · ${Number(svc.price || 0).toFixed(2)}
                                    </SelectItem>
                                  ))}
                                {myCatalog
                                  .filter((row) => !shipmentSelectedServices.includes(`mycat_${row.id}`))
                                  .map((row) => (
                                    <SelectItem key={`mycat_${row.id}`} value={`mycat_${row.id}`}>
                                      My catalog: {row.label} · ${Number(row.unitPrice || 0).toFixed(2)}
                                    </SelectItem>
                                  ))}
                              </SelectContent>
                            </Select>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8"
                            onClick={() => {
                              const key = addServiceKeyByIndex[index];
                              if (!key) return;
                              if (key.startsWith("mycat_")) {
                                const catId = key.slice("mycat_".length);
                                const row = myCatalog.find((r) => r.id === catId);
                                if (row) {
                                  setCustomServiceNames((prev) => ({
                                    ...prev,
                                    [key]: row.label || row.description || key,
                                  }));
                                  setAdminServiceUnitPrices((prev) => ({
                                    ...prev,
                                    [key]: Number(row.unitPrice) || 0,
                                  }));
                                }
                              } else {
                                setAdminServiceUnitPrices((prev) => {
                                  if (prev[key] != null && Number.isFinite(prev[key])) return prev;
                                  return {
                                    ...prev,
                                    [key]: unitPriceForServiceKey(key, serviceCatalog),
                                  };
                                });
                              }
                              setActiveServiceKeysByIndex((prev) => ({
                                ...prev,
                                [index]: Array.from(new Set([...(prev[index] || []), key])),
                              }));
                              setPerShipmentQuantities((prev) => {
                                const cur = prev[index] || emptyPerShipmentQty();
                                const myQty =
                                  key.startsWith("mycat_")
                                    ? Math.max(
                                        1,
                                        Number(myCatalog.find((r) => r.id === key.slice(6))?.quantity) || 1
                                      )
                                    : 1;
                                if (key === "bubbleWrap") {
                                  return {
                                    ...prev,
                                    [index]: { ...cur, bubbleWrapFeet: Math.max(1, cur.bubbleWrapFeet || 0) },
                                  };
                                }
                                if (key === "stickerRemoval") {
                                  return {
                                    ...prev,
                                    [index]: {
                                      ...cur,
                                      stickerRemovalItems: Math.max(1, cur.stickerRemovalItems || 0),
                                    },
                                  };
                                }
                                if (key === "warningLabels") {
                                  return {
                                    ...prev,
                                    [index]: {
                                      ...cur,
                                      warningLabels: Math.max(1, cur.warningLabels || 0),
                                    },
                                  };
                                }
                                return {
                                  ...prev,
                                  [index]: {
                                    ...cur,
                                    extra: {
                                      ...(cur.extra || {}),
                                      [key]: Math.max(myQty, Number(cur.extra?.[key]) || 0),
                                    },
                                  },
                                };
                              });
                              setAddServiceKeyByIndex((prev) => ({ ...prev, [index]: "" }));
                            }}
                          >
                            <Plus className="mr-1 h-3.5 w-3.5" />
                            Add
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            className="h-8"
                            title="Service not listed? Save a new My catalog entry and add it here"
                            onClick={() => openNewCatalogEntry({ scope: "line", index })}
                          >
                            <BookmarkPlus className="mr-1 h-3.5 w-3.5" />
                            New catalog
                          </Button>
                        </div>
                        {shipmentTotal > 0 && (
                          <div className="flex items-center justify-between text-xs font-semibold border-t pt-2">
                            <span>Subtotal for this product</span>
                            <span>${shipmentTotal.toFixed(2)}</span>
                          </div>
                        )}
                      </div>
                    ) : null}
                    {canChooseWaveLines &&
                    !shipment.warehouseLineRemoved &&
                    !shipment.warehouseLineShipped ? (
                      <div className="mt-2">
                        <Button
                          type="button"
                          size="sm"
                          variant={heldLineIndexes.includes(index) ? "default" : "outline"}
                          onClick={() =>
                            setHeldLineIndexes((prev) =>
                              prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index]
                            )
                          }
                        >
                          {heldLineIndexes.includes(index) ? "Ship now" : "Hold for later"}
                        </Button>
                      </div>
                    ) : null}
                    {showInlineProductCorrect && !isPrepLine ? (
                      <div className="mt-3 pt-3 border-t space-y-2">
                        {lineEditIndex === index ? (
                          <div className="flex flex-wrap items-end gap-2">
                            <div className="space-y-1">
                              <label className="text-xs text-muted-foreground">Qty</label>
                              <Input
                                type="number"
                                min={1}
                                className="h-8 w-24 text-xs"
                                value={lineEditQty}
                                onChange={(e) => setLineEditQty(e.target.value)}
                                disabled={lineCorrectSaving}
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-xs text-muted-foreground">Pack of</label>
                              <Input
                                type="number"
                                min={1}
                                className="h-8 w-24 text-xs"
                                value={lineEditPackOf}
                                onChange={(e) => setLineEditPackOf(e.target.value)}
                                disabled={lineCorrectSaving}
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-xs text-muted-foreground">Unit price ($)</label>
                              <Input
                                type="number"
                                min={0}
                                step="0.01"
                                className="h-8 w-28 text-xs"
                                value={lineEditUnitPrice}
                                onChange={(e) => setLineEditUnitPrice(e.target.value)}
                                disabled={lineCorrectSaving}
                              />
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              disabled={lineCorrectSaving}
                              onClick={() => void saveLineEdit(index, false)}
                            >
                              {lineCorrectSaving ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                "Save"
                              )}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={lineCorrectSaving}
                              onClick={cancelLineEdit}
                            >
                              Cancel
                            </Button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={lineCorrectSaving || addSaving}
                              onClick={() => startLineEdit(index, shipment)}
                            >
                              <Pencil className="h-3.5 w-3.5 mr-1" />
                              Edit qty / price
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="text-destructive"
                              disabled={lineCorrectSaving || addSaving}
                              onClick={() => void saveLineEdit(index, true)}
                            >
                              <Trash2 className="h-3.5 w-3.5 mr-1" />
                              Remove
                            </Button>
                          </div>
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {showInlineProductCorrect ? (
                <div className="rounded-md border border-dashed p-3 space-y-2 text-xs">
                  <p className="font-medium flex items-center gap-1.5 text-sm">
                    <Plus className="h-3.5 w-3.5" />
                    Add product
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    PrepCorex / manual inventory only ({prepcorexInventoryForAdd.length} products
                    {firestoreInventoryLoading ? ", loading…" : ""}). Marketplace listings are
                    hidden. Same product can be added again as another line/pack. Zero-qty stays listed
                    but disabled.
                  </p>
                  <div className="space-y-2">
                    <label className="text-xs text-muted-foreground">Product</label>
                    <Input
                      placeholder="Search by name or SKU…"
                      className="h-8 text-xs"
                      value={addProductQuery}
                      onChange={(e) => setAddProductQuery(e.target.value)}
                      disabled={addSaving || lineCorrectSaving}
                    />
                    <div className="max-h-80 overflow-y-auto rounded-md border bg-background">
                      {addableProductsFiltered.length === 0 ? (
                        <div className="px-3 py-4 text-xs text-muted-foreground text-center">
                          {firestoreInventoryLoading
                            ? "Loading inventory…"
                            : prepcorexInventoryForAdd.length === 0
                              ? "No PrepCorex inventory found for this client."
                              : "No products match your search."}
                        </div>
                      ) : (
                        addableProductsFiltered.map((p) => {
                          const disabled =
                            addSaving || lineCorrectSaving || p.quantity <= 0;
                          const selected = addProductId === p.id;
                          return (
                            <button
                              key={p.id}
                              type="button"
                              disabled={disabled}
                              onClick={() => setAddProductId(p.id)}
                              className={`group flex w-full flex-col items-start gap-0.5 border-b px-3 py-2 text-left text-xs last:border-b-0 hover:bg-accent hover:text-accent-foreground disabled:cursor-not-allowed disabled:opacity-50 ${
                                selected ? "bg-accent text-accent-foreground" : ""
                              }`}
                            >
                              <span className="font-medium leading-snug">{p.productName}</span>
                              <span
                                className={`text-muted-foreground group-hover:text-accent-foreground/85 ${
                                  selected ? "text-accent-foreground/85" : ""
                                }`}
                              >
                                {p.sku && p.sku !== p.productName ? `${p.sku} · ` : ""}
                                {p.quantity} avail
                                {p.alreadyOnOrder ? " · already on order (add another line OK)" : ""}
                                {p.quantity <= 0 ? " · out of stock" : ""}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="space-y-1">
                      <label className="text-xs text-muted-foreground">Qty</label>
                      <Input
                        type="number"
                        min={1}
                        className="h-8 w-24 text-xs"
                        value={addBoxes}
                        onChange={(e) => setAddBoxes(e.target.value)}
                        disabled={addSaving || lineCorrectSaving}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs text-muted-foreground">Pack of</label>
                      <Input
                        type="number"
                        min={1}
                        className="h-8 w-24 text-xs"
                        value={addPackOf}
                        onChange={(e) => setAddPackOf(e.target.value)}
                        disabled={addSaving || lineCorrectSaving}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs text-muted-foreground">Unit price ($)</label>
                      <Input
                        type="number"
                        min={0}
                        step="0.01"
                        className="h-8 w-28 text-xs"
                        value={addUnitPrice}
                        onChange={(e) => setAddUnitPrice(e.target.value)}
                        disabled={addSaving || lineCorrectSaving}
                      />
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      disabled={
                        addSaving ||
                        lineCorrectSaving ||
                        !addProductId ||
                        prepcorexInventoryForAdd.find((p) => p.id === addProductId)?.quantity ===
                          0
                      }
                      onClick={() => void submitAddProduct()}
                    >
                      {addSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : "Add to order"}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>

          {/* Whole-request additional services (coexists with per-line services above) */}
          {(!readOnly || request.status === "confirmed") ? (
            <div className="space-y-3 rounded-xl border border-amber-200/80 bg-gradient-to-br from-amber-50/90 to-orange-50/40 p-3.5 shadow-sm dark:from-amber-950/40 dark:to-slate-950/40">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-semibold uppercase tracking-wide text-amber-950 dark:text-amber-100">
                  Additional services · whole request
                </label>
                <span className="text-[11px] text-muted-foreground">
                  Applied once for this outbound (in addition to per-line services)
                </span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
                {requestActiveServiceKeys.map((serviceKey) => {
                  const row = serviceCatalog.find((r) => r.key === serviceKey);
                  const unit = effectiveServiceUnitPrice(serviceKey);
                  const name =
                    customServiceNames[serviceKey] || row?.name || serviceKey;
                  const qty =
                    serviceKey === "bubbleWrap"
                      ? adminBubbleWrapFeet
                      : serviceKey === "stickerRemoval"
                        ? adminStickerRemovalItems
                        : serviceKey === "warningLabels"
                          ? adminWarningLabels
                          : adminExtraServiceQty[serviceKey] || 0;
                  const setQty = (v: number) => {
                    if (serviceKey === "bubbleWrap") setAdminBubbleWrapFeet(v);
                    else if (serviceKey === "stickerRemoval") setAdminStickerRemovalItems(v);
                    else if (serviceKey === "warningLabels") setAdminWarningLabels(v);
                    else setAdminExtraServiceQty((prev) => ({ ...prev, [serviceKey]: v }));
                  };
                  return (
                    <div
                      key={`req-svc-${serviceKey}`}
                      className="space-y-1 rounded-md border bg-background/70 p-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <label className="text-xs text-muted-foreground">{name}</label>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-1.5 text-xs text-destructive"
                          onClick={() => {
                            setRequestActiveServiceKeys((prev) =>
                              prev.filter((k) => k !== serviceKey)
                            );
                            if (serviceKey === "bubbleWrap") setAdminBubbleWrapFeet(0);
                            else if (serviceKey === "stickerRemoval")
                              setAdminStickerRemovalItems(0);
                            else if (serviceKey === "warningLabels") setAdminWarningLabels(0);
                            else {
                              setAdminExtraServiceQty((prev) => {
                                const next = { ...prev };
                                delete next[serviceKey];
                                return next;
                              });
                            }
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div className="space-y-0.5">
                          <label className="text-[10px] text-muted-foreground">Qty</label>
                          <Input
                            type="number"
                            min={0}
                            className="h-8"
                            value={qty}
                            onChange={(e) => setQty(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                          />
                        </div>
                        <div className="space-y-0.5">
                          <label className="text-[10px] text-muted-foreground">Unit $</label>
                          <Input
                            type="number"
                            min={0}
                            step="0.01"
                            className="h-8"
                            value={unit}
                            onChange={(e) =>
                              setServiceUnitPrice(serviceKey, parseFloat(e.target.value))
                            }
                          />
                        </div>
                      </div>
                      <p className="text-[10px] text-muted-foreground">
                        Line ${(qty * unit).toFixed(2)}
                      </p>
                    </div>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-end gap-2 border-t pt-2">
                <div className="min-w-[180px] flex-1 space-y-1">
                  <label className="text-xs text-muted-foreground">
                    Add for whole request (pricing or my catalog)
                  </label>
                  <Select value={requestAddServiceKey} onValueChange={setRequestAddServiceKey}>
                    <SelectTrigger className="h-8">
                      <SelectValue placeholder="Choose from catalog" />
                    </SelectTrigger>
                    <SelectContent>
                      {serviceCatalog
                        .filter((svc) => !requestActiveServiceKeys.includes(svc.key))
                        .map((svc) => (
                          <SelectItem key={svc.key} value={svc.key}>
                            {svc.name} · ${Number(svc.price || 0).toFixed(2)}
                          </SelectItem>
                        ))}
                      {myCatalog
                        .filter((row) => !requestActiveServiceKeys.includes(`mycat_${row.id}`))
                        .map((row) => (
                          <SelectItem key={`mycat_${row.id}`} value={`mycat_${row.id}`}>
                            My catalog: {row.label} · ${Number(row.unitPrice || 0).toFixed(2)}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8"
                  onClick={() => {
                    const key = requestAddServiceKey;
                    if (!key) return;
                    if (key.startsWith("mycat_")) {
                      const catId = key.slice("mycat_".length);
                      const row = myCatalog.find((r) => r.id === catId);
                      if (row) {
                        setCustomServiceNames((prev) => ({
                          ...prev,
                          [key]: row.label || row.description || key,
                        }));
                        setAdminServiceUnitPrices((prev) => ({
                          ...prev,
                          [key]: Number(row.unitPrice) || 0,
                        }));
                        setAdminExtraServiceQty((prev) => ({
                          ...prev,
                          [key]: Math.max(1, Number(row.quantity) || 1),
                        }));
                      }
                    } else {
                      setAdminServiceUnitPrices((prev) => {
                        if (prev[key] != null && Number.isFinite(prev[key])) return prev;
                        return {
                          ...prev,
                          [key]: unitPriceForServiceKey(key, serviceCatalog),
                        };
                      });
                      if (key === "bubbleWrap") setAdminBubbleWrapFeet((v) => Math.max(1, v || 0));
                      else if (key === "stickerRemoval")
                        setAdminStickerRemovalItems((v) => Math.max(1, v || 0));
                      else if (key === "warningLabels")
                        setAdminWarningLabels((v) => Math.max(1, v || 0));
                      else
                        setAdminExtraServiceQty((prev) => ({
                          ...prev,
                          [key]: Math.max(1, Number(prev[key]) || 0),
                        }));
                    }
                    setRequestActiveServiceKeys((prev) => Array.from(new Set([...prev, key])));
                    setRequestAddServiceKey("");
                  }}
                >
                  <Plus className="mr-1 h-3.5 w-3.5" />
                  Add
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-8"
                  title="Service not listed? Save a new My catalog entry and add it for the whole request"
                  onClick={() => openNewCatalogEntry({ scope: "request" })}
                >
                  <BookmarkPlus className="mr-1 h-3.5 w-3.5" />
                  New catalog
                </Button>
              </div>
            </div>
          ) : null}

          {canEditAdditionalServices ? (
            <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-violet-200/80 bg-gradient-to-r from-violet-50 via-white to-sky-50 p-4 shadow-lg dark:border-violet-900/50 dark:from-violet-950/40 dark:via-slate-950 dark:to-sky-950/30">
              <div className="min-w-0 space-y-0.5">
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-50">
                  Additional services total{" "}
                  <span className="tabular-nums text-violet-700 dark:text-violet-300">
                    ${Number(additionalServicesTotal || 0).toFixed(2)}
                  </span>
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Qty × unit price is saved on Confirm and when you tap Save — so shipment details
                  and invoices match what you see here.
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                className="h-9 shrink-0 bg-violet-600 text-white hover:bg-violet-700"
                disabled={servicesSaving || !clientUserId}
                onClick={() => void handleSaveAdditionalServices()}
              >
                {servicesSaving ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : null}
                Save services
              </Button>
            </div>
          ) : null}

          {/* Calculate Grand Total */}
          {(() => {
            const totalProductCost = request.shipments.reduce((sum: number, shipment: any, index: number) => {
              if (confirmedUndispatched && shipment.warehouseLineShipped) return sum;
              let unitPrice = shipment.unitPrice || 0;
              let packOfPrice = 0;
              
              if (readOnly) {
                const adminPricing = request.adminCustomProductPricing?.[index];
                if (adminPricing) {
                  unitPrice = adminPricing.unitPrice || 0;
                  packOfPrice = adminPricing.packOfPrice || 0;
                } else {
                  unitPrice = shipment.unitPrice || 0;
                packOfPrice = 0;
              }
              } else if (isPalletExistingInventory) {
                unitPrice = palletExistingUnitPrice[index] ?? shipment.unitPrice ?? 0;
                packOfPrice = 0;
              } else if (request.productType === "Custom" && request.shipmentType === "product") {
                const customPricing = customProductPricing[index];
                if (customPricing) {
                  unitPrice = customPricing.unitPrice || 0;
                  packOfPrice = customPricing.packOfPrice || 0;
                }
              } else {
                // Prefer stored line price (includes admin override at create).
                // Only fall back to live tariff when stored price is missing.
                const storedUnitPrice = Number(shipment.unitPrice);
                if (Number.isFinite(storedUnitPrice) && storedUnitPrice > 0) {
                  unitPrice = storedUnitPrice;
                  packOfPrice = 0;
                } else if (
                  request.shipmentType === "product" &&
                  request.service &&
                  request.productType &&
                  pricingRules &&
                  pricingRules.length > 0
                ) {
                const calculatedPrice = calculatePrepUnitPrice(
                  pricingRules,
                  request.service,
                  request.productType,
                    shipment.quantity
                );
                if (calculatedPrice) {
                    unitPrice = calculatedPrice.rate || 0;
                    packOfPrice = 0;
                  }
                } else if (request.shipmentType === "box" && boxForwardingPricing?.length) {
                  const latestBoxPricing = [...boxForwardingPricing].sort((a, b) => {
                    const aUpdated =
                      typeof a.updatedAt === "string"
                        ? new Date(a.updatedAt).getTime()
                        : (a.updatedAt as any)?.seconds
                          ? (a.updatedAt as any).seconds * 1000
                          : 0;
                    const bUpdated =
                      typeof b.updatedAt === "string"
                        ? new Date(b.updatedAt).getTime()
                        : (b.updatedAt as any)?.seconds
                          ? (b.updatedAt as any).seconds * 1000
                          : 0;
                    return bUpdated - aUpdated;
                  })[0];
                  if (latestBoxPricing) unitPrice = latestBoxPricing.price;
                } else if (
                  request.shipmentType === "pallet" &&
                  request.palletSubType === "forwarding" &&
                  palletForwardingPricing?.length
                ) {
                  const latestPalletForwarding = [...palletForwardingPricing].sort((a, b) => {
                    const aUpdated =
                      typeof a.updatedAt === "string"
                        ? new Date(a.updatedAt).getTime()
                        : (a.updatedAt as any)?.seconds
                          ? (a.updatedAt as any).seconds * 1000
                          : 0;
                    const bUpdated =
                      typeof b.updatedAt === "string"
                        ? new Date(b.updatedAt).getTime()
                        : (b.updatedAt as any)?.seconds
                          ? (b.updatedAt as any).seconds * 1000
                          : 0;
                    return bUpdated - aUpdated;
                  })[0];
                  if (latestPalletForwarding) unitPrice = latestPalletForwarding.price;
                }
              }
              const baseTotal = unitPrice * shipment.quantity;
              const packCharge = packOfPrice;
              return sum + (baseTotal + packCharge);
            }, 0);
            const grandTotal = totalProductCost + additionalServicesTotal;
            
            return (
              <div className="sticky bottom-0 z-10 -mx-4 space-y-2 border-t bg-white/95 px-4 py-3 backdrop-blur-md sm:-mx-6 sm:px-6 dark:bg-slate-950/95">
                {additionalServicesTotal > 0 && (
                  <div className="flex items-center justify-between rounded-xl border border-slate-200/80 bg-slate-50 px-4 py-3 text-sm dark:border-slate-800 dark:bg-slate-900/60">
                    <span className="font-medium text-slate-600 dark:text-slate-300">
                      Additional services
                    </span>
                    <span className="font-semibold tabular-nums">
                      ${additionalServicesTotal.toFixed(2)}
                    </span>
                  </div>
                )}
                <div className="rounded-xl border border-violet-200/80 bg-gradient-to-r from-violet-50 to-fuchsia-50 px-4 py-3.5 shadow-sm dark:border-violet-900/50 dark:from-violet-950/40 dark:to-fuchsia-950/30">
                  <div className="flex items-center justify-between text-lg font-bold tracking-tight">
                    <span>Grand total</span>
                    <span className="tabular-nums">${grandTotal.toFixed(2)}</span>
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    Products ${totalProductCost.toFixed(2)}
                    {additionalServicesTotal > 0
                      ? ` + services $${additionalServicesTotal.toFixed(2)}`
                      : ""}
                  </div>
                </div>
              </div>
            );
          })()}

          {!readOnly && (
          <>
          {/* Action Buttons */}
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              onClick={() => setAction("confirm")}
              className="min-h-[44px] flex-1 bg-slate-900 text-white hover:bg-slate-800 sm:min-h-10"
            >
              <Check className="mr-2 h-4 w-4" />
              Confirm
            </Button>
            {isCustomProduct && !hasLabelUploaded && (
              <Button
                variant="outline"
                onClick={() => setAction("approve_for_label")}
                className="min-h-[44px] flex-1 whitespace-normal sm:min-h-9"
              >
                Approve for Label Upload
              </Button>
            )}
            <Button
              variant="outline"
              onClick={() => setAction("reject")}
              className="min-h-[44px] flex-1 sm:min-h-9"
            >
              <X className="mr-2 h-4 w-4" />
              Reject
            </Button>
          </div>

          {/* Confirm Form */}
          {action === "confirm" && (
            <div className="space-y-4 border-t pt-4">
              <h3 className="font-semibold">Confirm Shipment</h3>
              {(!request.labelUrl || request.labelUrl.trim() === "") && (
                <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3">
                  <p className="text-sm text-yellow-800">
                     Warning: No shipping label uploaded for this shipment request.
                  </p>
                </div>
              )}
              <div>
                <label className="text-sm font-medium">Shipping Date *</label>
                <DatePicker
                  date={shippingDate}
                  setDate={(date) => setShippingDate(date)}
                  className="mt-1"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Select the date when this shipment will be shipped.
                </p>
              </div>
              <div>
                <label className="text-sm font-medium">
                  Admin Remarks{isCustomProduct ? " *" : ""}
                </label>
                <Textarea
                  placeholder="Add remarks about this shipment..."
                  value={adminRemarks}
                  onChange={(e) => setAdminRemarks(e.target.value)}
                  className="mt-1"
                />
                <p className="text-xs text-muted-foreground mt-1">
                  {isCustomProduct
                    ? "Required for custom requests. Explain corrected dimensions/pricing decisions."
                    : "Optional remarks about this shipment."}
                </p>
              </div>
              <label className="flex items-start gap-2 rounded-md border px-3 py-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={crossdockHoldFulfillment}
                  onChange={(e) => setCrossdockHoldFulfillment(e.target.checked)}
                />
                <span>
                  <span className="font-medium">Cross-dock hold fulfillment</span>
                  <span className="block text-xs text-muted-foreground mt-0.5">
                    Ship from a closed cross-dock unit already in the warehouse — skip inventory
                    checks. Link the unit on Dispatch → Cross-dock after confirming.
                  </span>
                </span>
              </label>
              {isCustomProduct && (
                <div>
                  <label className="text-sm font-medium">Custom Dimensions (Optional)</label>
                  <Textarea
                    placeholder="Admin can add or correct dimensions here."
                    value={adminCustomDimensions}
                    onChange={(e) => setAdminCustomDimensions(e.target.value)}
                    className="mt-1"
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    If user did not provide dimensions, add them here before approval/completion.
                  </p>
                </div>
              )}
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button
                  className="min-h-[44px] flex-1 whitespace-normal sm:min-h-9"
                  onClick={handleConfirmClick}
                  disabled={
                    isProcessing ||
                    !shippingDate ||
                    (isCustomProduct && (!adminRemarks.trim() || !hasLabelUploaded))
                  }
                >
                  {isProcessing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  {isCustomProduct ? "Complete Shipment" : "Confirm & continue to fulfill"}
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

          {action === "approve_for_label" && (
            <div className="space-y-4 border-t pt-4">
              <h3 className="font-semibold">Approve For Label Upload</h3>
              <p className="text-sm text-muted-foreground">
                Use this when custom dimensions/pricing were reviewed but label is missing.
              </p>
              <div>
                <label className="text-sm font-medium">Admin Remarks *</label>
                <Textarea
                  placeholder="Explain what was corrected and ask user to upload labels."
                  value={adminRemarks}
                  onChange={(e) => setAdminRemarks(e.target.value)}
                  className="mt-1"
                />
              </div>
              <div>
                <label className="text-sm font-medium">Custom Dimensions (Optional)</label>
                <Textarea
                  placeholder="Admin can add or correct dimensions here."
                  value={adminCustomDimensions}
                  onChange={(e) => setAdminCustomDimensions(e.target.value)}
                  className="mt-1"
                />
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button
                  onClick={() =>
                    onApproveForLabelUpload(
                      {
                        ...(request as any),
                        customDimensions: adminCustomDimensions.trim() || undefined,
                      } as ShipmentRequest,
                      adminRemarks
                    )
                  }
                  disabled={isProcessing || !adminRemarks.trim()}
                  className="min-h-[44px] flex-1 sm:min-h-9"
                >
                  {isProcessing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Save & Notify User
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
              <h3 className="font-semibold">Reject Shipment</h3>
              <div>
                <label className="text-sm font-medium">Rejection Reason *</label>
                <Textarea
                  placeholder="Enter reason for rejection..."
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  required
                  className="mt-1"
                />
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button
                  variant="destructive"
                  onClick={handleRejectClick}
                  disabled={isProcessing || !rejectionReason.trim()}
                  className="min-h-[44px] flex-1 sm:min-h-9"
                >
                  {isProcessing && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Confirm Rejection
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
          </>
          )}

          {readOnly && request.status === "confirmed" && (
            <div className="space-y-4 border-t pt-4">
              <AdminWarehouseActionsPanel
                key={(request as ShipmentRequest & { id?: string }).id || "outbound-fulfill"}
                mode="outbound"
                clientUserId={clientUserId}
                request={{ ...request, id: (request as ShipmentRequest & { id?: string }).id ?? "" }}
                onProgress={() => {
                  onRequestCorrected?.();
                  onFulfillmentComplete?.();
                }}
                onComplete={() => {
                  onFulfillmentComplete?.();
                  onClose();
                }}
                onCreateInvoice={(req) => onCreateInvoice?.(req)}
                invoiceOpening={invoiceOpening}
                allowPrepcorexCreateInvoice={allowPrepcorexCreateInvoice}
                onBeforeFulfill={prepareNextOutboundWave}
              />
              <div className="flex justify-end">
                <Button type="button" variant="outline" onClick={onClose}>
                  Close
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>

      <Dialog
        open={myCatalogDialogOpen}
        onOpenChange={(open) => {
          setMyCatalogDialogOpen(open);
          if (!open) setCatalogApplyTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New My catalog entry</DialogTitle>
            <DialogDescription>
              Service not in pricing or your catalog? Save it here. It will be added to this
              {catalogApplyTarget?.scope === "request" ? " whole request" : " product line"} and
              kept in your personal catalog for next time.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Service name</label>
              <Input
                value={newCatalogName}
                onChange={(e) => setNewCatalogName(e.target.value)}
                placeholder="e.g. Extra packing tape"
                autoFocus
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Qty</label>
                <Input
                  type="number"
                  min={1}
                  value={newCatalogQty}
                  onChange={(e) => setNewCatalogQty(e.target.value)}
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">Unit price ($)</label>
                <Input
                  type="number"
                  min={0}
                  step="0.01"
                  value={newCatalogPrice}
                  onChange={(e) => setNewCatalogPrice(e.target.value)}
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                disabled={myCatalogSaving}
                onClick={() => {
                  setMyCatalogDialogOpen(false);
                  setCatalogApplyTarget(null);
                }}
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={myCatalogSaving}
                onClick={() => void saveNewCatalogEntry()}
              >
                {myCatalogSaving ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <BookmarkPlus className="mr-1.5 h-3.5 w-3.5" />
                )}
                Save & add
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </Dialog>
  );
}

