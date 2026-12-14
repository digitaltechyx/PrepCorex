"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import * as z from "zod";
import {
  Timestamp,
  collection,
  doc,
  getDoc,
  query as firestoreQuery,
  where,
} from "firebase/firestore";
import { useMemo, useState, useEffect, useRef, useCallback, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, X, Plus, ChevronDown, Upload, Tag } from "lucide-react";
import { DatePicker } from "@/components/ui/date-picker";
import { useToast } from "@/hooks/use-toast";
import { db } from "@/lib/firebase";
import type {
  InventoryItem,
  InventoryRequest,
  InboundReceiveLog,
  QuarantineRequest,
  ServiceType,
  ProductType,
  UserProfile,
} from "@/types";
import { DTC_FBM_SERVICE, formatShipmentPreferenceLabel, isDtcFbmService } from "@/types";
import { Checkbox } from "@/components/ui/checkbox";
import { useAuth } from "@/hooks/use-auth";
import { useCollection } from "@/hooks/use-collection";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useUserPricingCollections } from "@/hooks/use-user-pricing-collections";
import { resolvePrepUnitPrice } from "@/lib/pricing-utils";
import {
  catalogFromPricingDoc,
  unitPriceForServiceKey,
  type AdditionalServiceCatalogItem,
} from "@/lib/additional-services-catalog";
import {
  applyCatalogPricesToAdditionalServices,
  resolveOutboundAdditionalServicesPayload,
} from "@/lib/shipment-utils";
import imageCompression from "browser-image-compression";
import { ImageIcon } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { OutboundBulkImportDialog } from "@/components/dashboard/outbound-bulk-import-dialog";
import { canUseCsvImport, canUseCsvImportOnBehalf } from "@/lib/csv-import-permissions";
import { Badge } from "@/components/ui/badge";
import {
  isPrepOutboundProductId,
  isSelectablePrepInbound,
  inboundUnitsAvailableForPrep,
  parsePrepOutboundRequestId,
  prepInboundIdsFromShipments,
  prepOutboundProductId,
} from "@/lib/prep-outbound";
import { uploadLabelViaApi } from "@/lib/label-upload-client";
import {
  getCommittedPrepUnitsResilient,
  shouldUseAdminOutboundApi,
  submitOutboundRequest,
} from "@/lib/outbound-submit-client";
import {
  buildClientFefoStockRows,
  fefoLotsForProduct,
} from "@/lib/client-fefo-stock";
import { QUARANTINE_REQUESTS } from "@/lib/quarantine-request-ops";
import { inventoryForOutboundWithQuarantineHolds } from "@/lib/quarantine-outbound-hold";
import {
  OutboundLotAllocationFields,
  type OutboundLotAllocationValue,
} from "@/components/dashboard/outbound-lot-allocation-fields";
import { BoxSuggestionCard } from "@/components/inventory/box-suggestion-card";
import {
  readProductUnitMeasurements,
  type BoxSuggestionLine,
} from "@/lib/box-suggestion";
import { useRouter } from "next/navigation";
import { hasFeature, isPartnerOrganizationOperator } from "@/lib/permissions";
import {
  buildBuyLabelParcelPrefillFromSource,
  saveBuyLabelParcelPrefill,
} from "@/lib/buy-label-parcel-prefill";

function shipmentLineAdditionalServicesTotal(
  shipment:
    | {
        selectedAdditionalServices?: string[];
        additionalServiceQuantities?: Record<string, number>;
      }
    | null
    | undefined,
  catalog: AdditionalServiceCatalogItem[]
): number {
  if (!shipment) return 0;
  const keys = Array.isArray(shipment.selectedAdditionalServices)
    ? shipment.selectedAdditionalServices
    : [];
  let sum = 0;
  for (const key of keys) {
    const qtyRaw = Number(shipment.additionalServiceQuantities?.[key]);
    const qty = Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.floor(qtyRaw) : 1;
    sum += qty * unitPriceForServiceKey(key, catalog);
  }
  return sum;
}

function shipmentsProductsTotal(shipments: Array<{ totalPrice?: number } | null | undefined>): number {
  return (shipments || []).reduce((sum, s) => sum + (Number(s?.totalPrice) || 0), 0);
}

function shipmentsAdditionalServicesTotal(
  shipments: Array<{
    selectedAdditionalServices?: string[];
    additionalServiceQuantities?: Record<string, number>;
  } | null | undefined>,
  catalog: AdditionalServiceCatalogItem[]
): number {
  return (shipments || []).reduce(
    (sum, s) => sum + shipmentLineAdditionalServicesTotal(s, catalog),
    0
  );
}

const shipmentItemSchema = z.object({
  productId: z.string().min(1, "Select a product."),
  quantity: z.coerce.number().int().positive("Shipped quantity must be a positive number."),
  packOf: z.coerce.number().int().positive("Pack size must be a positive number."),
  // Custom products use placeholder pricing until admin sets final pricing.
  unitPrice: z.coerce.number().nonnegative("Unit price must be a non-negative number."),
  totalPrice: z.coerce.number().nonnegative("Total price must be a non-negative number."),
  // Per-line type/details (product shipments only; validated in group superRefine)
  productType: z.enum(["Standard", "Custom"]).optional(),
  customDimensions: z.string().optional(),
  // Additional services per line: selected keys + quantities (admin can still adjust on approval)
  selectedAdditionalServices: z.array(z.string()).optional(),
  additionalServiceQuantities: z.record(z.coerce.number().int().nonnegative()).optional(),
  /** Set when line is created from a pending / not-yet-received inbound. */
  sourceInventoryRequestId: z.string().optional(),
  /**
   * Optional override. Omit / "auto" → FEFO when expiry lots exist, else FIFO.
   * "manual" → lotAllocations must sum to line units (qty × packOf).
   */
  stockRotationPolicy: z.enum(["auto", "fefo", "fifo", "manual"]).optional(),
  lotAllocations: z
    .array(
      z.object({
        expiry: z.string().min(1),
        quantity: z.coerce.number().int().nonnegative(),
        lot: z.string().nullable().optional(),
      })
    )
    .optional(),
});

const shipmentGroupSchema = z.object({
  shipmentType: z.enum(["product", "box", "pallet"], { required_error: "Shipment type is required." }),
  palletSubType: z.enum(["existing_inventory", "forwarding"]).optional(),
  shipments: z.array(shipmentItemSchema).min(1, "Select at least one item to ship."),
  date: z.date({ required_error: "A shipping date is required." }),
  shipmentPreference: z.enum(["box", "pallet"], {
    required_error: "Select SPD or LTL shipment preference.",
  }),
  remarks: z.string().optional(),
  /** Whole-request additional services (in addition to per-line services). */
  requestSelectedAdditionalServices: z.array(z.string()).optional(),
  requestAdditionalServiceQuantities: z.record(z.coerce.number().int().nonnegative()).optional(),
  service: z.enum(["FBA/WFS/TFS", "DTC/FBM", "Carton Forwarding", "Pallet Forwarding"]).optional(),
}).superRefine((data, ctx) => {
  if (data.shipmentType === "product") {
    if (!data.service) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Service is required for product shipments.",
        path: ["service"],
      });
    }
    (data.shipments || []).forEach((s, i) => {
      if (!s.productType) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Product type / dimension is required for each line.",
          path: ["shipments", i, "productType"],
        });
      }
      if (s.productType && s.productType !== "Custom") {
        const p = Number(s.unitPrice);
        if (Number.isNaN(p) || p <= 1e-9) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: "Unit price must be a positive number.",
            path: ["shipments", i, "unitPrice"],
          });
        }
      }
      if (s.stockRotationPolicy === "manual") {
        const need =
          Math.max(1, Math.floor(Number(s.quantity) || 0)) *
          Math.max(1, Math.floor(Number(s.packOf) || 1));
        const allocs = Array.isArray(s.lotAllocations) ? s.lotAllocations : [];
        const sum = allocs.reduce(
          (n, row) => n + Math.max(0, Math.floor(Number(row.quantity) || 0)),
          0
        );
        if (sum !== need) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: `Lot units must total ${need} (got ${sum}).`,
            path: ["shipments", i, "lotAllocations"],
          });
        }
      }
    });
  }
}).refine((data) => {
  if (data.shipmentType === "pallet") {
    return data.palletSubType;
  }
  return true;
}, {
  message: "Please select pallet sub-type.",
  path: ["palletSubType"],
});

const formSchema = z.object({
  shipmentGroups: z.array(shipmentGroupSchema).min(1, "Create at least one shipment."),
});

interface CreateShipmentWithLabelsFormProps {
  inventory: InventoryItem[];
  /**
   * When set (e.g. admin creating for a client), shipment requests and pricing
   * subcollections use this user. Defaults to the signed-in user.
   */
  targetUserId?: string;
  targetUserName?: string;
  targetUserProfile?: Pick<UserProfile, "uid" | "pricingProfileId">;
  /**
   * - `request` (default): create pending outbound for approval
   * - `adminQuickShip`: confirm + dispatch immediately after create (admin Quick Ship)
   */
  submitMode?: "request" | "adminQuickShip";
  /** Extra fields rendered above the submit footer (e.g. warehouse / tracking). */
  extraBeforeSubmit?: ReactNode;
  /** Return an error message to block submit, or null when OK. */
  validateBeforeSubmit?: () => string | null;
  /** Runs after pending request docs are created (Quick Ship approve+dispatch). */
  afterRequestsCreated?: (ctx: {
    requestIds: string[];
    ownerId: string;
    ownerName: string;
  }) => Promise<{ successDescription?: string } | void>;
  /** Fires after a normal client/admin request submit succeeds (Lexi embed, etc.). */
  onSuccess?: (ctx: {
    requestIds: string[];
    ownerId: string;
    ownerName: string;
    totalRequestsCreated: number;
  }) => void;
}

interface LabelItem {
  file: File;
  preview: string | null;
  uploadedUrl: string | null;
}

interface LabelUploadState {
  items: LabelItem[];
  isUploading: boolean;
}

export function CreateShipmentWithLabelsForm({
  inventory,
  targetUserId,
  targetUserName,
  targetUserProfile,
  submitMode = "request",
  extraBeforeSubmit,
  validateBeforeSubmit,
  afterRequestsCreated,
  onSuccess,
}: CreateShipmentWithLabelsFormProps) {
  const { toast } = useToast();
  const { user, userProfile } = useAuth();
  const router = useRouter();
  const canBuyLabels = hasFeature(userProfile, "buy_labels");
  const isQuickShip = submitMode === "adminQuickShip";
  const ownerId = targetUserId ?? user?.uid ?? "";
  const ownerDisplayName =
    (targetUserName ?? userProfile?.name ?? "").trim() || "Unknown User";
  const isAdminCreatingForClient = Boolean(targetUserId);
  const useAdminOutboundApi = shouldUseAdminOutboundApi({
    actorProfile: userProfile,
    actorUid: user?.uid,
    targetUserId,
  });
  const adminManualUnitPriceKeysRef = useRef<Set<string>>(new Set());
  const [adminPriceOverrideVersion, setAdminPriceOverrideVersion] = useState(0);

  const { data: inboundRequests } = useCollection<InventoryRequest>(
    ownerId ? `users/${ownerId}/inventoryRequests` : ""
  );
  const { data: inboundReceiveLogs } = useCollection<InboundReceiveLog>(
    ownerId ? `users/${ownerId}/inboundReceiveLogs` : ""
  );

  const quarantineRequestsQuery = useMemo(
    () =>
      ownerId
        ? firestoreQuery(collection(db, QUARANTINE_REQUESTS), where("userId", "==", ownerId))
        : undefined,
    [ownerId]
  );
  const { data: quarantineRequests } = useCollection<QuarantineRequest>(
    ownerId ? QUARANTINE_REQUESTS : "",
    quarantineRequestsQuery
  );

  /** Sellable inventory after open quarantine holds (expired/held lots excluded). */
  const shippableInventory = useMemo(
    () => inventoryForOutboundWithQuarantineHolds(inventory, quarantineRequests),
    [inventory, quarantineRequests]
  );

  /** Same lot reconstruction as the FEFO tab (batches + receive logs + inbound). */
  const productFefoRows = useMemo(() => {
    return buildClientFefoStockRows(
      shippableInventory.map((item) => ({
        id: item.id,
        data: {
          productName: item.productName,
          sku: item.sku,
          quantity: item.quantity,
          expiryDate: item.expiryDate,
          expiryBatches: item.expiryBatches,
        },
      })),
      inboundRequests.map((req) => ({
        id: req.id,
        data: req as unknown as Record<string, unknown>,
      })),
      new Date(),
      inboundReceiveLogs.map((log) => ({
        id: log.id,
        data: log as unknown as Record<string, unknown>,
      }))
    );
  }, [shippableInventory, inboundRequests, inboundReceiveLogs]);

  type SelectableOutboundProduct = {
    id: string;
    productName: string;
    sku?: string;
    quantity: number;
    inventoryType?: string;
    source: "inventory" | "pending_inbound";
    sourceInventoryRequestId?: string;
  };

  const inboundById = useMemo(() => {
    const map = new Map<string, InventoryRequest>();
    for (const req of inboundRequests) map.set(req.id, req);
    return map;
  }, [inboundRequests]);

  const handleBuyLabelForShipment = (shipment: {
    productId?: string;
    sourceInventoryRequestId?: string;
  }) => {
    const inboundId =
      String(shipment.sourceInventoryRequestId ?? "").trim() ||
      parsePrepOutboundRequestId(shipment.productId) ||
      "";
    const inventoryItem = !inboundId
      ? inventory.find((item) => item.id === shipment.productId)
      : undefined;
    const linkedInbound =
      (inboundId ? inboundById.get(inboundId) : undefined) ||
      (inventoryItem?.sourceRequestId
        ? inboundById.get(inventoryItem.sourceRequestId)
        : undefined) ||
      inboundRequests.find(
        (req) =>
          Boolean(inventoryItem?.sku) &&
          req.sku?.trim().toLowerCase() === inventoryItem?.sku?.trim().toLowerCase()
      );

    const productName =
      inventoryItem?.productName || linkedInbound?.productName || "Selected product";
    const prefill =
      buildBuyLabelParcelPrefillFromSource(
        inventoryItem as unknown as Record<string, unknown> | undefined,
        { productName }
      ) ||
      buildBuyLabelParcelPrefillFromSource(
        linkedInbound as unknown as Record<string, unknown> | undefined,
        { productName }
      );
    if (prefill) {
      saveBuyLabelParcelPrefill(prefill);
      toast({
        title: "Opening Buy Labels",
        description: `Package size/weight from “${productName}” will be prefilled.`,
      });
    } else {
      toast({
        title: "Opening Buy Labels",
        description: "No dimensions/weight on file for this product — enter them on the Buy Labels page.",
      });
    }
    router.push(
      targetUserId
        ? "/admin/dashboard/buy-labels?from=outbound"
        : "/dashboard/buy-labels?from=outbound"
    );
  };

  const [fetchedOwnerPricingProfileId, setFetchedOwnerPricingProfileId] = useState<
    string | null | undefined
  >(undefined);

  useEffect(() => {
    let cancelled = false;
    if (!ownerId) {
      setFetchedOwnerPricingProfileId(undefined);
      return;
    }
    if (targetUserProfile?.uid === ownerId) {
      setFetchedOwnerPricingProfileId(targetUserProfile.pricingProfileId ?? null);
      return;
    }
    if (userProfile?.uid === ownerId) {
      setFetchedOwnerPricingProfileId(userProfile.pricingProfileId ?? null);
      return;
    }
    // Admin/on-behalf flows sometimes only pass ownerId — load the assigned profile.
    setFetchedOwnerPricingProfileId(undefined);
    void getDoc(doc(db, "users", ownerId)).then((snap) => {
      if (cancelled) return;
      if (!snap.exists()) {
        setFetchedOwnerPricingProfileId(null);
        return;
      }
      const id = snap.data()?.pricingProfileId;
      setFetchedOwnerPricingProfileId(typeof id === "string" ? id : null);
    });
    return () => {
      cancelled = true;
    };
  }, [ownerId, targetUserProfile, userProfile]);

  const pricingUser = useMemo(() => {
    if (!ownerId) return null;
    if (targetUserProfile?.uid === ownerId) return targetUserProfile;
    if (userProfile?.uid === ownerId) return userProfile;
    return {
      uid: ownerId,
      pricingProfileId:
        fetchedOwnerPricingProfileId ?? targetUserProfile?.pricingProfileId ?? null,
    };
  }, [ownerId, targetUserProfile, userProfile, fetchedOwnerPricingProfileId]);

  const {
    pricingRules: effectivePricingRules,
    productPrepRates: effectiveProductPrepRates,
    boxForwardingPricing: effectiveBoxForwardingPricing,
    palletForwardingPricing: effectivePalletForwardingPricing,
    additionalServicesPricing: effectiveAdditionalServicesPricing,
    loading: profilePricingLoading,
  } = useUserPricingCollections(pricingUser);

  const [isLoading, setIsLoading] = useState(false);
  const [productSearch, setProductSearch] = useState("");
  
  // Label upload states for each shipment group
  // Stored per shipment line: `${groupIndex}_${shipmentIndex}`
  const [labelStates, setLabelStates] = useState<Record<string, LabelUploadState>>({});

  const getLineKey = (groupIndex: number, shipmentIndex: number) => `${groupIndex}_${shipmentIndex}`;
  
  // Popup states for each group
  const [openPopups, setOpenPopups] = useState<Record<string, boolean>>({});
  
  // Accordion state - only one shipment open at a time
  const [openAccordionValue, setOpenAccordionValue] = useState<string | undefined>(undefined);
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const canImportOutbound = targetUserId
    ? canUseCsvImportOnBehalf(userProfile, "outbound")
    : canUseCsvImport(userProfile, "outbound");
  
  const togglePopup = (groupId: string, popupType: string) => {
    const key = `${groupId}_${popupType}`;
    setOpenPopups(prev => ({
      ...prev,
      [key]: !prev[key]
    }));
  };
  
  const closePopup = (groupId: string, popupType: string) => {
    const key = `${groupId}_${popupType}`;
    setOpenPopups(prev => ({
      ...prev,
      [key]: false
    }));
  };

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      shipmentGroups: [],
    },
  });

  const { fields: shipmentGroups, append: appendGroup, remove: removeGroup } = useFieldArray({
    control: form.control,
    name: "shipmentGroups",
  });

  const syncLineTotalFromUnitPrice = useCallback(
    (
      groupIndex: number,
      shipmentIndex: number,
      unitPrice: number,
      quantity: number,
      shipmentType: string,
      lineProductType?: string
    ) => {
      let calculatedTotal = 0;
      if (shipmentType === "product" && lineProductType === "Custom" && !isAdminCreatingForClient) {
        calculatedTotal = 1;
      } else if (unitPrice > 0 && quantity > 0) {
        calculatedTotal = parseFloat((unitPrice * quantity).toFixed(2));
      }
      form.setValue(
        `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.totalPrice`,
        calculatedTotal,
        { shouldValidate: false }
      );
    },
    [form, isAdminCreatingForClient]
  );

  const setAdminManualUnitPrice = useCallback(
    (groupIndex: number, shipmentIndex: number, rawValue: string) => {
      const lineKey = getLineKey(groupIndex, shipmentIndex);
      const parsed = parseFloat(rawValue);
      const unitPrice = Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
      form.setValue(
        `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.unitPrice`,
        unitPrice,
        { shouldValidate: true }
      );
      adminManualUnitPriceKeysRef.current.add(lineKey);
      setAdminPriceOverrideVersion((version) => version + 1);
      const group = form.getValues(`shipmentGroups.${groupIndex}`);
      const shipment = group?.shipments?.[shipmentIndex];
      syncLineTotalFromUnitPrice(
        groupIndex,
        shipmentIndex,
        unitPrice,
        shipment?.quantity || 0,
        group?.shipmentType || "product",
        shipment?.productType
      );
    },
    [form, syncLineTotalFromUnitPrice]
  );

  const latestAdditionalServicesPricingDoc = useMemo(() => {
    if (!effectiveAdditionalServicesPricing || effectiveAdditionalServicesPricing.length === 0) return null;
    const sorted = [...effectiveAdditionalServicesPricing].sort((a, b) => {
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
    });
    return sorted[0] ?? null;
  }, [effectiveAdditionalServicesPricing]);

  const additionalServicesCatalog = useMemo(
    () => catalogFromPricingDoc(latestAdditionalServicesPricingDoc as UserAdditionalServicesPricing | null),
    [latestAdditionalServicesPricingDoc]
  );

  // Auto-calculate pricing for all shipment groups
  const watchedGroups = useWatch({
    control: form.control,
    name: "shipmentGroups",
  });
  useEffect(() => {
    try {
      const allGroups = watchedGroups || [];
      
      if (!Array.isArray(allGroups)) return;
      
      allGroups.forEach((group, groupIndex) => {
        if (!group) return;
        
        const shipmentType = group.shipmentType;
        const palletSubType = group.palletSubType;
        const service = group.service;
        const shipments = group.shipments || [];
        
        if (!Array.isArray(shipments)) return;
        
        shipments.forEach((shipment, shipmentIndex) => {
          if (!shipment) return;
        const lineKey = getLineKey(groupIndex, shipmentIndex);
        const hasAdminPriceOverride =
          isAdminCreatingForClient && adminManualUnitPriceKeysRef.current.has(lineKey);
        const lineProductType = shipment.productType;
        const quantity = shipment.quantity || 0;
        // Keep packOf for Custom too (admin needs full detail). Pricing stays placeholder for Custom.
        const packOf = shipmentType === "product" ? (shipment.packOf || 1) : 1;
        const totalUnits = quantity * packOf;
        
        const currentUnitPrice = form.getValues(`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.unitPrice`);
        const currentTotalPrice = form.getValues(`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.totalPrice`);

        if (hasAdminPriceOverride) {
          const lockedUnitPrice = Number(currentUnitPrice) || 0;
          let calculatedTotal = 0;
          if (lockedUnitPrice > 0 && quantity > 0) {
            calculatedTotal = parseFloat((lockedUnitPrice * quantity).toFixed(2));
          }
          if (currentTotalPrice !== calculatedTotal) {
            form.setValue(
              `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.totalPrice`,
              calculatedTotal,
              { shouldValidate: false }
            );
          }
          return;
        }
        
        let finalUnitPrice = 0;
        
        // Custom product pricing is a placeholder ($1). Admin can set final pricing when creating on behalf.
        if (shipmentType === "product" && lineProductType === "Custom") {
          finalUnitPrice = isAdminCreatingForClient ? Number(currentUnitPrice) || 0 : 1;
        } else if (
          shipmentType === "product" &&
          (service === "FBA/WFS/TFS" || isDtcFbmService(service)) &&
          lineProductType
        ) {
          // Always calculate — empty profile rules still fall back to built-in default rates.
          // Product-specific custom-profile overrides win over volume tiers.
          const calculatedPrice = resolvePrepUnitPrice({
            pricingRules: effectivePricingRules || [],
            productPrepRates: effectiveProductPrepRates,
            productId: shipment.productId,
            service,
            productType: lineProductType,
            totalUnits: quantity,
          });
          if (calculatedPrice && calculatedPrice.rate !== undefined && calculatedPrice.rate !== null) {
            finalUnitPrice = calculatedPrice.rate;
          }
        } else if (shipmentType === "box") {
          if (profilePricingLoading) return;
          if (effectiveBoxForwardingPricing && effectiveBoxForwardingPricing.length > 0) {
            const latestBoxPricing = [...effectiveBoxForwardingPricing].sort((a, b) => {
              const aUpdated = typeof a.updatedAt === 'string' ? new Date(a.updatedAt).getTime() : (a.updatedAt as any)?.seconds ? (a.updatedAt as any).seconds * 1000 : 0;
              const bUpdated = typeof b.updatedAt === 'string' ? new Date(b.updatedAt).getTime() : (b.updatedAt as any)?.seconds ? (b.updatedAt as any).seconds * 1000 : 0;
              return bUpdated - aUpdated;
            })[0];
            if (latestBoxPricing && latestBoxPricing.price !== undefined && latestBoxPricing.price !== null) {
              // Ensure price is a number
              const priceValue = typeof latestBoxPricing.price === 'string' 
                ? parseFloat(latestBoxPricing.price) 
                : latestBoxPricing.price;
              if (!isNaN(priceValue) && priceValue > 0) {
                finalUnitPrice = priceValue;
              }
            }
          }
          // Don't force $0 when profile rates are missing — skip overwrite below.
          if (!(finalUnitPrice > 0)) return;
        } else if (shipmentType === "pallet") {
          if (palletSubType === "forwarding") {
            if (profilePricingLoading) return;
            if (effectivePalletForwardingPricing && effectivePalletForwardingPricing.length > 0) {
              const latestPalletForwarding = [...effectivePalletForwardingPricing].sort((a, b) => {
                const aUpdated = typeof a.updatedAt === 'string' ? new Date(a.updatedAt).getTime() : (a.updatedAt as any)?.seconds ? (a.updatedAt as any).seconds * 1000 : 0;
                const bUpdated = typeof b.updatedAt === 'string' ? new Date(b.updatedAt).getTime() : (b.updatedAt as any)?.seconds ? (b.updatedAt as any).seconds * 1000 : 0;
                return bUpdated - aUpdated;
              })[0];
              if (latestPalletForwarding && latestPalletForwarding.price !== undefined && latestPalletForwarding.price !== null) {
                // Ensure price is a number
                const priceValue = typeof latestPalletForwarding.price === 'string' 
                  ? parseFloat(latestPalletForwarding.price) 
                  : latestPalletForwarding.price;
                if (!isNaN(priceValue) && priceValue > 0) {
                  finalUnitPrice = priceValue;
                }
              }
            }
            if (!(finalUnitPrice > 0)) return;
          } else if (palletSubType === "existing_inventory") {
            // Existing Inventory pallets are priced manually by admin.
            finalUnitPrice = isAdminCreatingForClient ? Number(currentUnitPrice) || 0 : 0;
          }
          // If no pricing found, keep finalUnitPrice at 0 to clear incorrect values
        }

        // Calculate total price
        // Formula: Total = (Unit Price Ã— Quantity) + (Pack Of Price Ã— (Pack Of - 1))
        // The unit price is per item, and packOfPrice is charged for each pack beyond the first one
        // Example: Rate = 0.10, Pack Of Price = 1.00, Quantity = 10
        //   Pack Of = 1: (0.10 Ã— 10) + (1.00 Ã— 0) = 1.00 + 0.00 = 1.00 (first pack is free)
        //   Pack Of = 2: (0.10 Ã— 10) + (1.00 Ã— 1) = 1.00 + 1.00 = 2.00 (charge for 2nd pack)
        //   Pack Of = 3: (0.10 Ã— 10) + (1.00 Ã— 2) = 1.00 + 2.00 = 3.00 (charge for 2nd and 3rd pack)
        //   Pack Of = 5: (0.10 Ã— 10) + (1.00 Ã— 4) = 1.00 + 4.00 = 5.00 (charge for 2nd, 3rd, 4th, 5th pack)
        let calculatedTotal = 0;
        // Custom product total shown to user is a placeholder ($1).
        if (shipmentType === "product" && lineProductType === "Custom") {
          calculatedTotal =
            isAdminCreatingForClient && finalUnitPrice > 0 && quantity > 0
              ? parseFloat((finalUnitPrice * quantity).toFixed(2))
              : 1;
        } else if (shipmentType === "product" && finalUnitPrice > 0 && quantity > 0) {
          calculatedTotal = parseFloat((finalUnitPrice * quantity).toFixed(2));
        } else if (finalUnitPrice > 0 && quantity > 0) {
          calculatedTotal = parseFloat((finalUnitPrice * quantity).toFixed(2));
        }

        // Always update to ensure pricing is calculated correctly
        // Update unit price if it changed - always update when we have a calculated price (even if it's 0.10)
        // Use a small epsilon for floating point comparison
        if (Math.abs((currentUnitPrice || 0) - finalUnitPrice) > 0.001) {
          form.setValue(`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.unitPrice`, finalUnitPrice, { shouldValidate: false });
        }
        
        // Update total price if it changed
        if (currentTotalPrice !== calculatedTotal) {
          form.setValue(`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.totalPrice`, calculatedTotal, { shouldValidate: false });
        }

        // For Custom products, ensure unitPrice is always set to 1 in form state (prevents submit validation issues)
        if (
          !isAdminCreatingForClient &&
          shipmentType === "product" &&
          lineProductType === "Custom" &&
          Math.abs((currentUnitPrice || 0) - 1) > 0.001
        ) {
          form.setValue(`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.unitPrice`, 1, { shouldValidate: false });
        }
        });
      });
    } catch (error) {
      console.error("Error calculating pricing:", error);
    }
  }, [watchedGroups, effectivePricingRules, effectiveProductPrepRates, effectiveBoxForwardingPricing, effectivePalletForwardingPricing, form, profilePricingLoading, isAdminCreatingForClient, adminPriceOverrideVersion]);

  // Initialize label state when a new group is added
  const handleAddShipmentGroup = () => {
    const newIndex = shipmentGroups.length;
    appendGroup({
      shipmentType: "product",
      palletSubType: undefined,
      shipments: [],
      date: new Date(),
      shipmentPreference: undefined,
      remarks: undefined,
      requestSelectedAdditionalServices: [],
      requestAdditionalServiceQuantities: {},
      service: "FBA/WFS/TFS",
    });
  };

  const compressImage = async (file: File): Promise<File> => {
    const options = {
      maxSizeMB: 1,
      maxWidthOrHeight: 1920,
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

  const handleLabelSelect = async (lineKey: string, event: React.ChangeEvent<HTMLInputElement>) => {
    try {
      const fileList = event.target.files;
      if (!fileList?.length) return;

      const maxSizeBytes = 10 * 1024 * 1024;
      const newItems: LabelItem[] = [];
      for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i];
        if (!file) continue;
        const isValidType = file.type.startsWith("image/") || file.type === "application/pdf";
        if (!isValidType) {
          toast({
            variant: "destructive",
            title: "Invalid File",
            description: `"${file.name}" is not a valid type. Please select images (JPG, PNG) or PDF.`,
          });
          continue;
        }
        if (file.size > maxSizeBytes) {
          toast({
            variant: "destructive",
            title: "File Too Large",
            description: `"${file.name}" is over 10 MB. Please choose a smaller file.`,
          });
          continue;
        }
        newItems.push({
          file,
          preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
          uploadedUrl: null,
        });
      }
      if (newItems.length === 0) return;

      setLabelStates(prev => ({
        ...prev,
        [lineKey]: {
          ...prev[lineKey],
          items: [...(prev[lineKey]?.items ?? []), ...newItems],
          isUploading: prev[lineKey]?.isUploading ?? false,
        }
      }));
      event.target.value = "";
    } catch (error: any) {
      console.error("Error selecting label file:", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to select file. Please try again.",
      });
    }
  };

  const uploadOneLabel = async (lineKey: string, itemIndex: number, file: File): Promise<string | null> => {
    if (!ownerId) return null;
    let fileToUpload = file;
    if (file.type.startsWith("image/")) {
      const compressedFile = await compressImage(file);
      if (compressedFile.size > 1024 * 1024) return null;
      fileToUpload = compressedFile;
    }
    const currentDate = new Date();
    const clientName = ownerDisplayName;
    const originalName = file.name || fileToUpload.name;
    const year = currentDate.getFullYear().toString();
    const month = currentDate.toLocaleString('en-US', { month: 'long' });
    const dateStr = currentDate.toISOString().split('T')[0];

    // Partner orgs → Firebase Storage; PrepCorex master → OneDrive (resolved server-side from ownerId).
    const uploaded = await uploadLabelViaApi({
      file: fileToUpload,
      clientName,
      folderPath: `${year}/${month}/${clientName}/${dateStr}`,
      fileName: originalName,
      clientUserId: ownerId,
    });
    const urlToStore = uploaded.url;

    setLabelStates(prev => {
      const items = [...(prev[lineKey]?.items ?? [])];
      if (items[itemIndex]) items[itemIndex] = { ...items[itemIndex], uploadedUrl: urlToStore };
      return { ...prev, [lineKey]: { ...prev[lineKey], items, isUploading: prev[lineKey]?.isUploading ?? false } };
    });
    return urlToStore;
  };

  const handleLabelUpload = async (lineKey: string): Promise<string[]> => {
    const labelState = labelStates[lineKey];
    const items = labelState?.items ?? [];
    const pending = items
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => !item.uploadedUrl && item.file);
    if (pending.length === 0) {
      return items.map((i) => i.uploadedUrl).filter(Boolean) as string[];
    }
    try {
      setLabelStates(prev => ({ ...prev, [lineKey]: { items: prev[lineKey]?.items ?? [], isUploading: true } }));
      const urls: string[] = [];
      for (const { item, idx } of pending) {
        if (!item.file) continue;
        const url = await uploadOneLabel(lineKey, idx, item.file);
        if (url) urls.push(url);
      }
      const allUrls = [...items.map((i) => i.uploadedUrl).filter(Boolean), ...urls] as string[];
      if (urls.length > 0) {
        toast({
          title: "Success",
          description: urls.length === 1 ? "Label uploaded successfully!" : `${urls.length} labels uploaded successfully!`,
        });
      }
      setLabelStates(prev => ({
        ...prev,
        [lineKey]: {
          items: prev[lineKey]?.items ?? [],
          isUploading: false,
        }
      }));
      return allUrls;
    } catch (error: any) {
      console.error("Error uploading label:", error);
      toast({
        variant: "destructive",
        title: "Upload Failed",
        description: error.message || "Label upload failed. Please try again.",
      });
      setLabelStates(prev => ({ ...prev, [lineKey]: { ...prev[lineKey], isUploading: false } }));
      return items.map((i) => i.uploadedUrl).filter(Boolean) as string[];
    }
  };

  const handleRemoveLabel = (lineKey: string, itemIndex?: number) => {
    setLabelStates(prev => {
      const state = prev[lineKey];
      const items = state?.items ?? [];
      if (itemIndex !== undefined) {
        const item = items[itemIndex];
        if (item?.preview) URL.revokeObjectURL(item.preview);
        const newItems = items.filter((_, i) => i !== itemIndex);
        return { ...prev, [lineKey]: { items: newItems, isUploading: false } };
      }
      items.forEach((item) => { if (item.preview) URL.revokeObjectURL(item.preview); });
      return { ...prev, [lineKey]: { items: [], isUploading: false } };
    });
  };

  const handleRemoveGroup = (index: number) => {
    removeGroup(index);
    setLabelStates(prev => {
      const next: Record<string, LabelUploadState> = {};
      for (const [key, state] of Object.entries(prev)) {
        const [gStr, sStr] = key.split("_");
        const g = Number(gStr);
        const s = Number(sStr);
        if (!Number.isFinite(g) || !Number.isFinite(s)) continue;
        if (g === index) {
          state.items.forEach((it) => {
            if (it.preview) URL.revokeObjectURL(it.preview);
          });
          continue;
        }
        const newG = g > index ? g - 1 : g;
        next[`${newG}_${s}`] = state;
      }
      return next;
    });
  };

  const handleRemoveShipmentLine = (groupIndex: number, shipmentIndex: number) => {
    const removeKey = getLineKey(groupIndex, shipmentIndex);
    setLabelStates(prev => {
      const next: Record<string, LabelUploadState> = {};
      for (const [key, state] of Object.entries(prev)) {
        const [gStr, sStr] = key.split("_");
        const g = Number(gStr);
        const s = Number(sStr);
        if (!Number.isFinite(g) || !Number.isFinite(s)) continue;
        if (g !== groupIndex) {
          next[key] = state;
          continue;
        }
        if (key === removeKey) {
          state.items.forEach((it) => {
            if (it.preview) URL.revokeObjectURL(it.preview);
          });
          continue;
        }
        if (s > shipmentIndex) {
          next[getLineKey(groupIndex, s - 1)] = state;
        } else {
          next[key] = state;
        }
      }
      return next;
    });
  };

  const clearLabelStatesForGroup = (groupIndex: number) => {
    const prefix = `${groupIndex}_`;
    setLabelStates(prev => {
      const next: Record<string, LabelUploadState> = {};
      for (const [key, state] of Object.entries(prev)) {
        if (!key.startsWith(prefix)) {
          next[key] = state;
          continue;
        }
        state.items.forEach((it) => {
          if (it.preview) URL.revokeObjectURL(it.preview);
        });
      }
      return next;
    });
  };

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

  async function onSubmit(values: z.infer<typeof formSchema>) {
    if (!user) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "You must be logged in to create outbound shipment requests.",
      });
      return;
    }
    if (!ownerId) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "No client user selected for shipment requests.",
      });
      return;
    }
    if (!targetUserId && !userProfile) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "User profile is still loading. Try again in a moment.",
      });
      return;
    }

    if (isQuickShip) {
      const extraError = validateBeforeSubmit?.();
      if (extraError) {
        toast({
          variant: "destructive",
          title: "Quick Ship incomplete",
          description: extraError,
        });
        return;
      }
    }

    setIsLoading(true);
    try {
      const requestedAt = Timestamp.now();
      let totalRequestsCreated = 0;
      const createdRequestIds: string[] = [];

      // Process each shipment group
      for (let i = 0; i < values.shipmentGroups.length; i++) {
        const group = values.shipmentGroups[i];

        // Validate stock / pending-inbound availability for this group
        // (aggregate units when the same product has multiple pack lines)
        const stockErrors: string[] = [];
        const inventoryUnitsByProductId = new Map<string, { name: string; units: number }>();
        const prepUnitsByInboundId = new Map<string, { name: string; units: number }>();

        for (const shipment of group.shipments) {
            const packOf = group.shipmentType === "product" ? (shipment.packOf || 1) : 1;
            const totalUnits = shipment.quantity * packOf;
          const inboundId =
            shipment.sourceInventoryRequestId ||
            parsePrepOutboundRequestId(shipment.productId) ||
            "";

          if (inboundId || isPrepOutboundProductId(shipment.productId)) {
            const req = inboundById.get(inboundId);
            if (!req) {
              stockErrors.push(`Pending inbound not found for one of the selected products.`);
              continue;
            }
            if (!isSelectablePrepInbound(req, group.shipmentType)) {
              stockErrors.push(
                `${req.productName}: This inbound is no longer available for pre outbound.`
              );
              continue;
            }
            const existing = prepUnitsByInboundId.get(inboundId) || {
              name: req.productName,
              units: 0,
            };
            existing.units += totalUnits;
            prepUnitsByInboundId.set(inboundId, existing);
            continue;
          }

          const product = shippableInventory.find((item) => item.id === shipment.productId);
          if (product) {
            const existing = inventoryUnitsByProductId.get(product.id) || {
              name: product.productName,
              units: 0,
            };
            existing.units += totalUnits;
            inventoryUnitsByProductId.set(product.id, existing);
          }
        }

        for (const [inboundId, entry] of prepUnitsByInboundId) {
          const req = inboundById.get(inboundId);
          if (!req) continue;
          const remaining = inboundUnitsAvailableForPrep(req);
          // Partner operators read committed prep units via Admin SDK (browser rules can reject).
          const alreadyCommitted = await getCommittedPrepUnitsResilient({
            clientUserId: ownerId,
            inboundRequestId: inboundId,
            viaAdminApi: useAdminOutboundApi,
          });
          const available = Math.max(0, remaining - alreadyCommitted);
          if (entry.units > available) {
            stockErrors.push(
              `${entry.name}: Requested ${entry.units} units from pending inbound but only ${available} available.`
            );
          }
        }

        for (const [productId, entry] of inventoryUnitsByProductId) {
          const product = shippableInventory.find((item) => item.id === productId);
          if (!product) continue;
          if (entry.units > product.quantity) {
            const unitType =
              group.shipmentType === "box"
                ? "boxes"
                : group.shipmentType === "pallet"
                  ? "pallets"
                  : "units";
            stockErrors.push(
              `${entry.name}: Requested ${entry.units} ${unitType} but only ${product.quantity} available.`
            );
          }
        }

        if (stockErrors.length > 0) {
          toast({
            variant: "destructive",
            title: "Insufficient Stock",
            description: `Group ${i + 1}: ${stockErrors.join(" ")}`,
          });
          setIsLoading(false);
          return;
        }

        const uploadLabelsForShipmentIndices = async (shipmentIndices: number[]) => {
          const urls: string[] = [];
          for (const shipmentIndex of shipmentIndices) {
            const lineKey = getLineKey(i, shipmentIndex);
            const lineUrls = await handleLabelUpload(lineKey);
            urls.push(...lineUrls);
          }
          return urls;
        };

        const dateTimestamp = Timestamp.fromDate(group.date);

        const mapShipmentsForFirestore = (rows: typeof group.shipments) =>
          rows.map((shipment: any) => {
            const inboundId =
              String(shipment.sourceInventoryRequestId ?? "").trim() ||
              parsePrepOutboundRequestId(shipment.productId) ||
              "";
            const inbound = inboundId ? inboundById.get(inboundId) : undefined;
            const inv = !inbound
              ? inventory.find((item) => item.id === shipment.productId)
              : undefined;

            const cleaned: any = {
              productId: inbound
                ? String(inbound.productId ?? "").trim() || prepOutboundProductId(inbound.id)
                : shipment.productId,
              quantity: shipment.quantity,
              packOf: shipment.packOf || 1,
              unitPrice: shipment.unitPrice || 0,
              sku: String(inbound?.sku ?? inv?.sku ?? "").trim() || undefined,
              productName: String(inbound?.productName ?? inv?.productName ?? "").trim() || undefined,
            };
            if (inboundId) {
              cleaned.sourceInventoryRequestId = inboundId;
            }
            if (shipment.selectedAdditionalServices && shipment.selectedAdditionalServices.length > 0) {
              cleaned.selectedAdditionalServices = shipment.selectedAdditionalServices;
              const qtyMap: Record<string, number> = {};
              for (const key of shipment.selectedAdditionalServices) {
                const raw = Number(shipment.additionalServiceQuantities?.[key]);
                qtyMap[key] = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 1;
              }
              cleaned.additionalServiceQuantities = qtyMap;
            }
            if (
              shipment.stockRotationPolicy === "fefo" ||
              shipment.stockRotationPolicy === "fifo" ||
              shipment.stockRotationPolicy === "manual"
            ) {
              cleaned.stockRotationPolicy = shipment.stockRotationPolicy;
            }
            if (shipment.stockRotationPolicy === "manual" && Array.isArray(shipment.lotAllocations)) {
              cleaned.lotAllocations = shipment.lotAllocations
                .map((row) => ({
                  expiry: String(row.expiry || "").trim(),
                  quantity: Math.max(0, Math.floor(Number(row.quantity) || 0)),
                  ...(row.lot != null && String(row.lot).trim()
                    ? { lot: String(row.lot).trim() }
                    : {}),
                }))
                .filter((row) => row.expiry && row.quantity > 0);
            }
            return cleaned;
          });

        const writeOneRequest = async (
          shipmentsSlice: typeof group.shipments,
          shipmentIndices: number[],
          productType?: ProductType,
          customDimensions?: string
        ) => {
          const labelUrls = await uploadLabelsForShipmentIndices(shipmentIndices);
          const labelUrl = labelUrls.join(",");
          const mappedShipments = mapShipmentsForFirestore(shipmentsSlice);
          const prepIds = prepInboundIdsFromShipments(mappedShipments);
          const requestServiceKeys = Array.isArray(group.requestSelectedAdditionalServices)
            ? group.requestSelectedAdditionalServices.filter(Boolean)
            : [];
          const requestQtyMap: Record<string, number> = {};
          requestServiceKeys.forEach((key) => {
            const raw = Number(group.requestAdditionalServiceQuantities?.[key]);
            requestQtyMap[key] = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 1;
          });
          const pricedAdditionalServices = applyCatalogPricesToAdditionalServices(
            resolveOutboundAdditionalServicesPayload({
              shipments: mappedShipments,
              requestSelectedAdditionalServices: requestServiceKeys,
              requestAdditionalServiceQuantities: requestQtyMap,
              ...(requestQtyMap.bubbleWrap ? { bubbleWrapFeet: requestQtyMap.bubbleWrap } : {}),
              ...(requestQtyMap.stickerRemoval
                ? { stickerRemovalItems: requestQtyMap.stickerRemoval }
                : {}),
              ...(requestQtyMap.warningLabels
                ? { warningLabels: requestQtyMap.warningLabels }
                : {}),
            }),
            (key) => unitPriceForServiceKey(key, additionalServicesCatalog)
          );
          const requestData: Record<string, unknown> = {
            userId: ownerId,
            userName: ownerDisplayName,
            date: dateTimestamp,
            remarks: group.remarks || undefined,
            shipmentType: group.shipmentType,
            shipmentPreference: group.shipmentPreference,
            labelUrl: labelUrl || "",
            status: "pending",
            requestedBy: ownerId,
            requestedAt,
          };
          if (requestServiceKeys.length > 0) {
            requestData.requestSelectedAdditionalServices = requestServiceKeys;
            requestData.requestAdditionalServiceQuantities = requestQtyMap;
            requestData.selectedAdditionalServices = requestServiceKeys;
            requestData.additionalServiceQuantities = requestQtyMap;
            if (requestQtyMap.bubbleWrap) requestData.bubbleWrapFeet = requestQtyMap.bubbleWrap;
            if (requestQtyMap.stickerRemoval)
              requestData.stickerRemovalItems = requestQtyMap.stickerRemoval;
            if (requestQtyMap.warningLabels) requestData.warningLabels = requestQtyMap.warningLabels;
          }
          if (pricedAdditionalServices) {
            requestData.adminAdditionalServices = pricedAdditionalServices;
            requestData.additionalServices = pricedAdditionalServices;
          }
          if (prepIds.length > 0) {
            requestData.isPrepOutbound = true;
            requestData.prepInboundRequestIds = prepIds;
          }

          if (group.shipmentType === "box") {
            requestData.service = "Carton Forwarding";
          } else if (group.shipmentType === "pallet") {
            if (group.palletSubType === "forwarding") {
              requestData.service = "Pallet Forwarding";
            } else if (group.palletSubType === "existing_inventory") {
              requestData.service = "Pallet Existing Inventory";
            }
            if (group.palletSubType) {
              requestData.palletSubType = group.palletSubType;
            }
          } else if (group.shipmentType === "product") {
            if (group.service) {
              requestData.service = group.service;
            }
            if (group.service === "FBA/WFS/TFS") {
              requestData.fbaLabelWorkflow = true;
            }
            if (productType) {
              requestData.productType = productType;
            }
            if (productType === "Custom" && customDimensions?.trim()) {
              requestData.customDimensions = customDimensions.trim();
            }
          }

          requestData.shipments = mappedShipments;
          if (isQuickShip) {
            requestData.approvalSource = "admin_quick_ship";
          }
          // Partner operators (and non-platform delegates acting for a client) create via
          // /api/outbound/submit (Admin SDK) so client-side Firestore rules cannot block the
          // inventory reserve + shipmentRequests transaction.
          const created = await submitOutboundRequest({
            clientUserId: ownerId,
            requestData: removeUndefined(requestData) as Record<string, unknown>,
            viaAdminApi: useAdminOutboundApi,
            allowClientFallback: !isPartnerOrganizationOperator(userProfile),
          });
          createdRequestIds.push(created.requestId);
          totalRequestsCreated += 1;
        };

        if (group.shipmentType === "product") {
          const buckets = new Map<
            string,
            {
              productType: ProductType;
              customDimensions?: string;
              rows: typeof group.shipments;
              shipmentIndices: number[];
            }
          >();
          group.shipments.forEach((row, shipmentIndex) => {
            const pt = row.productType;
            if (!pt) return;
            const key = `${pt}||${(row.customDimensions || "").trim()}`;
            const existing = buckets.get(key);
            if (existing) {
              existing.rows.push(row);
              existing.shipmentIndices.push(shipmentIndex);
            } else {
              buckets.set(key, {
                productType: pt,
                customDimensions: pt === "Custom" ? row.customDimensions : undefined,
                rows: [row],
                shipmentIndices: [shipmentIndex],
              });
            }
          });
          for (const b of buckets.values()) {
            await writeOneRequest(b.rows, b.shipmentIndices, b.productType, b.customDimensions);
          }
        } else {
          const shipmentIndices = group.shipments.map((_, idx) => idx);
          await writeOneRequest(group.shipments, shipmentIndices);
        }
      }

      let successDescription = targetUserId
        ? `${totalRequestsCreated} shipment request(s) created for ${ownerDisplayName}. Inventory reserved until ship or cancel.`
        : `${totalRequestsCreated} shipment request(s) submitted. Inventory is reserved (awaiting ship) until warehouse dispatch or cancel.`;

      if (isQuickShip && afterRequestsCreated && createdRequestIds.length > 0) {
        const after = await afterRequestsCreated({
          requestIds: createdRequestIds,
          ownerId,
          ownerName: ownerDisplayName,
        });
        if (after?.successDescription) {
          successDescription = after.successDescription;
        } else {
          successDescription = `Quick Shipped ${totalRequestsCreated} outbound request(s) for ${ownerDisplayName}.`;
        }
      }

      toast({
        title: "Success",
        description: successDescription,
      });

      form.reset({
        shipmentGroups: [],
      });
      setProductSearch("");
      setLabelStates({});

      if (!isQuickShip && onSuccess && totalRequestsCreated > 0) {
        onSuccess({
          requestIds: createdRequestIds,
          ownerId,
          ownerName: ownerDisplayName,
          totalRequestsCreated,
        });
      }
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error.message || "Failed to submit shipment requests.",
      });
    } finally {
      setIsLoading(false);
    }
  }

  const onInvalidSubmit = (errors: any) => {
    // Open the first shipment accordion that has an error so the user can see the field messages.
    const groups = errors?.shipmentGroups;
    if (Array.isArray(groups)) {
      const firstBadIndex = groups.findIndex((g) => g && Object.keys(g).length > 0);
      if (firstBadIndex >= 0) {
        setOpenAccordionValue(`shipment-${firstBadIndex}`);
      }
    }

    const findFirstMessage = (err: any): string | undefined => {
      if (!err) return undefined;
      if (typeof err?.message === "string" && err.message.length > 0) return err.message;
      if (Array.isArray(err)) {
        for (const item of err) {
          const msg = findFirstMessage(item);
          if (msg) return msg;
        }
        return undefined;
      }
      if (typeof err === "object") {
        for (const key of Object.keys(err)) {
          const msg = findFirstMessage(err[key]);
          if (msg) return msg;
        }
      }
      return undefined;
    };

    const firstMessage =
      findFirstMessage(errors?.shipmentGroups) ||
      "Please fill all required fields before submitting.";

    toast({
      variant: "destructive",
      title: "Fix required fields",
      description: firstMessage,
    });
  };

  if (!user || (!targetUserId && !userProfile)) {
    return (
      <div className="text-center py-8 text-muted-foreground">
        Loading user data...
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-4 sm:space-y-6">
      {/* Simple Fulfillment Notice */}
      {isQuickShip ? (
        <div className="rounded-lg border border-cyan-200 bg-cyan-50 p-3 sm:p-4">
          <p className="text-xs font-medium text-cyan-900 sm:text-sm">
            Quick Ship for {ownerDisplayName}: full outbound details (services, types, labels). On submit stock is
            reserved, confirmed, and dispatched immediately — same idea as Quick Add for inbound.
          </p>
        </div>
      ) : isAdminCreatingForClient ? (
        <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 sm:p-4">
          <p className="text-xs font-medium text-blue-900 sm:text-sm">
            Creating outbound for {ownerDisplayName}. Unit prices default from their profile and can be edited before submit.
          </p>
        </div>
      ) : null}

      {!targetUserId && !isQuickShip && (
        <div className="rounded-lg border border-green-200 bg-green-50 p-3 sm:p-4">
          <p className="text-xs font-medium text-green-800 sm:text-sm">
            For same day fulfillment please create outbound shipment before 11 am EST.
          </p>
        </div>
      )}

      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit, onInvalidSubmit)} className="min-w-0 space-y-4 sm:space-y-6">
          {/* Add Shipment Button */}
          <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h3 className="text-base font-semibold sm:text-lg">
                {isQuickShip ? "Quick Ship outbound" : "Create Outbound Shipment"}
              </h3>
              <p className="text-xs text-muted-foreground sm:text-sm">
                {isQuickShip
                  ? "Same fields as Create Request — ships and deducts immediately on submit"
                  : "Create multiple shipments, each with its own label"}
              </p>
            </div>
            <div className="grid w-full min-w-0 grid-cols-1 gap-2 sm:flex sm:w-auto sm:items-center">
              {canImportOutbound ? (
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-10 w-full sm:w-auto"
                  onClick={() => setBulkImportOpen(true)}
                >
                  <Upload className="mr-2 h-4 w-4 shrink-0" />
                  Import
                </Button>
              ) : null}
            <Button
              type="button"
              onClick={handleAddShipmentGroup}
              variant="outline"
              className="min-h-10 w-full sm:w-auto"
            >
              <Plus className="mr-2 h-4 w-4 shrink-0" />
              Add Shipment
            </Button>
            </div>
          </div>

          {canImportOutbound ? (
            <OutboundBulkImportDialog
              open={bulkImportOpen}
              onOpenChange={setBulkImportOpen}
              ownerId={ownerId}
              ownerDisplayName={ownerDisplayName}
              inventory={inventory}
              pricingUser={pricingUser}
            />
          ) : null}

          {/* Shipments */}
          {shipmentGroups.length === 0 && (
            <Card className="border-dashed">
              <CardContent className="p-8 text-center">
                <p className="text-muted-foreground">No shipments yet. Click "Add Shipment" to get started.</p>
              </CardContent>
            </Card>
          )}

          <Accordion 
            type="single" 
            collapsible 
            value={openAccordionValue} 
            onValueChange={setOpenAccordionValue}
            className="space-y-4"
          >
          {shipmentGroups.map((group, groupIndex) => {
            const groupShipmentType = form.watch(`shipmentGroups.${groupIndex}.shipmentType`);
            const groupPalletSubType = form.watch(`shipmentGroups.${groupIndex}.palletSubType`);
            const groupService = form.watch(`shipmentGroups.${groupIndex}.service`);
            const groupShipments = form.watch(`shipmentGroups.${groupIndex}.shipments`);
            const groupProductsTotal = shipmentsProductsTotal(groupShipments || []);
            const groupServicesTotal = shipmentsAdditionalServicesTotal(
              groupShipments || [],
              additionalServicesCatalog
            );
            const groupTotal = groupProductsTotal + groupServicesTotal;
            
            // Calculate available inventory + pending inbounds without useMemo (inside map)
            const normalizedQuery = productSearch.trim().toLowerCase();
            const stockItems: SelectableOutboundProduct[] = shippableInventory
              .filter((item) => item.quantity > 0)
              .filter((item) => {
                const inventoryType = (item as any).inventoryType;
                if (groupShipmentType === "box") {
                  return inventoryType === "box";
                } else if (groupShipmentType === "pallet") {
                  if (groupPalletSubType === "forwarding") {
                    return inventoryType === "pallet";
                  } else if (groupPalletSubType === "existing_inventory") {
                    const isExcludedType =
                      inventoryType === "box" ||
                      inventoryType === "container" ||
                      inventoryType === "pallet";
                    return !isExcludedType;
                  }
                  return false;
                } else {
                  const isExcludedType =
                    inventoryType === "box" ||
                    inventoryType === "container" ||
                    inventoryType === "pallet";
                  return !isExcludedType;
                }
              })
              .filter((item) => item.productName.toLowerCase().includes(normalizedQuery))
              .map((item) => ({
                id: item.id,
                productName: item.productName,
                sku: item.sku,
                quantity: item.quantity,
                inventoryType: (item as any).inventoryType,
                source: "inventory" as const,
              }));

            const pendingInboundItems: SelectableOutboundProduct[] =
              groupShipmentType === "product" ||
              groupShipmentType === "box" ||
              groupShipmentType === "pallet"
                ? inboundRequests
                    .filter((req) =>
                      isSelectablePrepInbound(
                        req,
                        (groupShipmentType || "product") as "product" | "box" | "pallet"
                      )
                    )
                    .filter((req) => {
                      if (groupShipmentType === "pallet" && groupPalletSubType === "existing_inventory") {
                        return req.inventoryType === "product" || !req.inventoryType;
                      }
                      if (groupShipmentType === "pallet" && groupPalletSubType === "forwarding") {
                        return req.inventoryType === "pallet";
                      }
                      return true;
                    })
                    .filter((req) => req.productName.toLowerCase().includes(normalizedQuery))
                    .map((req) => ({
                      id: prepOutboundProductId(req.id),
                      productName: req.productName,
                      sku: req.sku,
                      quantity: inboundUnitsAvailableForPrep(req),
                      inventoryType: req.inventoryType,
                      source: "pending_inbound" as const,
                      sourceInventoryRequestId: req.id,
                    }))
                : [];

            const availableInventory = [...stockItems, ...pendingInboundItems];
            const boxSuggestionLines: BoxSuggestionLine[] = (groupShipments || []).map(
              (shipment) => {
                const inboundId =
                  String(shipment.sourceInventoryRequestId ?? "").trim() ||
                  parsePrepOutboundRequestId(shipment.productId) ||
                  "";
                const inventoryItem = !inboundId
                  ? inventory.find((item) => item.id === shipment.productId)
                  : undefined;
                const linkedInbound =
                  (inboundId ? inboundById.get(inboundId) : undefined) ||
                  (inventoryItem?.sourceRequestId
                    ? inboundById.get(inventoryItem.sourceRequestId)
                    : undefined) ||
                  inboundRequests.find(
                    (req) =>
                      Boolean(inventoryItem?.sku) &&
                      req.sku?.trim().toLowerCase() === inventoryItem?.sku?.trim().toLowerCase()
                  );
                const measurementSource =
                  readProductUnitMeasurements(
                    inventoryItem as unknown as Record<string, unknown> | undefined
                  ) ||
                  readProductUnitMeasurements(
                    linkedInbound as unknown as Record<string, unknown> | undefined
                  );

                return {
                  productId: shipment.productId,
                  productName:
                    inventoryItem?.productName ||
                    linkedInbound?.productName ||
                    "Selected product",
                  sku: inventoryItem?.sku || linkedInbound?.sku,
                  quantity:
                    Math.max(0, Number(shipment.quantity) || 0) *
                    Math.max(1, Number(shipment.packOf) || 1),
                  measurements: measurementSource,
                };
              }
            );
            const popupKey = group.id;

            return (
              <AccordionItem key={group.id} value={`shipment-${groupIndex}`} className="mb-4 overflow-hidden rounded-lg border-2 px-2.5 sm:px-4">
                <div className="relative min-w-0">
                  <AccordionTrigger className="hover:no-underline pr-11 [&>svg]:hidden">
                    <div className="flex w-full min-w-0 items-center justify-between gap-2">
                      <div className="min-w-0 text-left">
                        <div className="truncate text-sm font-semibold">
                          Shipment {groupIndex + 1}
                          <span className="ml-2 text-xs font-normal text-muted-foreground">
                            ({groupShipments.length} product{groupShipments.length === 1 ? "" : "s"})
                          </span>
                        </div>
                      </div>
                      <div className="shrink-0 rounded-md bg-primary/10 px-2 py-1 text-xs font-semibold tabular-nums text-primary sm:px-3 sm:text-sm">
                        ${groupTotal.toFixed(2)}
                      </div>
                    </div>
                  </AccordionTrigger>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRemoveGroup(groupIndex);
                    }}
                    className="absolute right-0 top-1/2 z-10 h-8 w-8 -translate-y-1/2 p-0"
                    aria-label={`Remove shipment ${groupIndex + 1}`}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
                <AccordionContent>
                  <div className="min-w-0 pt-3">
                    <div className="border-b pb-2">
                      <div className="overflow-x-auto pb-2 mouse-h-scroll">
                        <div className="min-w-0 space-y-2 lg:min-w-[1220px]">
                          <div className="grid grid-cols-1 items-start gap-2 sm:grid-cols-2 lg:flex lg:flex-nowrap">
                    {/* Service */}
                    <FormField
                      control={form.control}
                      name={`shipmentGroups.${groupIndex}.service`}
                      render={({ field }) => (
                          <FormItem className="order-1 w-full min-w-0 space-y-1 lg:w-[150px] lg:shrink-0">
                            <FormLabel className="text-[11px] text-muted-foreground">Service *</FormLabel>
                            <Dialog open={openPopups[`${popupKey}_service`] || false} onOpenChange={(open) => {
                            if (open) {
                                setOpenPopups(prev => ({ ...prev, [`${popupKey}_service`]: true }));
                            } else {
                                closePopup(popupKey, 'service');
                            }
                          }}>
                            <DialogTrigger asChild>
                              <Button
                                type="button"
                                variant="outline"
                                className="h-8 w-full justify-between"
                                  onClick={() => togglePopup(popupKey, 'service')}
                              >
                                  <span className="truncate">{field.value || "Select"}</span>
                                <ChevronDown className="h-4 w-4 opacity-50 flex-shrink-0 ml-1" />
                              </Button>
                            </DialogTrigger>
                            <DialogContent>
                              <DialogHeader>
                                  <DialogTitle>Select Service</DialogTitle>
                              </DialogHeader>
                              <div className="space-y-2 py-4">
                                  <Button
                                    type="button"
                                    variant={field.value === "FBA/WFS/TFS" ? "default" : "outline"}
                                    className="w-full justify-start"
                                    onClick={() => {
                                      field.onChange("FBA/WFS/TFS");
                                      form.setValue(`shipmentGroups.${groupIndex}.shipmentType`, "product");
                                        form.setValue(`shipmentGroups.${groupIndex}.palletSubType`, undefined);
                                      form.setValue(`shipmentGroups.${groupIndex}.shipments`, []);
                                      closePopup(popupKey, 'service');
                                    }}
                                  >
                                    FBA/WFS/TFS
                                  </Button>
                                <Button
                                  type="button"
                                    variant={isDtcFbmService(field.value) ? "default" : "outline"}
                                    className="w-full justify-start"
                                    onClick={() => {
                                      field.onChange(DTC_FBM_SERVICE);
                                      form.setValue(`shipmentGroups.${groupIndex}.shipmentType`, "product");
                                      form.setValue(`shipmentGroups.${groupIndex}.palletSubType`, undefined);
                                      form.setValue(`shipmentGroups.${groupIndex}.shipments`, []);
                                      closePopup(popupKey, 'service');
                                    }}
                                  >
                                    DTC/FBM
                                </Button>
                                  <Button
                                    type="button"
                                    variant={field.value === "Carton Forwarding" ? "default" : "outline"}
                                    className="w-full justify-start"
                                    onClick={() => {
                                      field.onChange("Carton Forwarding");
                                      form.setValue(`shipmentGroups.${groupIndex}.shipmentType`, "box");
                                      form.setValue(`shipmentGroups.${groupIndex}.palletSubType`, undefined);
                                      form.setValue(`shipmentGroups.${groupIndex}.shipments`, []);
                                      closePopup(popupKey, 'service');
                                    }}
                                  >
                                    Carton Forwarding
                                  </Button>
                                  <Button
                                    type="button"
                                    variant={field.value === "Pallet Forwarding" ? "default" : "outline"}
                                    className="w-full justify-start"
                                    onClick={() => {
                                      field.onChange("Pallet Forwarding");
                                      form.setValue(`shipmentGroups.${groupIndex}.shipmentType`, "pallet");
                                      form.setValue(`shipmentGroups.${groupIndex}.palletSubType`, "forwarding");
                                      form.setValue(`shipmentGroups.${groupIndex}.shipments`, []);
                                      closePopup(popupKey, 'service');
                                    }}
                                  >
                                    Pallet Forwarding
                                  </Button>
                                </div>
                              </DialogContent>
                            </Dialog>
                            <FormMessage />
                          </FormItem>
                        )}
                      />

                    {/* Select Product */}
                    <FormItem className="order-2 w-full min-w-0 space-y-1 sm:col-span-2 lg:w-[290px] lg:shrink-0 lg:col-span-1">
                      <FormLabel className="text-[11px] text-muted-foreground">Select Product</FormLabel>
                      <Dialog open={openPopups[`${popupKey}_products`] || false} onOpenChange={(open) => {
                        if (open) {
                          setOpenPopups(prev => ({ ...prev, [`${popupKey}_products`]: true }));
                        } else {
                          closePopup(popupKey, 'products');
                        }
                      }}>
                        <DialogTrigger asChild>
                          <Button
                            type="button"
                            variant="outline"
                            className="h-8 w-full justify-between"
                            onClick={() => togglePopup(popupKey, 'products')}
                          >
                            <span className="truncate">
                              {groupShipments.length > 0 
                                ? `${groupShipments.length} product${groupShipments.length > 1 ? 's' : ''} selected`
                                : "Search products..."}
                            </span>
                            <ChevronDown className="h-4 w-4 opacity-50 flex-shrink-0 ml-1" />
                          </Button>
                        </DialogTrigger>
                        <DialogContent className="max-h-[85vh] w-[calc(100vw-1.5rem)] max-w-6xl overflow-hidden p-4 sm:p-6">
                          <DialogHeader>
                            <DialogTitle>Select Products And Fill Details</DialogTitle>
                            <DialogDescription>
                              Choose in-stock products or pending inbound lines. You can add the same
                              product more than once with different pack sizes (e.g. 2× pack of 6 and
                              3× pack of 8).
                            </DialogDescription>
                          </DialogHeader>
                          <div className="mouse-both-scroll max-h-[70vh] space-y-4 py-4 pr-2">
                            <Input
                              placeholder="Search products or pending inbound..."
                              value={productSearch}
                              onChange={(e) => setProductSearch(e.target.value)}
                            />
                            <ScrollArea className="h-[220px] rounded-md border p-2">
                              <div className="space-y-2">
                                {availableInventory.length === 0 ? (
                                  <p className="text-sm text-muted-foreground text-center py-4">
                                    No products or pending inbounds available for this shipment type.
                                  </p>
                                ) : (
                                  availableInventory.map((item) => {
                                    const selectedLineCount = groupShipments.filter(
                                      (shipment) => shipment.productId === item.id
                                    ).length;
                                    const isSelected = selectedLineCount > 0;
                                    const isPrep = item.source === "pending_inbound";
                                    const buildShipmentLine = () => {
                                              let initialUnitPrice = 0;
                                              let initialTotalPrice = 0;
                                              
                                              const group = form.getValues(`shipmentGroups.${groupIndex}`);
                                              const shipmentType = group?.shipmentType;
                                              const palletSubType = group?.palletSubType;
                                              
                                              if (shipmentType === "box" && effectiveBoxForwardingPricing && effectiveBoxForwardingPricing.length > 0) {
                                                const latestBoxPricing = [...effectiveBoxForwardingPricing].sort((a, b) => {
                                                  const aUpdated = typeof a.updatedAt === 'string' ? new Date(a.updatedAt).getTime() : (a.updatedAt as any)?.seconds ? (a.updatedAt as any).seconds * 1000 : 0;
                                                  const bUpdated = typeof b.updatedAt === 'string' ? new Date(b.updatedAt).getTime() : (b.updatedAt as any)?.seconds ? (b.updatedAt as any).seconds * 1000 : 0;
                                                  return bUpdated - aUpdated;
                                                })[0];
                                                if (latestBoxPricing && latestBoxPricing.price !== undefined && latestBoxPricing.price !== null) {
                                                  const priceValue = typeof latestBoxPricing.price === 'string' 
                                                    ? parseFloat(latestBoxPricing.price) 
                                                    : latestBoxPricing.price;
                                                  if (!isNaN(priceValue) && priceValue > 0) {
                                                    initialUnitPrice = priceValue;
                                            initialTotalPrice = priceValue;
                                                  }
                                                }
                                              } else if (shipmentType === "pallet") {
                                                if (palletSubType === "forwarding" && effectivePalletForwardingPricing && effectivePalletForwardingPricing.length > 0) {
                                                  const latestPalletForwarding = [...effectivePalletForwardingPricing].sort((a, b) => {
                                                    const aUpdated = typeof a.updatedAt === 'string' ? new Date(a.updatedAt).getTime() : (a.updatedAt as any)?.seconds ? (a.updatedAt as any).seconds * 1000 : 0;
                                                    const bUpdated = typeof b.updatedAt === 'string' ? new Date(b.updatedAt).getTime() : (b.updatedAt as any)?.seconds ? (b.updatedAt as any).seconds * 1000 : 0;
                                                    return bUpdated - aUpdated;
                                                  })[0];
                                                  if (latestPalletForwarding && latestPalletForwarding.price) {
                                                    const priceValue = typeof latestPalletForwarding.price === 'string' 
                                                      ? parseFloat(latestPalletForwarding.price) 
                                                      : latestPalletForwarding.price;
                                                    if (!isNaN(priceValue) && priceValue > 0) {
                                                      initialUnitPrice = priceValue;
                                                      initialTotalPrice = priceValue;
                                                    }
                                                  }
                                                } else if (palletSubType === "existing_inventory") {
                                                  initialUnitPrice = 0;
                                                  initialTotalPrice = 0;
                                                }
                                              }
                                      if (
                                        shipmentType === "product" &&
                                        (group?.service === "FBA/WFS/TFS" || isDtcFbmService(group?.service))
                                      ) {
                                                const calculated = resolvePrepUnitPrice({
                                                  pricingRules: effectivePricingRules || [],
                                                  productPrepRates: effectiveProductPrepRates,
                                                  productId: item.id,
                                                  service: group.service,
                                                  productType: "Standard",
                                                  totalUnits: 1,
                                                });
                                                if (calculated?.rate != null && !Number.isNaN(calculated.rate) && calculated.rate > 0) {
                                                  initialUnitPrice = calculated.rate;
                                                  initialTotalPrice = calculated.rate;
                                                }
                                              }

                                      return {
                                                  productId: item.id,
                                                  quantity: 1,
                                                  packOf: 1,
                                                  unitPrice: initialUnitPrice,
                                                  totalPrice: initialTotalPrice,
                                                  productType: shipmentType === "product" ? ("Standard" as const) : undefined,
                                                  customDimensions: undefined,
                                                  selectedAdditionalServices: undefined,
                                                  additionalServiceQuantities: undefined,
                                        sourceInventoryRequestId: item.sourceInventoryRequestId,
                                        stockRotationPolicy: "auto" as const,
                                        lotAllocations: [] as OutboundLotAllocationValue[],
                                      };
                                    };

                                    return (
                                      <div key={item.id} className="flex items-center space-x-2 p-2 hover:bg-muted rounded">
                                        <Checkbox
                                          checked={isSelected}
                                          onCheckedChange={(checked) => {
                                            const currentShipments = form.getValues(`shipmentGroups.${groupIndex}.shipments`);
                                            if (checked) {
                                              if (currentShipments.some((s) => s.productId === item.id)) return;
                                              form.setValue(`shipmentGroups.${groupIndex}.shipments`, [
                                                ...currentShipments,
                                                buildShipmentLine(),
                                              ]);
                                            } else {
                                              form.setValue(
                                                `shipmentGroups.${groupIndex}.shipments`,
                                                currentShipments.filter((s) => s.productId !== item.id)
                                              );
                                            }
                                          }}
                                        />
                                        <label className="flex-1 text-sm cursor-pointer">
                                          <div className="flex flex-col gap-0.5">
                                            <span className="font-medium flex flex-wrap items-center gap-1.5">
                                              {item.productName}
                                              {isPrep ? (
                                                <Badge
                                                  variant="outline"
                                                  className="border-amber-400 text-[10px] text-amber-800"
                                                >
                                                  Pending inbound
                                                </Badge>
                                              ) : null}
                                              {selectedLineCount > 1 ? (
                                                <Badge variant="secondary" className="text-[10px]">
                                                  {selectedLineCount} pack lines
                                                </Badge>
                                              ) : null}
                                            </span>
                                            <span className="text-xs text-muted-foreground">
                                              SKU: {item.sku || "N/A"} |{" "}
                                              {isPrep
                                                ? `Pending inbound: ${item.quantity}`
                                                : `In Stock: ${item.quantity}`}
                                            </span>
                                          </div>
                                        </label>
                                        {isSelected ? (
                                          <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            className="h-7 shrink-0 gap-1 px-2 text-[11px]"
                                            onClick={() => {
                                              const currentShipments = form.getValues(
                                                `shipmentGroups.${groupIndex}.shipments`
                                              );
                                              form.setValue(`shipmentGroups.${groupIndex}.shipments`, [
                                                ...currentShipments,
                                                buildShipmentLine(),
                                              ]);
                                            }}
                                          >
                                            <Plus className="h-3 w-3" />
                                            Pack line
                                          </Button>
                                        ) : null}
                                      </div>
                                    );
                                  })
                                )}
                              </div>
                            </ScrollArea>

                            <div className="space-y-2">
                              <div className="text-sm font-medium">Selected Product Details</div>
                              <p className="text-xs text-muted-foreground">
                                Set qty and pack size per line. Use &quot;Pack line&quot; above to add another pack
                                config for the same product. When a product has expiry lots, choose Auto / FEFO /
                                FIFO, or Choose lots to take units from specific dates (e.g. 5 from one lot and
                                100 from another).
                              </p>
                              <div className="max-h-[44vh] overflow-auto rounded-md border mouse-both-scroll">
                                <div className="min-w-0 md:min-w-[1100px]">
                                  <div className="hidden grid-cols-[220px_90px_90px_120px_250px_180px_120px] gap-2 border-b bg-muted/30 px-2 py-2 text-[11px] font-medium text-muted-foreground md:grid">
                                    <div>Product</div>
                                    <div>Qty</div>
                                    <div>Pack</div>
                                    <div>{isAdminCreatingForClient ? "Unit ($)" : "Price ($)"}</div>
                                    <div>Additional Services</div>
                                    <div>Labels</div>
                                    <div>Remove</div>
                                  </div>
                                  {groupShipments.length === 0 ? (
                                    <div className="px-2 py-4 text-xs text-muted-foreground">
                                      No products selected yet.
                                    </div>
                                  ) : (
                                    groupShipments.map((shipment, shipmentIndex) => {
                                      const selectedProduct =
                                        availableInventory.find((item) => item.id === shipment.productId) ||
                                        inventory.find((item) => item.id === shipment.productId);
                                      const isPrepLine =
                                        Boolean(shipment.sourceInventoryRequestId) ||
                                        isPrepOutboundProductId(shipment.productId);
                                      const lineKey = getLineKey(groupIndex, shipmentIndex);
                                      const lineLabelState = labelStates[lineKey] || { items: [], isUploading: false };
                                      const selectedServices =
                                        form.watch(
                                          `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.selectedAdditionalServices`
                                        ) || [];
                                      const serviceQuantities =
                                        form.watch(
                                          `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.additionalServiceQuantities`
                                        ) || {};
                                      const labelForServiceKey = (key: string) =>
                                        additionalServicesCatalog.find((r) => r.key === key)?.name ?? key;
                                      const qtyUnitForKey = (key: string) => {
                                        if (key === "bubbleWrap") return "ft";
                                        if (key === "stickerRemoval") return "items";
                                        if (key === "warningLabels") return "labels";
                                        return "qty";
                                      };
                                      const selectedServicesDisplay = selectedServices.map((key: string) => {
                                        const qty = Math.max(1, Math.floor(Number(serviceQuantities[key]) || 1));
                                        return `${labelForServiceKey(key)} × ${qty}`;
                                      });
                                      const servicesPopupKey = `${popupKey}_line_${shipmentIndex}_additionalServicesInline`;
                                      const updateServices = (key: string, checked: boolean) => {
                                        const current =
                                          form.getValues(
                                            `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.selectedAdditionalServices`
                                          ) || [];
                                        const currentQty =
                                          form.getValues(
                                            `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.additionalServiceQuantities`
                                          ) || {};
                                        const next = checked
                                          ? Array.from(new Set([...current, key]))
                                          : current.filter((s: string) => s !== key);
                                        const nextQty = { ...currentQty };
                                        if (checked) {
                                          nextQty[key] = Math.max(1, Math.floor(Number(nextQty[key]) || 1));
                                        } else {
                                          delete nextQty[key];
                                        }
                                        form.setValue(
                                          `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.selectedAdditionalServices`,
                                          next,
                                          { shouldValidate: true }
                                        );
                                        form.setValue(
                                          `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.additionalServiceQuantities`,
                                          nextQty,
                                          { shouldValidate: true }
                                        );
                                      };
                                      const updateServiceQty = (key: string, raw: string) => {
                                        const n = Math.floor(Number(raw));
                                        const currentQty =
                                          form.getValues(
                                            `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.additionalServiceQuantities`
                                          ) || {};
                                        form.setValue(
                                          `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.additionalServiceQuantities`,
                                          {
                                            ...currentQty,
                                            [key]: Number.isFinite(n) && n > 0 ? n : 1,
                                          },
                                          { shouldValidate: true }
                                        );
                                      };

                                      const expiryLots = (() => {
                                        if (!selectedProduct) {
                                          return [] as Array<{ expiry: string; quantity: number }>;
                                        }
                                        // Prefer shippable inventory doc (expiry batches after quarantine holds).
                                        const invDoc =
                                          shippableInventory.find((item) => item.id === selectedProduct.id) ||
                                          selectedProduct;
                                        const fromFefo = fefoLotsForProduct(productFefoRows, {
                                          id: invDoc.id,
                                          sku: invDoc.sku,
                                          productName: invDoc.productName,
                                        });
                                        if (fromFefo.length > 0) return fromFefo;
                                        const fromBatches = Array.isArray(
                                          (invDoc as InventoryItem).expiryBatches
                                        )
                                          ? ((invDoc as InventoryItem).expiryBatches || [])
                                              .map((b) => ({
                                                expiry: String(b.expiry || "").trim(),
                                                quantity: Math.max(
                                                  0,
                                                  Math.floor(Number(b.quantity) || 0)
                                                ),
                                              }))
                                              .filter((b) => b.expiry && b.quantity > 0)
                                              .sort((a, b) => a.expiry.localeCompare(b.expiry))
                                          : [];
                                        if (fromBatches.length > 0) return fromBatches;
                                        return [];
                                      })();
                                      const lineRotation =
                                        form.watch(
                                          `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.stockRotationPolicy`
                                        ) || "auto";
                                      const lineQty = Math.max(
                                        1,
                                        Math.floor(
                                          Number(
                                            form.watch(
                                              `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.quantity`
                                            ) || 1
                                          ) || 1
                                        )
                                      );
                                      const linePackOf = Math.max(
                                        1,
                                        Math.floor(
                                          Number(
                                            form.watch(
                                              `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.packOf`
                                            ) || 1
                                          ) || 1
                                        )
                                      );
                                      const requiredUnits = lineQty * linePackOf;
                                      const availableQty = Math.max(
                                        0,
                                        Math.floor(Number(selectedProduct?.quantity) || 0)
                                      );
                                      const lineLotAllocations =
                                        (form.watch(
                                          `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.lotAllocations`
                                        ) as OutboundLotAllocationValue[] | undefined) || [];

                                      return (
                                        <div
                                          key={`${shipment.productId}-${shipmentIndex}`}
                                          className="grid grid-cols-1 gap-2 border-b px-2 py-3 sm:grid-cols-2 md:grid-cols-[220px_90px_90px_120px_250px_180px_120px] md:items-start md:py-2"
                                        >
                                          <div className="min-w-0 text-xs font-medium sm:col-span-2 md:col-span-1">
                                            <div className="truncate">
                                              {selectedProduct?.productName || "Unknown"}
                                              {isPrepLine ? (
                                                <span className="ml-1 text-[10px] font-normal text-amber-700">
                                                  (pre)
                                                </span>
                                              ) : null}
                                            </div>
                                            <span className="mt-0.5 block text-[10px] font-normal text-muted-foreground">
                                              Line {shipmentIndex + 1}
                                              {selectedProduct ? (
                                                <>
                                                  {" · "}
                                                  {isPrepLine
                                                    ? `Pending inbound: ${availableQty}`
                                                    : `In stock: ${availableQty}`}
                                                </>
                                              ) : null}
                                            </span>
                                            {!isPrepLine && expiryLots.length > 0 ? (
                                              <div className="mt-1.5 space-y-1">
                                                <Select
                                                  value={lineRotation}
                                                  onValueChange={(value) => {
                                                    form.setValue(
                                                      `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.stockRotationPolicy`,
                                                      value as "auto" | "fefo" | "fifo" | "manual",
                                                      { shouldValidate: true }
                                                    );
                                                    if (value !== "manual") {
                                                      form.setValue(
                                                        `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.lotAllocations`,
                                                        [],
                                                        { shouldValidate: true }
                                                      );
                                                    }
                                                  }}
                                                >
                                                  <SelectTrigger className="h-7 text-[10px]">
                                                    <SelectValue placeholder="Batch: Auto" />
                                                  </SelectTrigger>
                                                  <SelectContent>
                                                    <SelectItem value="auto">
                                                      Auto (FEFO if expiry)
                                                    </SelectItem>
                                                    <SelectItem value="fefo">FEFO — first expire</SelectItem>
                                                    <SelectItem value="fifo">FIFO — first received</SelectItem>
                                                    <SelectItem value="manual">Choose lots…</SelectItem>
                                                  </SelectContent>
                                                </Select>
                                                {lineRotation === "manual" ? (
                                                  <OutboundLotAllocationFields
                                                    lots={expiryLots}
                                                    requiredUnits={requiredUnits}
                                                    value={lineLotAllocations}
                                                    onChange={(next) =>
                                                      form.setValue(
                                                        `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.lotAllocations`,
                                                        next,
                                                        { shouldValidate: true }
                                                      )
                                                    }
                                                    onTotalsChange={({ totalUnits }) => {
                                                      if (totalUnits <= 0) return;
                                                      // Keep line qty×pack in sync with lot total (units as qty × pack 1).
                                                      form.setValue(
                                                        `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.quantity`,
                                                        totalUnits,
                                                        { shouldValidate: true }
                                                      );
                                                      form.setValue(
                                                        `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.packOf`,
                                                        1,
                                                        { shouldValidate: true }
                                                      );
                                                    }}
                                                  />
                                                ) : (
                                                  <p className="text-[10px] font-normal leading-snug text-muted-foreground">
                                                    Lots:{" "}
                                                    {expiryLots
                                                      .map((b) => `${b.expiry} (${b.quantity})`)
                                                      .join(" · ")}
                                                  </p>
                                                )}
                                              </div>
                                            ) : !isPrepLine ? (
                                              <p className="mt-1 text-[10px] font-normal text-muted-foreground">
                                                No expiry lots on file
                                              </p>
                                            ) : null}
                                          </div>
                                          <div className="min-w-0 space-y-1">
                                            <span className="text-[10px] text-muted-foreground md:hidden">Qty</span>
                                          <Input
                                            type="number"
                                            min="1"
                                            className="h-8 w-full"
                                            value={form.watch(`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.quantity`) || 1}
                                            onChange={(e) => {
                                              const value = Math.max(1, parseInt(e.target.value || "1", 10) || 1);
                                              form.setValue(
                                                `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.quantity`,
                                                value,
                                                { shouldValidate: true }
                                              );
                                            }}
                                          />
                                          {selectedProduct ? (
                                            <p
                                              className={`text-[10px] font-medium leading-tight ${
                                                requiredUnits > availableQty
                                                  ? "text-destructive"
                                                  : "text-muted-foreground"
                                              }`}
                                              title={
                                                isPrepLine
                                                  ? `Pending inbound: ${availableQty}`
                                                  : `In stock: ${availableQty}`
                                              }
                                            >
                                              {isPrepLine ? "Pending" : "Avail"} {availableQty}
                                              {linePackOf > 1 ? (
                                                <span className="font-normal text-muted-foreground">
                                                  {" "}
                                                  · need {requiredUnits}
                                                </span>
                                              ) : null}
                                            </p>
                                          ) : null}
                                          </div>
                                          <div className="min-w-0 space-y-1">
                                            <span className="text-[10px] text-muted-foreground md:hidden">Pack</span>
                                          <Input
                                            type="number"
                                            min="1"
                                            className="h-8 w-full"
                                            value={form.watch(`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.packOf`) || 1}
                                            onChange={(e) => {
                                              const value = Math.max(1, parseInt(e.target.value || "1", 10) || 1);
                                              form.setValue(
                                                `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.packOf`,
                                                value,
                                                { shouldValidate: true }
                                              );
                                            }}
                                            disabled={groupShipmentType !== "product"}
                                          />
                                          </div>
                                          <div className="min-w-0 space-y-1">
                                            <span className="text-[10px] text-muted-foreground md:hidden">
                                              {isAdminCreatingForClient ? "Unit ($)" : "Price ($)"}
                                            </span>
                                          {isAdminCreatingForClient ? (
                                            <Input
                                              type="number"
                                              min="0"
                                              step="0.01"
                                              className="h-8 w-full"
                                              value={
                                                form.watch(
                                                  `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.unitPrice`
                                                ) ?? ""
                                              }
                                              onChange={(e) =>
                                                setAdminManualUnitPrice(
                                                  groupIndex,
                                                  shipmentIndex,
                                                  e.target.value
                                                )
                                              }
                                            />
                                          ) : (
                                          <Input
                                            className="h-8 w-full"
                                            value={Number(
                                              form.watch(
                                                `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.totalPrice`
                                              ) || 0
                                            ).toFixed(2)}
                                            readOnly
                                          />
                                          )}
                                          </div>
                                          <div className="min-w-0 space-y-1 sm:col-span-2 md:col-span-1">
                                            <span className="text-[10px] text-muted-foreground md:hidden">
                                              Additional Services
                                            </span>
                                          <Dialog
                                            open={openPopups[servicesPopupKey] || false}
                                            onOpenChange={(open) =>
                                              setOpenPopups((prev) => ({ ...prev, [servicesPopupKey]: open }))
                                            }
                                          >
                                            <DialogTrigger asChild>
                                              <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                className="h-8 w-full justify-between text-xs"
                                              >
                                                <span className="truncate">
                                                  {selectedServicesDisplay.length > 0
                                                    ? selectedServicesDisplay.join(", ")
                                                    : "Select additional services"}
                                                </span>
                                                <ChevronDown className="ml-2 h-3.5 w-3.5 shrink-0 opacity-50" />
                                              </Button>
                                            </DialogTrigger>
                                            <DialogContent className="w-[calc(100vw-1.5rem)] max-w-md">
                                              <DialogHeader>
                                                <DialogTitle>Additional Services</DialogTitle>
                                                <DialogDescription>
                                                  Choose services and enter quantity for this product. Admin can still adjust on approval.
                                                </DialogDescription>
                                              </DialogHeader>
                                              <div className="max-h-[min(60vh,420px)] space-y-3 overflow-y-auto py-1 pr-1">
                                                {additionalServicesCatalog.map((svc) => {
                                                  const checked = selectedServices.includes(svc.key);
                                                  const qty = Math.max(
                                                    1,
                                                    Math.floor(Number(serviceQuantities[svc.key]) || 1)
                                                  );
                                                  return (
                                                    <div
                                                      key={svc.key}
                                                      className="space-y-2 rounded-md border p-2.5 text-sm"
                                                    >
                                                      <label className="flex items-start gap-2">
                                                        <Checkbox
                                                          checked={checked}
                                                          onCheckedChange={(c) =>
                                                            updateServices(svc.key, Boolean(c))
                                                          }
                                                        />
                                                        <span>
                                                          <span className="font-medium">{svc.name}</span>
                                                          <span className="block text-xs text-muted-foreground">
                                                            {svc.description || `Quantity (${qtyUnitForKey(svc.key)})`}
                                                          </span>
                                                          <span className="block text-xs text-muted-foreground">
                                                            Rate: ${Number(svc.price || 0).toFixed(2)}
                                                          </span>
                                                        </span>
                                                      </label>
                                                      {checked ? (
                                                        <Input
                                                          type="number"
                                                          min={1}
                                                          step={1}
                                                          className="h-8"
                                                          value={qty}
                                                          onChange={(e) =>
                                                            updateServiceQty(svc.key, e.target.value)
                                                          }
                                                          placeholder={`Qty (${qtyUnitForKey(svc.key)})`}
                                                        />
                                                      ) : null}
                                                    </div>
                                                  );
                                                })}
                                              </div>
                                            </DialogContent>
                                          </Dialog>
                                          </div>
                                          <div className="min-w-0 space-y-1 sm:col-span-2 md:col-span-1">
                                            <span className="text-[10px] text-muted-foreground md:hidden">
                                              Labels
                                            </span>
                                            <Input
                                              type="file"
                                              accept="image/*,application/pdf"
                                              multiple
                                              className="h-8 w-full text-[11px]"
                                              disabled={lineLabelState.isUploading || isLoading}
                                              onChange={(e) => {
                                                handleLabelSelect(lineKey, e).catch((error) => {
                                                  console.error("Unhandled error in handleLabelSelect:", error);
                                                  toast({
                                                    variant: "destructive",
                                                    title: "Error",
                                                    description: "Failed to process file selection. Please try again.",
                                                  });
                                                });
                                              }}
                                            />
                                            <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
                                              <span>{lineLabelState.items?.length ?? 0} file(s)</span>
                                              {(lineLabelState.items?.length ?? 0) > 0 && (
                                                <Button
                                                  type="button"
                                                  variant="ghost"
                                                  size="sm"
                                                  className="h-6 px-2 text-[11px]"
                                                  onClick={() => handleRemoveLabel(lineKey)}
                                                  disabled={lineLabelState.isUploading || isLoading}
                                                >
                                                  Clear
                                                </Button>
                                              )}
                                            </div>
                                            {canBuyLabels ? (
                                              <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                className="h-7 w-full gap-1 px-2 text-[11px]"
                                                onClick={() => handleBuyLabelForShipment(shipment)}
                                              >
                                                <Tag className="h-3 w-3" />
                                                Buy Label
                                              </Button>
                                            ) : null}
                                          </div>
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="h-8 justify-self-start text-destructive hover:text-destructive md:justify-self-auto"
                                            onClick={() => {
                                              handleRemoveShipmentLine(groupIndex, shipmentIndex);
                                              const currentShipments = form.getValues(
                                                `shipmentGroups.${groupIndex}.shipments`
                                              );
                                              const updated = currentShipments.filter((_, i) => i !== shipmentIndex);
                                              form.setValue(`shipmentGroups.${groupIndex}.shipments`, updated);
                                            }}
                                          >
                                            Remove
                                          </Button>
                                        </div>
                                      );
                                    })
                                  )}
                                </div>
                              </div>
                            </div>

                            <div className="flex justify-stretch sm:justify-end">
                              <Button
                                type="button"
                                className="w-full sm:w-auto"
                                onClick={() => closePopup(popupKey, 'products')}
                              >
                                Save and Close
                              </Button>
                            </div>
                          </div>
                        </DialogContent>
                      </Dialog>
                    </FormItem>

                    {/* Date */}
                      <FormField
                        control={form.control}
                      name={`shipmentGroups.${groupIndex}.date`}
                        render={({ field }) => (
                        <FormItem className="order-3 w-full min-w-0 space-y-1 lg:w-[170px] lg:shrink-0">
                          <FormLabel className="text-[11px] text-muted-foreground">Shipping Date</FormLabel>
                          <div className="w-full">
                            <DatePicker date={field.value} setDate={field.onChange} />
                          </div>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    {/* Shipment Preference */}
                    <FormField
                      control={form.control}
                      name={`shipmentGroups.${groupIndex}.shipmentPreference`}
                      render={({ field }) => (
                        <FormItem className="order-4 w-full min-w-0 space-y-1 lg:w-[150px] lg:shrink-0">
                          <FormLabel className="text-[11px] text-muted-foreground">Shipment Preference *</FormLabel>
                          <Dialog
                            open={openPopups[`${popupKey}_shipmentPreference`] || false}
                            onOpenChange={(open) => {
                              if (open) {
                                setOpenPopups((prev) => ({ ...prev, [`${popupKey}_shipmentPreference`]: true }));
                              } else {
                                closePopup(popupKey, "shipmentPreference");
                              }
                            }}
                          >
                              <DialogTrigger asChild>
                                <Button
                                  type="button"
                                  variant="outline"
                                  className="h-8 w-full justify-between"
                                onClick={() => togglePopup(popupKey, "shipmentPreference")}
                              >
                                <span className="truncate">
                                  {field.value
                                    ? formatShipmentPreferenceLabel(field.value)
                                    : "Select"}
                                </span>
                                  <ChevronDown className="h-4 w-4 opacity-50 flex-shrink-0 ml-1" />
                                </Button>
                              </DialogTrigger>
                              <DialogContent>
                                <DialogHeader>
                                <DialogTitle>Shipment Preference</DialogTitle>
                                <DialogDescription>
                                  How should this outbound shipment be packed for fulfillment?
                                </DialogDescription>
                                </DialogHeader>
                                <div className="space-y-2 py-4">
                                {(["box", "pallet"] as const).map((pref) => (
                                  <Button
                                    key={pref}
                                    type="button"
                                    variant={field.value === pref ? "default" : "outline"}
                                    className="w-full justify-start"
                                    onClick={() => {
                                      field.onChange(pref);
                                      closePopup(popupKey, "shipmentPreference");
                                    }}
                                  >
                                    {formatShipmentPreferenceLabel(pref)}
                                  </Button>
                                ))}
                                </div>
                              </DialogContent>
                            </Dialog>
                          <FormMessage />
                        </FormItem>
                      )}
                    />

                    {/* Remarks */}
                    <FormField
                      control={form.control}
                      name={`shipmentGroups.${groupIndex}.remarks`}
                      render={({ field }) => (
                        <FormItem className="order-5 w-full min-w-0 space-y-1 sm:col-span-2 lg:w-[260px] lg:shrink-0 lg:col-span-1">
                          <FormLabel className="text-[11px] text-muted-foreground flex items-center gap-1">
                            Remarks (Optional)
                            <span
                              className="inline-flex h-4 w-4 items-center justify-center rounded-full border text-[10px] font-semibold text-muted-foreground"
                              title="Add handling notes for admin. For Custom items, mention any missing size/weight details here."
                            >
                              ?
                            </span>
                          </FormLabel>
                          <FormControl>
                            <Input placeholder="Remarks (optional)" {...field} className="h-8 w-full" />
                          </FormControl>
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                          </div>

                          {/* Whole-request additional services (in addition to per-line) */}
                          <FormField
                            control={form.control}
                            name={`shipmentGroups.${groupIndex}.requestSelectedAdditionalServices`}
                            render={({ field }) => {
                              const selected = Array.isArray(field.value) ? field.value : [];
                              const qtyMap =
                                form.watch(
                                  `shipmentGroups.${groupIndex}.requestAdditionalServiceQuantities`
                                ) || {};
                              return (
                                <FormItem className="mt-2 space-y-2 rounded-md border border-amber-200/70 bg-amber-50/30 p-2">
                                  <FormLabel className="text-[11px] font-medium text-amber-950">
                                    Additional services for whole request (optional)
                                  </FormLabel>
                                  <p className="text-[10px] text-muted-foreground">
                                    Applies once to this outbound. You can still add services on
                                    individual product lines above.
                                  </p>
                                  <div className="flex flex-wrap gap-2">
                                    {additionalServicesCatalog.map((svc) => {
                                      const checked = selected.includes(svc.key);
                                      return (
                                        <label
                                          key={svc.key}
                                          className="inline-flex items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-[11px]"
                                        >
                                          <input
                                            type="checkbox"
                                            className="h-3.5 w-3.5"
                                            checked={checked}
                                            onChange={(e) => {
                                              const next = e.target.checked
                                                ? Array.from(new Set([...selected, svc.key]))
                                                : selected.filter((k) => k !== svc.key);
                                              field.onChange(next);
                                              const nextQty = { ...(qtyMap || {}) } as Record<
                                                string,
                                                number
                                              >;
                                              if (e.target.checked) {
                                                nextQty[svc.key] = Math.max(
                                                  1,
                                                  Number(nextQty[svc.key]) || 1
                                                );
                                              } else {
                                                delete nextQty[svc.key];
                                              }
                                              form.setValue(
                                                `shipmentGroups.${groupIndex}.requestAdditionalServiceQuantities`,
                                                nextQty
                                              );
                                            }}
                                          />
                                          <span>{svc.name}</span>
                                          {checked ? (
                                            <Input
                                              type="number"
                                              min={1}
                                              className="h-6 w-14 text-[11px]"
                                              value={Number(qtyMap?.[svc.key]) || 1}
                                              onChange={(e) => {
                                                const n = Math.max(
                                                  1,
                                                  Math.floor(Number(e.target.value) || 1)
                                                );
                                                form.setValue(
                                                  `shipmentGroups.${groupIndex}.requestAdditionalServiceQuantities`,
                                                  {
                                                    ...(qtyMap || {}),
                                                    [svc.key]: n,
                                                  }
                                                );
                                              }}
                                            />
                                          ) : null}
                                        </label>
                                      );
                                    })}
                                  </div>
                                  <FormMessage />
                                </FormItem>
                              );
                            }}
                          />

                          <div className="rounded-md border bg-muted/20 px-2 py-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {groupShipments.length > 0 ? (
                                groupShipments.map((shipment, shipmentIndex) => {
                                  const summaryProduct =
                                    availableInventory.find((item) => item.id === shipment.productId) ||
                                    inventory.find((item) => item.id === shipment.productId);
                                  const lineEditorPopupKey = `${popupKey}_line_${shipmentIndex}_editor`;
                                  return (
                                    <Button
                                      key={`${shipment.productId}-${shipmentIndex}`}
                                      type="button"
                                      variant="secondary"
                                      size="sm"
                                      className="h-7 max-w-full shrink-0 px-2 text-xs"
                                      onClick={() =>
                                        setOpenPopups((prev) => ({
                                          ...prev,
                                          [lineEditorPopupKey]: true,
                                        }))
                                      }
                                    >
                                      <span className="truncate">
                                        {summaryProduct?.productName || "Line item"}
                                        {groupShipmentType === "product"
                                          ? ` · pack ${Math.max(1, Number(shipment.packOf) || 1)}`
                                          : ""}
                                      </span>
                                    </Button>
                                  );
                                })
                              ) : (
                                <span className="px-1 text-[11px] text-muted-foreground">
                                  No products selected
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>

                  {groupShipmentType === "product" && groupShipments.length > 0 ? (
                    <div className="mt-3 space-y-2">
                      <BoxSuggestionCard lines={boxSuggestionLines} />
                      {canBuyLabels ? (
                        <div className="flex flex-wrap gap-2">
                          {groupShipments.map((shipment, shipmentIndex) => {
                            const lineProduct =
                              availableInventory.find((item) => item.id === shipment.productId) ||
                              inventory.find((item) => item.id === shipment.productId);
                            const label =
                              lineProduct?.productName ||
                              `Line ${shipmentIndex + 1}`;
                            return (
                              <Button
                                key={`buy-label-${shipment.productId}-${shipmentIndex}`}
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-8 gap-1 text-xs"
                                onClick={() => handleBuyLabelForShipment(shipment)}
                              >
                                <Tag className="h-3.5 w-3.5" />
                                Buy Label
                                <span className="max-w-[140px] truncate text-muted-foreground">
                                  · {label}
                                </span>
                              </Button>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Selected Products Details */}
                  {groupShipments.length > 0 ? (
                    <div className="hidden">
                      <div className="mb-1 text-xs font-medium text-muted-foreground">Selected Products (single-line view)</div>
                      <div className="overflow-x-scroll">
                        <div className="flex min-w-max items-center gap-2 pb-1">
                      {groupShipments.map((shipment, shipmentIndex) => {
                        const product =
                          availableInventory.find((item) => item.id === shipment.productId) ||
                          inventory.find((item) => item.id === shipment.productId);
                        const quantity = form.watch(`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.quantity`) || 0;
                        const packOf = form.watch(`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.packOf`) || 1;
                        const totalUnits = quantity * packOf;
                        const availableStock = product?.quantity || 0;
                        const lineProductType = form.watch(`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.productType`);
                        const lineProductTypePopupKey = `${popupKey}_line_${shipmentIndex}_productType`;
                        const lineEditorPopupKey = `${popupKey}_line_${shipmentIndex}_editor`;
                        const lineKey = getLineKey(groupIndex, shipmentIndex);
                        const lineLabelState = labelStates[lineKey] || { items: [], isUploading: false };
                        const lineLabelsCount = lineLabelState.items?.length ?? 0;
                        const lineServicesCount = shipment.selectedAdditionalServices?.length ?? 0;
                        const linePrice = Number(shipment.totalPrice || 0);

                        return (
                          <div
                            key={`${shipment.productId}-${shipmentIndex}`}
                            className="shrink-0 rounded-md border bg-muted/20 px-2 py-1"
                          >
                            <div className="mouse-h-scroll">
                              <div className="flex min-w-max items-center gap-3">
                                <div className="min-w-[180px] shrink-0 text-xs font-medium text-foreground">
                                  {product?.productName}
                                </div>
                                <div className="min-w-[120px] shrink-0 text-xs text-muted-foreground">
                                  Stock: <span className="font-medium text-foreground">{availableStock}</span>
                                </div>
                                <div className="min-w-[180px] shrink-0 text-xs text-muted-foreground">
                                  Type: <span className="font-medium text-foreground">{lineProductType || "N/A"}</span>
                                </div>
                                <div className="min-w-[100px] shrink-0 text-xs text-muted-foreground">
                                  Qty: <span className="font-medium text-foreground">{quantity}</span>
                                </div>
                                {groupShipmentType === "product" && (
                                  <div className="min-w-[110px] shrink-0 text-xs text-muted-foreground">
                                    Pack: <span className="font-medium text-foreground">{packOf}</span>
                                  </div>
                                )}
                                <div className="min-w-[120px] shrink-0 text-xs text-muted-foreground">
                                  Units: <span className="font-medium text-foreground">{totalUnits}</span>
                                </div>
                                <div className="min-w-[130px] shrink-0 text-xs text-muted-foreground">
                                  Price: <span className="font-medium text-foreground">${linePrice.toFixed(2)}</span>
                                </div>
                                <div className="min-w-[130px] shrink-0 text-xs text-muted-foreground">
                                  Labels: <span className="font-medium text-foreground">{lineLabelsCount}</span>
                                </div>
                                <div className="min-w-[140px] shrink-0 text-xs text-muted-foreground">
                                  Services: <span className="font-medium text-foreground">{lineServicesCount}</span>
                                </div>
                                <Dialog
                                  open={openPopups[lineEditorPopupKey] || false}
                                  onOpenChange={(open) => {
                                    setOpenPopups((prev) => ({ ...prev, [lineEditorPopupKey]: open }));
                                  }}
                                >
                                  <DialogTrigger asChild>
                                    <Button type="button" variant="outline" size="sm" className="shrink-0">
                                      Edit line details
                                    </Button>
                                  </DialogTrigger>
                                  <DialogContent className="w-[calc(100vw-1.5rem)] max-w-5xl p-4 sm:p-6">
                                    <DialogHeader>
                                      <DialogTitle className="pr-6 text-base sm:text-lg">
                                        Line details - {product?.productName}
                                      </DialogTitle>
                                      <DialogDescription>
                                        Update quantity, pricing details, labels, and additional services for this line.
                                      </DialogDescription>
                                    </DialogHeader>
                                    <div className="max-h-[70vh] overflow-auto mouse-h-scroll">
                                      <div className="flex min-w-0 flex-col items-stretch gap-3 pb-1 sm:min-w-max sm:flex-row sm:items-end sm:gap-2">
                                {groupShipmentType === "product" && (
                                  <>
                                    <FormField
                                      control={form.control}
                                      name={`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.productType` as const}
                                      render={({ field }) => (
                                        <FormItem className="w-full min-w-0 shrink-0 sm:w-[320px]">
                                          <FormLabel className="text-xs">Product type / dimension *</FormLabel>
                                          <Dialog
                                            open={openPopups[lineProductTypePopupKey] || false}
                                            onOpenChange={(open) => {
                                              setOpenPopups((prev) => ({ ...prev, [lineProductTypePopupKey]: open }));
                                            }}
                                          >
                                            <DialogTrigger asChild>
                                              <Button type="button" variant="outline" className="w-full max-w-md justify-between">
                                                <span className="truncate">
                                                  {field.value === "Standard"
                                                    ? "Standard (6×6×6) - <3lbs"
                                                      : field.value === "Custom"
                                                        ? "Custom"
                                                        : "Select"}
                                                </span>
                                                <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
                                              </Button>
                                            </DialogTrigger>
                                            <DialogContent>
                                              <DialogHeader>
                                                <DialogTitle>Product type / dimension</DialogTitle>
                                                <DialogDescription>
                                                  Applies to this line only. Submit splits requests by type.
                                                </DialogDescription>
                                              </DialogHeader>
                                              <div className="space-y-2 py-2">
                                                {(["Standard", "Custom"] as const).map((opt) => (
                                                  <Button
                                                    key={opt}
                                                    type="button"
                                                    variant={field.value === opt ? "default" : "outline"}
                                                    className="w-full justify-start"
                                                    onClick={() => {
                                                      field.onChange(opt);
                                                      if (opt !== "Custom") {
                                                        form.setValue(
                                                          `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.customDimensions`,
                                                          undefined
                                                        );
                                                      }
                                                      setOpenPopups((prev) => ({
                                                        ...prev,
                                                        [lineProductTypePopupKey]: false,
                                                      }));
                                                    }}
                                                  >
                                                    {opt === "Standard"
                                                      ? "Standard (6×6×6) - <3lbs"
                                                        : "Custom"}
                                                  </Button>
                                                ))}
                                              </div>
                                            </DialogContent>
                                          </Dialog>
                                          <FormMessage />
                                        </FormItem>
                                      )}
                                    />

                                    {lineProductType === "Custom" && (
                                      <FormField
                                        control={form.control}
                                        name={`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.customDimensions` as const}
                                        render={({ field }) => (
                                          <FormItem className="w-full min-w-0 shrink-0 sm:w-[280px]">
                                            <FormLabel className="text-xs flex items-center gap-1">
                                              Custom dimensions (Optional)
                                              <span
                                                className="inline-flex h-4 w-4 items-center justify-center rounded-full border text-[10px] font-semibold text-muted-foreground"
                                                title="If dimensions are unknown or approximate, submit anyway. Admin will correct dimensions, set pricing, and guide next step."
                                              >
                                                ?
                                              </span>
                                            </FormLabel>
                                            <FormControl>
                                              <Textarea
                                                placeholder="Length × width × height (in), weight (lbs), etc."
                                                className="min-h-[72px] text-sm"
                                                {...field}
                                              />
                                            </FormControl>
                                            <FormDescription className="text-[10px]">
                                              If unknown, leave blank. Admin can review and add dimensions before final charge.
                                            </FormDescription>
                                            <FormMessage />
                                          </FormItem>
                                        )}
                                      />
                                    )}
                                  </>
                                )}

                                <FormField
                                  control={form.control}
                                  name={`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.quantity` as const}
                                  render={({ field }) => (
                                    <FormItem className="w-full min-w-0 shrink-0 sm:w-[120px]">
                                      <FormLabel className="text-xs">Qty</FormLabel>
                                      <FormControl>
                                        <Input
                                          type="number"
                                          min="1"
                                          className="h-8"
                                          {...field}
                                          onChange={(e) => {
                                            const value = parseInt(e.target.value) || 0;
                                            field.onChange(value);
                                          }}
                                        />
                                      </FormControl>
                                      {totalUnits > availableStock && (
                                        <p className="text-xs font-medium text-destructive">Insufficient stock!</p>
                                      )}
                                      <FormMessage />
                                    </FormItem>
                                  )}
                                />

                                {groupShipmentType === "product" && (
                                  <FormField
                                    control={form.control}
                                    name={`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.packOf` as const}
                                    render={({ field }) => (
                                      <FormItem className="w-full min-w-0 shrink-0 sm:w-[120px]">
                                        <FormLabel className="text-xs">Pack Of</FormLabel>
                                        <FormControl>
                                          <Input
                                            type="number"
                                            min="1"
                                            className="h-8"
                                            {...field}
                                            onChange={(e) => {
                                              const value = parseInt(e.target.value) || 1;
                                              field.onChange(value);
                                            }}
                                          />
                                        </FormControl>
                                        <FormMessage />
                                      </FormItem>
                                    )}
                                  />
                                )}

                                {isAdminCreatingForClient ? (
                                  <>
                                    <FormField
                                      control={form.control}
                                      name={`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.unitPrice` as const}
                                      render={({ field }) => (
                                        <FormItem className="w-full min-w-0 shrink-0 sm:w-[140px]">
                                          <FormLabel className="text-xs">Unit ($)</FormLabel>
                                          <FormControl>
                                            <Input
                                              type="number"
                                              min="0"
                                              step="0.01"
                                              className="h-8 [appearance:textfield]"
                                              value={field.value ?? ""}
                                              onChange={(e) =>
                                                setAdminManualUnitPrice(
                                                  groupIndex,
                                                  shipmentIndex,
                                                  e.target.value
                                                )
                                              }
                                            />
                                          </FormControl>
                                          <FormMessage />
                                        </FormItem>
                                      )}
                                    />
                                    <FormField
                                      control={form.control}
                                      name={`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.totalPrice` as const}
                                      render={({ field }) => (
                                        <FormItem className="w-full min-w-0 shrink-0 sm:w-[140px]">
                                          <FormLabel className="text-xs">Line total ($)</FormLabel>
                                          <FormControl>
                                            <Input
                                              type="text"
                                              className="h-8 [appearance:textfield]"
                                              readOnly
                                              value={Number(field.value || 0).toFixed(2)}
                                            />
                                          </FormControl>
                                          <FormMessage />
                                        </FormItem>
                                      )}
                                    />
                                  </>
                                ) : (
                                  <>
                                <FormField
                                  control={form.control}
                                  name={`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.totalPrice` as const}
                                  render={({ field }) => {
                                    if (groupShipmentType === "product" && lineProductType === "Custom") {
                                      return (
                                        <FormItem className="w-full min-w-0 shrink-0 sm:w-[180px]">
                                          <FormLabel className="text-xs">Price ($)</FormLabel>
                                          <FormControl>
                                            <Input
                                              type="text"
                                              className="h-8 [appearance:textfield]"
                                              readOnly
                                              value={"1.00"}
                                            />
                                          </FormControl>
                                          <div className="mt-2 rounded-md border-2 border-blue-200 border-dashed bg-blue-50 p-2">
                                            <p className="text-center text-xs font-medium text-blue-700">
                                              Admin can review your request and then charge
                                            </p>
                                          </div>
                                          <FormMessage />
                                        </FormItem>
                                      );
                                    }

                                    const lineQuantity =
                                          form.watch(
                                            `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.quantity`
                                          ) || 0;
                                        const unitPrice =
                                          form.watch(
                                            `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.unitPrice`
                                          ) || 0;

                                    let calculatedTotal = 0;
                                        if (unitPrice > 0 && lineQuantity > 0) {
                                      calculatedTotal = parseFloat((unitPrice * lineQuantity).toFixed(2));
                                    }

                                    const displayValue = calculatedTotal > 0 ? calculatedTotal : field.value || 0;
                                    const formattedValue =
                                      typeof displayValue === "number"
                                        ? displayValue.toFixed(2)
                                        : parseFloat(displayValue || 0).toFixed(2);

                                    return (
                                      <FormItem className="w-full min-w-0 shrink-0 sm:w-[180px]">
                                        <FormLabel className="text-xs">Price ($)</FormLabel>
                                        <FormControl>
                                          <Input
                                            type="text"
                                            placeholder="Auto"
                                            className="h-8 [appearance:textfield]"
                                            readOnly
                                            value={formattedValue}
                                          />
                                        </FormControl>
                                        <FormMessage />
                                      </FormItem>
                                    );
                                  }}
                                />

                                <FormField
                                  control={form.control}
                                  name={`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.unitPrice` as const}
                                  render={({ field }) => (
                                    <input type="hidden" {...field} value={field.value ?? ""} />
                                  )}
                                />
                                  </>
                                )}

                                <div className="w-full min-w-0 shrink-0 sm:w-[460px]">
                                  <FormLabel className="mb-1 block text-xs text-muted-foreground">
                                    Upload Shipping Label(s) (Optional)
                                  </FormLabel>
                                  <div className="overflow-x-auto mouse-h-scroll">
                                    <div className="flex min-w-0 flex-wrap items-center gap-2 pb-1 sm:min-w-max sm:flex-nowrap">
                                      <Input
                                        type="file"
                                        accept="image/*,application/pdf"
                                        multiple
                                        onChange={(e) => {
                                          handleLabelSelect(lineKey, e).catch((error) => {
                                            console.error("Unhandled error in handleLabelSelect:", error);
                                            toast({
                                              variant: "destructive",
                                              title: "Error",
                                              description: "Failed to process file selection. Please try again.",
                                            });
                                          });
                                        }}
                                        className="w-full shrink-0 sm:w-[190px]"
                                        disabled={lineLabelState.isUploading || isLoading}
                                      />

                                      {(lineLabelState.items?.length ?? 0) > 0 && (
                                        <>
                                          {lineLabelState.items.map((item, itemIdx) => (
                                            <div
                                              key={itemIdx}
                                              className="flex shrink-0 items-center gap-1.5 rounded border bg-muted/40 px-2 py-1"
                                            >
                                              {item.preview ? (
                                                <img
                                                  src={item.preview}
                                                  alt=""
                                                  className="h-6 w-6 rounded object-cover"
                                                />
                                              ) : (
                                                <ImageIcon className="h-5 w-5 text-muted-foreground" />
                                              )}
                                              <span
                                                className="max-w-[100px] truncate text-xs"
                                                title={item.file.name}
                                              >
                                                {item.file.name}
                                              </span>
                                              {item.uploadedUrl ? (
                                                <span className="text-xs text-green-600">Uploaded</span>
                                              ) : null}
                                              <Button
                                                type="button"
                                                variant="ghost"
                                                size="sm"
                                                className="h-5 w-5 p-0"
                                                onClick={() => handleRemoveLabel(lineKey, itemIdx)}
                                                disabled={lineLabelState.isUploading || isLoading}
                                              >
                                                <X className="h-3 w-3" />
                                              </Button>
                                            </div>
                                          ))}

                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="shrink-0 text-xs"
                                            onClick={() => handleRemoveLabel(lineKey)}
                                            disabled={lineLabelState.isUploading || isLoading}
                                          >
                                            Clear all
                                          </Button>
                                        </>
                                      )}

                                      {lineLabelState.isUploading && (
                                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
                                      )}
                                    </div>
                                  </div>
                                </div>

                                <div className="w-full min-w-0 shrink-0 sm:w-[260px]">
                                  <FormField
                                    control={form.control}
                                    name={`shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.selectedAdditionalServices` as const}
                                    render={({ field }) => {
                                      const selectedServices = field.value || [];
                                      const serviceQuantities =
                                        form.watch(
                                          `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.additionalServiceQuantities`
                                        ) || {};
                                      const labelForKey = (key: string) =>
                                        additionalServicesCatalog.find((r) => r.key === key)?.name ?? key;
                                      const qtyUnitForKey = (key: string) => {
                                        if (key === "bubbleWrap") return "ft";
                                        if (key === "stickerRemoval") return "items";
                                        if (key === "warningLabels") return "labels";
                                        return "qty";
                                      };
                                      const selectedServicesDisplay = selectedServices.map((key: string) => {
                                        const qty = Math.max(1, Math.floor(Number(serviceQuantities[key]) || 1));
                                        return `${labelForKey(key)} × ${qty}`;
                                      });
                                      const displayText =
                                        selectedServicesDisplay.length > 0
                                          ? selectedServicesDisplay.join(", ")
                                          : "Select (optional)";
                                      const productPopupKey = `${popupKey}_product_${shipmentIndex}_additionalServices`;
                                      const setServiceQty = (key: string, raw: string) => {
                                        const n = Math.floor(Number(raw));
                                        const currentQty =
                                          form.getValues(
                                            `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.additionalServiceQuantities`
                                          ) || {};
                                        form.setValue(
                                          `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.additionalServiceQuantities`,
                                          {
                                            ...currentQty,
                                            [key]: Number.isFinite(n) && n > 0 ? n : 1,
                                          },
                                          { shouldValidate: true }
                                        );
                                      };

                                      return (
                                        <FormItem>
                                          <FormLabel className="text-xs font-medium">
                                            Additional Services (Optional)
                                          </FormLabel>
                                          <Dialog
                                            open={openPopups[productPopupKey] || false}
                                            onOpenChange={(open) => {
                                              setOpenPopups((prev) => ({
                                                ...prev,
                                                [productPopupKey]: open,
                                              }));
                                            }}
                                          >
                                            <DialogTrigger asChild>
                                              <Button
                                                type="button"
                                                variant="outline"
                                                className="w-full justify-between"
                                                onClick={() => {
                                                  setOpenPopups((prev) => ({
                                                    ...prev,
                                                    [productPopupKey]: !prev[productPopupKey],
                                                  }));
                                                }}
                                              >
                                                <span className="truncate">{displayText}</span>
                                                <ChevronDown className="h-4 w-4 opacity-50" />
                                              </Button>
                                            </DialogTrigger>
                                            <DialogContent>
                                              <DialogHeader>
                                                <DialogTitle>
                                                  Additional Services for {product?.productName}
                                                </DialogTitle>
                                                <DialogDescription>
                                                  Select services and enter quantity for this product. Admin can still
                                                  adjust quantities and pricing on approval.
                                                </DialogDescription>
                                              </DialogHeader>
                                              <div className="max-h-[min(60vh,420px)] space-y-4 overflow-y-auto py-2 pr-1">
                                                {additionalServicesCatalog.map((svc) => {
                                                  const checked = selectedServices.includes(svc.key);
                                                  const qty = Math.max(
                                                    1,
                                                    Math.floor(Number(serviceQuantities[svc.key]) || 1)
                                                  );
                                                  return (
                                                    <FormItem
                                                      key={svc.key}
                                                      className="space-y-2 rounded-md border p-3"
                                                    >
                                                      <div className="flex flex-row items-start space-x-3 space-y-0">
                                                        <FormControl>
                                                          <Checkbox
                                                            checked={checked}
                                                            onCheckedChange={(c) => {
                                                              const current = field.value || [];
                                                              const currentQty =
                                                                form.getValues(
                                                                  `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.additionalServiceQuantities`
                                                                ) || {};
                                                              if (c) {
                                                                field.onChange(
                                                                  Array.from(new Set([...current, svc.key]))
                                                                );
                                                                form.setValue(
                                                                  `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.additionalServiceQuantities`,
                                                                  {
                                                                    ...currentQty,
                                                                    [svc.key]: Math.max(
                                                                      1,
                                                                      Math.floor(Number(currentQty[svc.key]) || 1)
                                                                    ),
                                                                  },
                                                                  { shouldValidate: true }
                                                                );
                                                              } else {
                                                                field.onChange(
                                                                  current.filter((s: string) => s !== svc.key)
                                                                );
                                                                const nextQty = { ...currentQty };
                                                                delete nextQty[svc.key];
                                                                form.setValue(
                                                                  `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.additionalServiceQuantities`,
                                                                  nextQty,
                                                                  { shouldValidate: true }
                                                                );
                                                              }
                                                            }}
                                                          />
                                                        </FormControl>
                                                        <div className="space-y-1 leading-none">
                                                          <FormLabel>{svc.name}</FormLabel>
                                                          <p className="text-xs text-muted-foreground">
                                                            {svc.description ||
                                                              `Quantity (${qtyUnitForKey(svc.key)})`}
                                                          </p>
                                                          <p className="text-xs text-muted-foreground">
                                                            Rate: ${Number(svc.price || 0).toFixed(2)}
                                                          </p>
                                                        </div>
                                                      </div>
                                                      {checked ? (
                                                        <Input
                                                          type="number"
                                                          min={1}
                                                          step={1}
                                                          className="h-9"
                                                          value={qty}
                                                          onChange={(e) =>
                                                            setServiceQty(svc.key, e.target.value)
                                                          }
                                                          placeholder={`Qty (${qtyUnitForKey(svc.key)})`}
                                                        />
                                                      ) : null}
                                                    </FormItem>
                                                  );
                                                })}
                                                <div className="flex justify-end gap-2 pt-2">
                                                  <Button
                                                    type="button"
                                                    variant="ghost"
                                                    onClick={() => {
                                                      field.onChange([]);
                                                      form.setValue(
                                                        `shipmentGroups.${groupIndex}.shipments.${shipmentIndex}.additionalServiceQuantities`,
                                                        {},
                                                        { shouldValidate: true }
                                                      );
                                                      setOpenPopups((prev) => ({
                                                        ...prev,
                                                        [productPopupKey]: false,
                                                      }));
                                                    }}
                                                  >
                                                    Clear All
                                                  </Button>
                                                  <Button
                                                    type="button"
                                                    onClick={() =>
                                                      setOpenPopups((prev) => ({
                                                        ...prev,
                                                        [productPopupKey]: false,
                                                      }))
                                                    }
                                                  >
                                                    Done
                                                  </Button>
                                                </div>
                                              </div>
                                            </DialogContent>
                                          </Dialog>
                                          <FormMessage />
                                        </FormItem>
                                      );
                                    }}
                                  />
                                </div>
                                      </div>
                                    </div>
                                  </DialogContent>
                                </Dialog>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 w-7 shrink-0 p-0"
                                  onClick={() => {
                                    handleRemoveShipmentLine(groupIndex, shipmentIndex);
                                    const currentShipments = form.getValues(`shipmentGroups.${groupIndex}.shipments`);
                                    const updated = currentShipments.filter((_, i) => i !== shipmentIndex);
                                    form.setValue(`shipmentGroups.${groupIndex}.shipments`, updated);
                                  }}
                                >
                                  <X className="h-3 w-3" />
                                </Button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                        </div>
                      </div>
                    </div>
                  ) : null}
                  </div>
                </AccordionContent>
              </AccordionItem>
            );
          })}
          </Accordion>

          {shipmentGroups.length > 0 && (() => {
            const allGroups = form.watch("shipmentGroups") as any[] | undefined;
            const groupBreakdowns = (allGroups || []).map((g) => {
              const shipments = g?.shipments || [];
              const products = shipmentsProductsTotal(shipments);
              const services = shipmentsAdditionalServicesTotal(
                shipments,
                additionalServicesCatalog
              );
              return {
                products,
                services,
                total: products + services,
                productsCount: shipments.length as number,
              };
            });
            const productsGrand = groupBreakdowns.reduce((a, b) => a + b.products, 0);
            const servicesGrand = groupBreakdowns.reduce((a, b) => a + b.services, 0);
            const grandTotal = productsGrand + servicesGrand;
            return (
              <Card className="border-2 border-primary/30 bg-primary/5">
                <CardContent className="p-4 sm:p-5">
                  <div className="space-y-2">
                    {groupBreakdowns.map((row, idx) => (
                        <div
                          key={idx}
                          className="flex items-center justify-between text-sm"
                        >
                          <span className="text-muted-foreground">
                            Shipment {idx + 1}
                            <span className="ml-2 text-xs">
                              ({row.productsCount} product{row.productsCount === 1 ? "" : "s"}
                              {row.services > 0
                                ? ` · services $${row.services.toFixed(2)}`
                                : ""}
                              )
                            </span>
                          </span>
                          <span className="font-medium tabular-nums">${row.total.toFixed(2)}</span>
                        </div>
                    ))}
                    {servicesGrand > 0 ? (
                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span>Additional services</span>
                        <span className="tabular-nums">${servicesGrand.toFixed(2)}</span>
                      </div>
                    ) : null}
                    <div className="border-t border-primary/30 pt-2 flex items-center justify-between">
                      <span className="text-base font-semibold">Grand Total</span>
                      <span className="text-lg font-bold tabular-nums text-primary">
                        ${grandTotal.toFixed(2)}
                      </span>
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })()}

          {extraBeforeSubmit ? <div className="min-w-0 pt-1">{extraBeforeSubmit}</div> : null}

          <div className="flex justify-stretch gap-3 sm:justify-end">
            <Button
              type="submit"
              disabled={isLoading || shipmentGroups.length === 0}
              className={`min-h-11 w-full sm:w-auto ${isQuickShip ? "bg-cyan-600 hover:bg-cyan-700" : ""}`}
            >
              {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {isQuickShip ? "Quick Ship now" : "Submit All Shipment Requests"}
            </Button>
          </div>
        </form>
      </Form>
    </div>
  );
}

