"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import * as z from "zod";
import { addDoc, collection, query, where, getDocs } from "firebase/firestore";
import { useState, useEffect, useMemo, type ChangeEvent, type ReactNode } from "react";
import { Timestamp } from "firebase/firestore";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useToast } from "@/hooks/use-toast";
import { db } from "@/lib/firebase";
import { Archive, Boxes, ChevronDown, CircleHelp, ImagePlus, Loader2, Package, Plus, Trash2, Truck, Upload } from "lucide-react";
import { cn } from "@/lib/utils";
import { DatePicker } from "@/components/ui/date-picker";
import type { InventoryType, UserContainerHandlingPricing } from "@/types";
import { CONTAINER_SIZE_OPTIONS } from "@/types";
import { useAuth } from "@/hooks/use-auth";
import { useCollection } from "@/hooks/use-collection";
import type { InventoryItem } from "@/types";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { uploadInventoryProductImage } from "@/lib/inventory-product-images";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { InboundBulkImportDialog } from "@/components/dashboard/inbound-bulk-import-dialog";
import { InboundBulkRestockDialog } from "@/components/dashboard/inbound-bulk-restock-dialog";
import { RestockProductCombobox } from "@/components/dashboard/restock-product-combobox";
import { canUseCsvImport, canUseCsvImportOnBehalf } from "@/lib/csv-import-permissions";
import { filterRestockEligibleProducts } from "@/lib/inbound-bulk-restock";
import {
  InboundBatchDraftReview,
  type InboundDraftLine,
} from "@/components/dashboard/inbound-batch-draft-review";
import {
  bulkRowToLineInput,
  INBOUND_LOAD_CONTENTS_OPTIONS,
  INBOUND_SHIPMENT_TYPES,
  submitInboundBatch,
  type InboundBatchLineInput,
} from "@/lib/inbound-batch";
import {
  INBOUND_BACKGROUND_IMPORT_THRESHOLD,
  processInboundImportJob,
  startInboundImportJob,
} from "@/lib/inbound-import-job";
import type { InboundBulkValidatedRow } from "@/lib/inbound-bulk-import";
import type { InboundLoadContents, InboundShipmentType } from "@/types";
import {
  EMPTY_INBOUND_TRACKING,
  InboundTrackingFields,
  type InboundTrackingInput,
} from "@/components/inventory/inbound-tracking-fields";
import {
  EMPTY_UNIT_MEASUREMENTS,
  ProductUnitMeasurementsFields,
  type ProductUnitMeasurementDraft,
} from "@/components/inventory/product-unit-measurements-fields";
import { measurementFieldsForWrite } from "@/lib/box-suggestion";
import { addInboundTrackingToRequests } from "@/lib/inbound-tracking-client";

type VariantRowState = {
  id: string;
  color: string;
  size: string;
  sku: string;
  quantity: number;
  trackingNumber: string;
  carrier: string;
  /** Optional photo for this variant only (not shared across variants). */
  imageFile?: File;
  imagePreviewUrl?: string;
};

type NewProductRowState = {
  id: string;
  productName: string;
  sku: string;
  quantity: number;
  retailIdentifier: string;
  remarks: string;
  trackingNumber: string;
  carrier: string;
  expiryDate?: Date;
  measurements: ProductUnitMeasurementDraft;
  imageFile?: File;
  imagePreviewUrl?: string;
};

function createEmptyNewProductRow(): NewProductRowState {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    productName: "",
    sku: "",
    quantity: 1,
    retailIdentifier: "",
    remarks: "",
    trackingNumber: "",
    carrier: "usps",
    measurements: { ...EMPTY_UNIT_MEASUREMENTS },
  };
}

function applyMeasurementsToLine(
  line: InboundBatchLineInput,
  draft: ProductUnitMeasurementDraft
): void {
  const fields = measurementFieldsForWrite(draft);
  if (fields.unitLengthIn != null) line.unitLengthIn = fields.unitLengthIn;
  if (fields.unitWidthIn != null) line.unitWidthIn = fields.unitWidthIn;
  if (fields.unitHeightIn != null) line.unitHeightIn = fields.unitHeightIn;
  if (fields.unitWeightLb != null) line.unitWeightLb = fields.unitWeightLb;
}

function optionalExpiryTimestampFromParts(
  expiryDateStr?: string,
  expiryDateObj?: Date
): Timestamp | undefined {
  if (expiryDateObj && !Number.isNaN(expiryDateObj.getTime())) {
    return Timestamp.fromDate(expiryDateObj);
  }
  if (expiryDateStr?.trim()) {
    const d = new Date(`${expiryDateStr.trim()}T12:00:00`);
    if (!Number.isNaN(d.getTime())) return Timestamp.fromDate(d);
  }
  return undefined;
}

const inventoryRequestSchema = z.object({
  inventoryType: z.enum(["product", "box", "pallet", "container"], {
    required_error: "Please select an inventory type.",
  }),
  productSubType: z.enum(["new", "restock"]).optional(),
  productEntryMode: z.enum(["single", "variants"]).optional(),
  productId: z.string().optional(), // For restock - selected product ID
  productName: z.string().optional(),
  sku: z.string().optional(),
  containerSize: z.enum(CONTAINER_SIZE_OPTIONS).optional(), // For container type (optional)
  quantity: z.coerce.number().int().positive("Quantity must be a positive number."),
  remarks: z.string().optional(), // Optional remarks field
  retailIdentifier: z.string().optional(),
}).refine((data) => {
  // For product type, productSubType is required
  if (data.inventoryType === "product" && !data.productSubType) {
    return false;
  }
  return true;
}, {
  message: "Please select New or Restock.",
  path: ["productSubType"],
}).refine((data) => {
  // For new product, productName required except single mode (validated per product row on submit)
  if (data.inventoryType === "product" && data.productSubType === "new") {
    if (data.productEntryMode === "single" || data.productEntryMode === "variants") {
      return true;
    }
    if (!data.productName || data.productName.trim() === "") {
      return false;
    }
    // SKU is optional — clients may add it later from Inventory.
  }
  return true;
}, {
  message: "Product name is required for new products.",
  path: ["productName"],
}).refine((data) => {
  // For restock, productId is required
  if (data.inventoryType === "product" && data.productSubType === "restock") {
    if (!data.productId || data.productId.trim() === "") {
      return false;
    }
  }
  return true;
}, {
  message: "Please select a product to restock.",
  path: ["productId"],
});

export function AddInventoryRequestForm({
  targetUserId,
  targetUserName,
  mode = "dialog",
  openSignal = 0,
  submitMode = "request",
  extraBeforeSubmit,
  validateBeforeSubmit,
  afterRequestsCreated,
}: {
  /**
   * When provided, creates the inventory request under this user
   * (admin "create request like user" workflow).
   */
  targetUserId?: string;
  targetUserName?: string;
  /**
   * - `dialog` (default): shows a button that opens the request dialog
   * - `inline`: renders the request form directly (no button/dialog)
   */
  mode?: "dialog" | "inline";
  /** Increase this number to programmatically open the dialog mode. */
  openSignal?: number;
  /**
   * - `request` (default): create pending inbound for approval
   * - `adminQuickStock`: full inbound + putaway; stock client inventory immediately
   */
  submitMode?: "request" | "adminQuickStock";
  /** Extra fields rendered above the submit footer (e.g. putaway). */
  extraBeforeSubmit?: ReactNode;
  /** Return an error message to block submit, or null when OK. */
  validateBeforeSubmit?: () => string | null;
  /** Runs after pending request docs are created (Quick Add approve+putaway). */
  afterRequestsCreated?: (ctx: {
    requestIds: string[];
    ownerId: string;
    ownerName: string;
  }) => Promise<{ successDescription?: string } | void>;
} = {}) {
  const isQuickStock = submitMode === "adminQuickStock";
  const { toast } = useToast();
  const { user, userProfile } = useAuth();
  const [isLoading, setIsLoading] = useState(false);
  const [open, setOpen] = useState(mode === "inline");
  useEffect(() => {
    if (mode !== "dialog") return;
    if (openSignal > 0) {
      setOpen(true);
    }
  }, [mode, openSignal]);

  const [generatedId, setGeneratedId] = useState<string>("");
  const [selectedProductImageFile, setSelectedProductImageFile] = useState<File | null>(null);
  const [selectedProductImagePreview, setSelectedProductImagePreview] = useState<string>("");
  const [restockImageUrls, setRestockImageUrls] = useState<string[]>([]);

  const ownerId = targetUserId ?? userProfile?.uid;
  const ownerName = (targetUserName ?? userProfile?.name ?? "").trim();
  const canImportInbound = targetUserId
    ? canUseCsvImportOnBehalf(userProfile, "inbound")
    : canUseCsvImport(userProfile, "inbound");

  const form = useForm<z.infer<typeof inventoryRequestSchema>>({
    resolver: zodResolver(inventoryRequestSchema),
    defaultValues: {
      inventoryType: "product",
      productSubType: "new",
      productEntryMode: "single",
      productId: "",
      productName: "",
      sku: "",
      containerSize: undefined,
      quantity: 1,
      remarks: "",
      retailIdentifier: "",
    },
  });

  useEffect(() => {
    if (!isQuickStock) return;
    form.setValue("inventoryType", "product");
  }, [isQuickStock, form]);
  const inventoryType = form.watch("inventoryType");
  const productSubType = form.watch("productSubType");
  const productEntryMode = form.watch("productEntryMode");
  const containerSize = form.watch("containerSize");
  const [variantColorInput, setVariantColorInput] = useState("");
  const [variantSizeInput, setVariantSizeInput] = useState("");
  const [variantRows, setVariantRows] = useState<VariantRowState[]>([]);
  const [newProductRows, setNewProductRows] = useState<NewProductRowState[]>([createEmptyNewProductRow()]);
  /** Mobile: optional fields (UPC, expiry, size, remarks, photo) collapsed per product row. */
  const [expandedNewProductExtras, setExpandedNewProductExtras] = useState<Set<string>>(new Set());
  const [singleExpiryDate, setSingleExpiryDate] = useState<Date | undefined>(undefined);
  const [singleUnitMeasurements, setSingleUnitMeasurements] = useState<ProductUnitMeasurementDraft>({
    ...EMPTY_UNIT_MEASUREMENTS,
  });
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const [bulkRestockImportOpen, setBulkRestockImportOpen] = useState(false);
  const [shipmentType, setShipmentType] = useState<InboundShipmentType | "">("");
  const [loadContents, setLoadContents] = useState<InboundLoadContents | "">("");
  const [productNotes, setProductNotes] = useState("");
  const [draftLines, setDraftLines] = useState<InboundDraftLine[]>([]);
  const [inboundTrackingMode, setInboundTrackingMode] = useState<"shared" | "per_item">("shared");
  const [sharedInboundTracking, setSharedInboundTracking] =
    useState<InboundTrackingInput>(EMPTY_INBOUND_TRACKING);

  // Fetch existing inventory for restock dropdown
  const { data: existingInventory } = useCollection<InventoryItem>(
    ownerId ? `users/${ownerId}/inventory` : ""
  );

  const availableProductsForRestock = useMemo(
    () => filterRestockEligibleProducts(existingInventory),
    [existingInventory]
  );

  // Fetch container handling pricing
  const { data: containerHandlingPricingList } = useCollection<UserContainerHandlingPricing>(
    ownerId ? `users/${ownerId}/containerHandlingPricing` : ""
  );

  // Get container pricing based on selected size
  const containerPricing = useMemo(() => {
    if (!containerSize || !containerHandlingPricingList || containerHandlingPricingList.length === 0) return null;
    return containerHandlingPricingList.find(p => p.containerSize === containerSize);
  }, [containerSize, containerHandlingPricingList]);

  const extractImageUrls = (item: Partial<InventoryItem> & { imageUrl?: string; imageUrls?: string[] }) => {
    if (Array.isArray(item.imageUrls) && item.imageUrls.length > 0) return item.imageUrls;
    if (item.imageUrl && typeof item.imageUrl === "string") return [item.imageUrl];
    return [];
  };

  const revokeVariantRowPreviews = (rows: VariantRowState[]) => {
    for (const r of rows) {
      if (r.imagePreviewUrl) URL.revokeObjectURL(r.imagePreviewUrl);
    }
  };

  const clearAllVariantRows = () => {
    setVariantRows((prev) => {
      revokeVariantRowPreviews(prev);
      return [];
    });
  };

  const clearAllNewProductRows = () => {
    setNewProductRows((prev) => {
      for (const row of prev) {
        if (row.imagePreviewUrl) URL.revokeObjectURL(row.imagePreviewUrl);
      }
      return [createEmptyNewProductRow()];
    });
  };

  const resetInboundTrackingState = () => {
    setInboundTrackingMode("shared");
    setSharedInboundTracking(EMPTY_INBOUND_TRACKING);
  };

  const addNewProductRow = () => {
    setNewProductRows((prev) => [...prev, createEmptyNewProductRow()]);
  };

  const updateNewProductRow = (
    id: string,
    patch: Partial<Omit<NewProductRowState, "id">>
  ) => {
    setNewProductRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const removeNewProductRow = (id: string) => {
    setNewProductRows((prev) => {
      if (prev.length <= 1) return prev;
      const removed = prev.find((row) => row.id === id);
      if (removed?.imagePreviewUrl) URL.revokeObjectURL(removed.imagePreviewUrl);
      return prev.filter((row) => row.id !== id);
    });
  };

  const handleNewProductImageSelect = (rowId: string, event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast({
        variant: "destructive",
        title: "Invalid file",
        description: "Please select an image file.",
      });
      return;
    }
    const maxSizeBytes = 5 * 1024 * 1024;
    if (file.size > maxSizeBytes) {
      toast({
        variant: "destructive",
        title: "Image too large",
        description: "Please upload an image smaller than 5 MB.",
      });
      return;
    }
    setNewProductRows((prev) =>
      prev.map((row) => {
        if (row.id !== rowId) return row;
        if (row.imagePreviewUrl) URL.revokeObjectURL(row.imagePreviewUrl);
        return {
          ...row,
          imageFile: file,
          imagePreviewUrl: URL.createObjectURL(file),
        };
      })
    );
  };

  useEffect(() => {
    if (
      inventoryType === "product" &&
      productSubType === "new" &&
      productEntryMode === "single" &&
      newProductRows.length === 0
    ) {
      setNewProductRows([createEmptyNewProductRow()]);
    }
  }, [inventoryType, productSubType, productEntryMode, newProductRows.length]);

  const resetImageStates = () => {
    setSelectedProductImageFile(null);
    setSelectedProductImagePreview("");
    setRestockImageUrls([]);
  };

  const parseCsvLikeValues = (raw: string): string[] =>
    raw
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);

  const buildVariantSku = (baseSku: string, color: string, size: string) => {
    const sanitize = (v: string) =>
      v
        .trim()
        .toUpperCase()
        .replace(/\s+/g, "-")
        .replace(/[^A-Z0-9-]/g, "");
    return `${sanitize(baseSku)}-${sanitize(color)}-${sanitize(size)}`;
  };

  const regenerateVariantRows = () => {
    const colors = parseCsvLikeValues(variantColorInput);
    const sizes = parseCsvLikeValues(variantSizeInput);
    const baseSku = (form.getValues("sku") || "").trim();
    if (!baseSku) {
      toast({
        variant: "destructive",
        title: "SKU required",
        description: "Enter a base SKU before generating variants.",
      });
      return;
    }
    if (colors.length === 0 || sizes.length === 0) {
      toast({
        variant: "destructive",
        title: "Color/Size required",
        description: "Enter at least one color and one size.",
      });
      return;
    }

    const existingByKey = new Map(
      variantRows.map((row) => [`${row.color}__${row.size}`, row] as const)
    );

    const nextRows: VariantRowState[] = [];
    for (const color of colors) {
      for (const size of sizes) {
        const key = `${color}__${size}`;
        const prev = existingByKey.get(key);
        nextRows.push({
          id: prev?.id ?? `${color}-${size}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          color,
          size,
          sku: prev?.sku ?? buildVariantSku(baseSku, color, size),
          quantity: prev?.quantity ?? 1,
          trackingNumber: prev?.trackingNumber ?? "",
          carrier: prev?.carrier ?? "usps",
          imageFile: prev?.imageFile,
          imagePreviewUrl: prev?.imagePreviewUrl,
        });
      }
    }
    setVariantRows((prev) => {
      const nextKeys = new Set(nextRows.map((r) => `${r.color}__${r.size}`));
      for (const r of prev) {
        if (!nextKeys.has(`${r.color}__${r.size}`) && r.imagePreviewUrl) {
          URL.revokeObjectURL(r.imagePreviewUrl);
        }
      }
      return nextRows;
    });
  };

  const updateVariantRow = (
    id: string,
    patch: Partial<Omit<VariantRowState, "id">>
  ) => {
    setVariantRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, ...patch } : row))
    );
  };

  const handleProductImageSelect = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) {
      setSelectedProductImageFile(null);
      setSelectedProductImagePreview("");
      return;
    }

    if (!file.type.startsWith("image/")) {
      toast({
        variant: "destructive",
        title: "Invalid file",
        description: "Please select an image file.",
      });
      event.target.value = "";
      return;
    }

    const maxSizeBytes = 5 * 1024 * 1024;
    if (file.size > maxSizeBytes) {
      toast({
        variant: "destructive",
        title: "Image too large",
        description: "Please upload an image smaller than 5 MB.",
      });
      event.target.value = "";
      return;
    }

    setSelectedProductImageFile(file);
    setSelectedProductImagePreview(URL.createObjectURL(file));
  };

  const uploadInventoryImageFile = async (ownerUid: string, file: File): Promise<string[]> => {
    // Same compressor as edit/update picture flows (maxSizeMB 0.9, under Storage 1MB rule).
    const downloadUrl = await uploadInventoryProductImage(ownerUid, file);
    return [downloadUrl];
  };

  const uploadProductImage = async (ownerUid: string): Promise<string[]> => {
    if (!selectedProductImageFile) return [];
    return uploadInventoryImageFile(ownerUid, selectedProductImageFile);
  };

  const clearVariantRowImage = (rowId: string) => {
    setVariantRows((prev) =>
      prev.map((r) => {
        if (r.id !== rowId) return r;
        if (r.imagePreviewUrl) URL.revokeObjectURL(r.imagePreviewUrl);
        return { ...r, imageFile: undefined, imagePreviewUrl: undefined };
      })
    );
  };

  const handleVariantImageSelect = (rowId: string, event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast({
        variant: "destructive",
        title: "Invalid file",
        description: "Please select an image file.",
      });
      return;
    }
    const maxSizeBytes = 5 * 1024 * 1024;
    if (file.size > maxSizeBytes) {
      toast({
        variant: "destructive",
        title: "Image too large",
        description: "Please upload an image smaller than 5 MB.",
      });
      return;
    }
    setVariantRows((prev) =>
      prev.map((r) => {
        if (r.id !== rowId) return r;
        if (r.imagePreviewUrl) URL.revokeObjectURL(r.imagePreviewUrl);
        return {
          ...r,
          imageFile: file,
          imagePreviewUrl: URL.createObjectURL(file),
        };
      })
    );
  };

  const checkSkusAndIdentifiersInFirestore = async (
    items: Array<{ sku: string; retailIdentifier?: string }>
  ): Promise<{ ok: true } | { ok: false; message: string }> => {
    if (!ownerId) return { ok: false, message: "Missing account." };
    const invRef = collection(db, `users/${ownerId}/inventory`);
    const reqRef = collection(db, `users/${ownerId}/inventoryRequests`);
    const uniqueSkus = [...new Set(items.map((c) => c.sku.trim()).filter(Boolean))];
    const uniqueRetail = [
      ...new Set(
        items
          .map((c) => c.retailIdentifier?.trim())
          .filter((x): x is string => Boolean(x && x.length > 0))
      ),
    ];
    for (const sku of uniqueSkus) {
      const [inv, req] = await Promise.all([
        getDocs(query(invRef, where("sku", "==", sku))),
        getDocs(query(reqRef, where("sku", "==", sku))),
      ]);
      if (!inv.empty) {
        return { ok: false, message: `SKU "${sku}" already exists in your inventory.` };
      }
      const pending = req.docs.some((d) => (d.data().status ?? "pending") === "pending");
      if (pending) {
        return { ok: false, message: `SKU "${sku}" is already used in a pending request.` };
      }
    }
    for (const rid of uniqueRetail) {
      const [inv, req] = await Promise.all([
        getDocs(query(invRef, where("retailIdentifier", "==", rid))),
        getDocs(query(reqRef, where("retailIdentifier", "==", rid))),
      ]);
      if (!inv.empty) {
        return {
          ok: false,
          message: `Identifier "${rid}" already exists in your inventory.`,
        };
      }
      const pending = req.docs.some((d) => (d.data().status ?? "pending") === "pending");
      if (pending) {
        return {
          ok: false,
          message: `Identifier "${rid}" is already used in a pending request.`,
        };
      }
    }
    return { ok: true };
  };

  // Generate Box/Pallet/Container ID when type changes
  useEffect(() => {
    const generateId = async () => {
      if (
        !user ||
        !ownerId ||
        (inventoryType !== "box" && inventoryType !== "pallet" && inventoryType !== "container")
      ) {
        setGeneratedId("");
        form.setValue("productName", "");
        return;
      }

      try {
        // Get user's name initials
        const nameParts = ownerName.trim() ? ownerName.trim().split(/\s+/) : [];
        const firstName = nameParts[0] || "U";
        const lastName = nameParts[nameParts.length - 1] || "X";
        const initials = `${firstName.charAt(0).toUpperCase()}${lastName.charAt(0).toUpperCase()}`;

        // Get existing boxes/pallets to find the next number
        const inventoryRef = collection(db, `users/${ownerId}/inventory`);
        const requestsRef = collection(db, `users/${ownerId}/inventoryRequests`);
        
        // Query existing inventory items - removed orderBy to avoid index requirement
        const inventoryQuery = query(
          inventoryRef,
          where("inventoryType", "==", inventoryType)
        );
        
        // Query existing requests - removed orderBy to avoid index requirement
        const requestsQuery = query(
          requestsRef,
          where("inventoryType", "==", inventoryType)
        );

        const [inventorySnapshot, requestsSnapshot] = await Promise.all([
          getDocs(inventoryQuery),
          getDocs(requestsQuery),
        ]);

        const typePrefix = inventoryType.toUpperCase();
        const idPattern = new RegExp(`^${initials}-${typePrefix}-(\\d+)$`);
        
        // Extract numbers from existing IDs that match the exact pattern (same initials and type)
        const existingNumbers: number[] = [];
        const existingIds = new Set<string>();
        
        inventorySnapshot.docs.forEach((doc) => {
          const data = doc.data();
          const name = data.productName || "";
          existingIds.add(name);
          const match = name.match(idPattern);
          if (match) {
            existingNumbers.push(parseInt(match[1], 10));
          }
        });

        requestsSnapshot.docs.forEach((doc) => {
          const data = doc.data();
          const name = data.productName || "";
          existingIds.add(name);
          const match = name.match(idPattern);
          if (match) {
            existingNumbers.push(parseInt(match[1], 10));
          }
        });

        let newId: string;
        
        // For containers, boxes, and pallets, use random number instead of sequential
        // Generate a random 4-digit number (1000-9999) for better uniqueness
        let attempts = 0;
        const maxAttempts = 100; // Safety limit
        
        do {
          const randomNumber = Math.floor(1000 + Math.random() * 9000); // 4-digit random number (1000-9999)
          newId = `${initials}-${typePrefix}-${randomNumber}`;
          attempts++;
        } while (existingIds.has(newId) && attempts < maxAttempts);
        
        if (attempts >= maxAttempts) {
          // Fallback: use timestamp to ensure uniqueness
          const timestamp = Date.now().toString().slice(-4);
          newId = `${initials}-${typePrefix}-${timestamp}`;
        }
        
        setGeneratedId(newId);
        form.setValue("productName", newId);
      } catch (error) {
        console.error("Error generating ID:", error);
        // Fallback: use timestamp-based ID
        const nameParts = ownerName.trim() ? ownerName.trim().split(/\s+/) : [];
        const firstName = nameParts[0] || "U";
        const lastName = nameParts[nameParts.length - 1] || "X";
        const initials = `${firstName.charAt(0).toUpperCase()}${lastName.charAt(0).toUpperCase()}`;
        const typePrefix = inventoryType.toUpperCase();
        const fallbackId = `${initials}-${typePrefix}-${Date.now().toString().slice(-4)}`;
        setGeneratedId(fallbackId);
        form.setValue("productName", fallbackId);
      }
    };

    generateId();
  }, [inventoryType, user, ownerId, ownerName, form]);

  useEffect(() => {
    resetImageStates();
  }, [inventoryType, productSubType]);

  async function submitDraftBatch() {
    if (!user || !ownerId || draftLines.length === 0) return;
    if (isQuickStock) {
      const extraError = validateBeforeSubmit?.();
      if (extraError) {
        toast({ variant: "destructive", title: "Putaway required", description: extraError });
        return;
      }
      const nonProduct = draftLines.some((l) => l.inventoryType !== "product");
      if (nonProduct) {
        toast({
          variant: "destructive",
          title: "Product only",
          description: "Quick Add with putaway supports product lines only. Remove carton/pallet/container rows.",
        });
        return;
      }
    }
    setIsLoading(true);
    try {
      const lines = draftLines.map(({ draftId: _draftId, ...line }) => line);
      if (lines.length >= INBOUND_BACKGROUND_IMPORT_THRESHOLD) {
        if (isQuickStock) {
          throw new Error(
            "Quick Add putaway does not support background import size. Submit fewer rows, or use Create Request."
          );
        }
        const idToken = await user.getIdToken();
        const jobId = await startInboundImportJob({
          userId: ownerId,
          userName: ownerName,
          requestedBy: user.uid,
          shipmentType: shipmentType || undefined,
          loadContents: isContainerOnlyDraft ? loadContents || undefined : undefined,
          productNotes: isContainerOnlyDraft ? productNotes.trim() || undefined : undefined,
          lines,
          idToken,
        });
        void processInboundImportJob({ userId: ownerId, jobId, idToken }).catch(() => undefined);
        toast({
          title: "Import started",
          description: `Processing ${lines.length} rows in the background. Progress is shown on the inventory page.`,
        });
      } else {
        const submitted = await submitInboundBatch({
          userId: ownerId,
          userName: ownerName,
          shipmentType: shipmentType || undefined,
          loadContents: isContainerOnlyDraft ? loadContents || undefined : undefined,
          productNotes: isContainerOnlyDraft ? productNotes.trim() || undefined : undefined,
          lines,
        });
        if (user && submitted.requestIds.length > 0) {
          try {
            await addInboundTrackingToRequests(
              user,
              ownerId,
              submitted.requestIds.map((requestId, index) => ({
                requestId,
                trackingNumber: lines[index]?.trackingNumber,
                carrier: lines[index]?.carrier,
              }))
            );
          } catch (trackingErr) {
            console.warn("Inbound tracking attach failed after draft submit", trackingErr);
          }
        }
        let successDescription =
          draftLines.length > 1
            ? `Inbound batch submitted (${draftLines.length} items). Waiting for admin approval.`
            : "Inventory request submitted. Waiting for admin approval.";
        if (isQuickStock && afterRequestsCreated && submitted.requestIds.length > 0) {
          const after = await afterRequestsCreated({
            requestIds: submitted.requestIds,
            ownerId,
            ownerName,
          });
          if (after?.successDescription) successDescription = after.successDescription;
          else {
            successDescription =
              draftLines.length > 1
                ? `Added ${draftLines.length} products to inventory with putaway.`
                : "Product added to inventory with putaway.";
          }
        }
        toast({
          title: "Success",
          description: successDescription,
        });
      }
      setDraftLines([]);
      setShipmentType("");
      setLoadContents("");
      setProductNotes("");
      resetInboundTrackingState();
      if (mode === "dialog") setOpen(false);
    } catch (error: unknown) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to submit inbound batch.",
      });
    } finally {
      setIsLoading(false);
    }
  }

  async function onSubmit(values: z.infer<typeof inventoryRequestSchema>) {
    if (!user || !ownerId) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "You must be logged in to add inventory.",
      });
      return;
    }
    // Partner operators can only create under same-organization clients.
    const actorOrg = String(userProfile?.organizationId || "").trim();
    const actorOrgRole = String(userProfile?.organizationRole || "").trim();
    const isPartnerOp =
      actorOrg.length > 0 &&
      actorOrg !== "prepcorex" &&
      (actorOrgRole === "org_owner" ||
        actorOrgRole === "org_admin" ||
        actorOrgRole === "org_staff");
    if (isPartnerOp && targetUserId && targetUserId !== userProfile?.uid) {
      try {
        const { getDoc, doc: fsDoc } = await import("firebase/firestore");
        const targetSnap = await getDoc(fsDoc(db, "users", ownerId));
        const targetOrg = String(targetSnap.data()?.organizationId || "").trim();
        if (!targetOrg || targetOrg !== actorOrg) {
          toast({
            variant: "destructive",
            title: "Client not in your organization",
            description:
              "Assign this client to your organization (Users → Organizations / assign), then add inventory again.",
          });
          return;
        }
      } catch {
        // Fall through — Firestore rules will enforce.
      }
    }
    if (isQuickStock) {
      if (values.inventoryType !== "product") {
        toast({
          variant: "destructive",
          title: "Product only",
          description: "Quick Add with putaway supports product inbound only.",
        });
        return;
      }
      const extraError = validateBeforeSubmit?.();
      if (extraError) {
        toast({ variant: "destructive", title: "Putaway required", description: extraError });
        return;
      }
    }

    setIsLoading(true);
    try {
      // For Box/Pallet, verify ID uniqueness before submitting
      if ((values.inventoryType === "box" || values.inventoryType === "pallet") && values.productName) {
        const inventoryRef = collection(db, `users/${ownerId}/inventory`);
        const requestsRef = collection(db, `users/${ownerId}/inventoryRequests`);
        
        const [inventorySnapshot, requestsSnapshot] = await Promise.all([
          getDocs(query(inventoryRef, where("productName", "==", values.productName))),
          getDocs(query(requestsRef, where("productName", "==", values.productName))),
        ]);

        // Check if ID already exists
        if (inventorySnapshot.docs.length > 0 || requestsSnapshot.docs.length > 0) {
          toast({
            variant: "destructive",
            title: "ID Already Exists",
            description: `The ID "${values.productName}" already exists. Please try again or contact support.`,
          });
          setIsLoading(false);
          // Regenerate ID by triggering the useEffect
          const currentType = form.getValues("inventoryType");
          form.setValue("inventoryType", currentType === "box" ? "pallet" : "box");
          setTimeout(() => {
            form.setValue("inventoryType", currentType);
          }, 100);
          return;
        }
      }

      // For restock, get product name from selected product
      let finalProductName = values.productName;
      if (values.inventoryType === "product" && values.productSubType === "restock" && values.productId) {
        const selectedProduct = availableProductsForRestock.find(p => p.id === values.productId);
        if (selectedProduct) {
          finalProductName = selectedProduct.productName;
        }
      }

      const isVariantsNewProduct =
        values.inventoryType === "product" &&
        values.productSubType === "new" &&
        values.productEntryMode === "variants";

      const isMultiNewProductSingle =
        values.inventoryType === "product" &&
        values.productSubType === "new" &&
        values.productEntryMode === "single";

      const createsMultipleRequests =
        (isVariantsNewProduct && variantRows.length > 1) ||
        (isMultiNewProductSingle && newProductRows.length > 1);
      const usePerItemTracking = createsMultipleRequests && inboundTrackingMode === "per_item";

      let finalImageUrls: string[] = [];
      if (
        (values.inventoryType === "product" &&
          values.productSubType === "new" &&
          !isVariantsNewProduct &&
          !isMultiNewProductSingle) ||
        values.inventoryType === "box" ||
        values.inventoryType === "pallet"
      ) {
        finalImageUrls = await uploadProductImage(ownerId);
      } else if (values.inventoryType === "product" && values.productSubType === "restock" && values.productId) {
        const selectedProduct = availableProductsForRestock.find(p => p.id === values.productId);
        if (selectedProduct) {
          finalImageUrls = extractImageUrls(selectedProduct as any);
        }
      }

      const batchLines: InboundBatchLineInput[] = [];

      if (isVariantsNewProduct) {
        if (variantRows.length === 0) {
          toast({
            variant: "destructive",
            title: "Variants required",
            description: "Generate at least one color/size variant.",
          });
          setIsLoading(false);
          return;
        }
        const invalidRow = variantRows.find((row) => !row.sku.trim() || row.quantity <= 0);
        if (invalidRow) {
          toast({
            variant: "destructive",
            title: "Invalid variants",
            description: "Each variant requires a SKU and quantity greater than 0.",
          });
          setIsLoading(false);
          return;
        }

        const seenSkus = new Set<string>();
        for (const row of variantRows) {
          const normalizedSku = row.sku.trim().toLowerCase();
          if (seenSkus.has(normalizedSku)) {
            toast({
              variant: "destructive",
              title: "Duplicate variant SKU",
              description: `SKU "${row.sku}" appears more than once.`,
            });
            setIsLoading(false);
            return;
          }
          seenSkus.add(normalizedSku);
        }

        const variantDup = await checkSkusAndIdentifiersInFirestore(
          variantRows.map((row) => ({
            sku: row.sku,
            retailIdentifier: values.retailIdentifier?.trim(),
          }))
        );
        if (!variantDup.ok) {
          toast({
            variant: "destructive",
            title: "Already exists",
            description: variantDup.message,
          });
          setIsLoading(false);
          return;
        }

        for (const row of variantRows) {
          const line: InboundBatchLineInput = {
            inventoryType: values.inventoryType,
            productSubType: "new",
            productEntryMode: "variants",
            productName: finalProductName,
            sku: row.sku.trim(),
            quantity: row.quantity,
            requestedQuantity: row.quantity,
            color: row.color,
            size: row.size,
            variantLabel: `${row.color} / ${row.size}`,
            parentProductName: finalProductName,
          };
          if (values.retailIdentifier?.trim()) {
            line.retailIdentifier = values.retailIdentifier.trim();
          }
          const productExpiry = optionalExpiryTimestampFromParts(undefined, singleExpiryDate);
          if (productExpiry) line.expiryDate = productExpiry;
          applyMeasurementsToLine(line, singleUnitMeasurements);
          if (row.imageFile) {
            const urls = await uploadInventoryImageFile(ownerId, row.imageFile);
            line.imageUrls = urls;
            line.imageUrl = urls[0];
          }
          if (usePerItemTracking && row.trackingNumber.trim()) {
            line.trackingNumber = row.trackingNumber.trim();
            line.carrier = row.carrier;
          } else if (!usePerItemTracking && sharedInboundTracking.trackingNumber.trim()) {
            line.trackingNumber = sharedInboundTracking.trackingNumber.trim();
            line.carrier = sharedInboundTracking.carrier;
          }
          batchLines.push(line);
        }
      } else if (isMultiNewProductSingle) {
        const invalidRow = newProductRows.find(
          (row) => !row.productName.trim() || row.quantity <= 0
        );
        if (invalidRow) {
          toast({
            variant: "destructive",
            title: "Invalid products",
            description:
              "Each product requires a name and quantity greater than 0. SKU is optional.",
          });
          setIsLoading(false);
          return;
        }

        const seenSkus = new Set<string>();
        for (const row of newProductRows) {
          const normalizedSku = row.sku.trim().toLowerCase();
          if (!normalizedSku) continue;
          if (seenSkus.has(normalizedSku)) {
            toast({
              variant: "destructive",
              title: "Duplicate SKU",
              description: `SKU "${row.sku}" appears more than once.`,
            });
            setIsLoading(false);
            return;
          }
          seenSkus.add(normalizedSku);
        }

        const dupCheck = await checkSkusAndIdentifiersInFirestore(
          newProductRows.map((row) => ({
            sku: row.sku,
            retailIdentifier: row.retailIdentifier?.trim(),
          }))
        );
        if (!dupCheck.ok) {
          toast({
            variant: "destructive",
            title: "Already exists",
            description: dupCheck.message,
          });
          setIsLoading(false);
          return;
        }

        for (const row of newProductRows) {
          const rowImageUrls = row.imageFile
            ? await uploadInventoryImageFile(ownerId, row.imageFile)
            : [];
          const rowExpiry = optionalExpiryTimestampFromParts(undefined, row.expiryDate);
          const line: InboundBatchLineInput = {
            inventoryType: values.inventoryType,
            productSubType: "new",
            productEntryMode: "single",
            productName: row.productName.trim(),
            quantity: row.quantity,
            requestedQuantity: row.quantity,
          };
          if (row.sku.trim()) line.sku = row.sku.trim();
          if (row.retailIdentifier?.trim()) line.retailIdentifier = row.retailIdentifier.trim();
          if (row.remarks?.trim()) line.remarks = row.remarks.trim();
          if (rowExpiry) line.expiryDate = rowExpiry;
          applyMeasurementsToLine(line, row.measurements);
          if (rowImageUrls.length > 0) {
            line.imageUrls = rowImageUrls;
            line.imageUrl = rowImageUrls[0];
          }
          if (usePerItemTracking && row.trackingNumber.trim()) {
            line.trackingNumber = row.trackingNumber.trim();
            line.carrier = row.carrier;
          } else if (!usePerItemTracking && sharedInboundTracking.trackingNumber.trim()) {
            line.trackingNumber = sharedInboundTracking.trackingNumber.trim();
            line.carrier = sharedInboundTracking.carrier;
          }
          batchLines.push(line);
        }
      } else {
        const line: InboundBatchLineInput = {
          inventoryType: values.inventoryType,
          productName: finalProductName,
          quantity: values.quantity,
          requestedQuantity: values.quantity,
        };
        if (values.inventoryType === "product" && values.productSubType) {
          line.productSubType = values.productSubType;
        }
        if (values.productId) line.productId = values.productId;
        if (values.inventoryType === "product" && values.productSubType === "new" && values.sku) {
          line.sku = values.sku;
        } else if (values.inventoryType === "product" && values.productSubType === "restock" && values.productId) {
          const selectedProduct = availableProductsForRestock.find((p) => p.id === values.productId);
          if (selectedProduct && (selectedProduct as InventoryItem & { sku?: string }).sku) {
            line.sku = (selectedProduct as InventoryItem & { sku?: string }).sku;
          }
        }
        if (values.retailIdentifier?.trim()) line.retailIdentifier = values.retailIdentifier.trim();
        if (values.remarks?.trim()) line.remarks = values.remarks.trim();
        if (values.containerSize) line.containerSize = values.containerSize;
        const singleEx = optionalExpiryTimestampFromParts(undefined, singleExpiryDate);
        if (singleEx) line.expiryDate = singleEx;
        if (values.inventoryType === "product") {
          const draftFields = measurementFieldsForWrite(singleUnitMeasurements);
          const hasDraft = Object.keys(draftFields).length > 0;
          if (hasDraft) {
            applyMeasurementsToLine(line, singleUnitMeasurements);
          } else if (
            values.productSubType === "restock" &&
            values.productId
          ) {
            const selectedProduct = availableProductsForRestock.find((p) => p.id === values.productId);
            if (selectedProduct) {
              applyMeasurementsToLine(line, {
                unitLengthIn:
                  selectedProduct.unitLengthIn != null ? String(selectedProduct.unitLengthIn) : "",
                unitWidthIn:
                  selectedProduct.unitWidthIn != null ? String(selectedProduct.unitWidthIn) : "",
                unitHeightIn:
                  selectedProduct.unitHeightIn != null ? String(selectedProduct.unitHeightIn) : "",
                unitWeightLb:
                  selectedProduct.unitWeightLb != null ? String(selectedProduct.unitWeightLb) : "",
                weightUnit: "lb",
              });
            }
          }
        }
        if (finalImageUrls.length > 0) {
          line.imageUrls = finalImageUrls;
          line.imageUrl = finalImageUrls[0];
        }
        if (sharedInboundTracking.trackingNumber.trim()) {
          line.trackingNumber = sharedInboundTracking.trackingNumber.trim();
          line.carrier = sharedInboundTracking.carrier;
        }
        batchLines.push(line);
      }

      const isContainerBatch = batchLines.every((line) => line.inventoryType === "container");

      // Admin / partner-admin managing a selected account: write via Admin SDK API
      // (avoids client Firestore rule edge cases, including managing own account).
      let submitted: { batchId: string | null; requestIds: string[]; autoApproved?: boolean };
      if (targetUserId && user) {
        const token = await user.getIdToken();
        const requestIds: string[] = [];
        let autoApproved = false;
        for (const line of batchLines) {
          const res = await fetch("/api/inbound/submit", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              userId: ownerId,
              userName: ownerName,
              shipmentType: shipmentType || undefined,
              loadContents: isContainerBatch ? loadContents || undefined : undefined,
              productNotes: isContainerBatch ? productNotes.trim() || undefined : undefined,
              // Quick Add still runs approve + putaway after create.
              deferApproval: isQuickStock,
              line,
            }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(
              typeof data.error === "string" ? data.error : "Failed to submit inventory request."
            );
          }
          if (Array.isArray(data.requestIds)) {
            requestIds.push(...data.requestIds.map(String));
          }
          if (data.autoApproved === true) autoApproved = true;
        }
        submitted = { batchId: null, requestIds, autoApproved };
      } else {
        submitted = await submitInboundBatch({
          userId: ownerId,
          userName: ownerName,
          shipmentType: shipmentType || undefined,
          loadContents: isContainerBatch ? loadContents || undefined : undefined,
          productNotes: isContainerBatch ? productNotes.trim() || undefined : undefined,
          lines: batchLines,
        });
      }

      if (user && submitted.requestIds.length > 0) {
        try {
          await addInboundTrackingToRequests(
            user,
            ownerId,
            submitted.requestIds.map((requestId, index) => ({
              requestId,
              trackingNumber: batchLines[index]?.trackingNumber,
              carrier: batchLines[index]?.carrier,
            }))
          );
        } catch (trackingErr) {
          console.warn("Inbound tracking attach failed after submit", trackingErr);
          toast({
            title: "Request submitted",
            description:
              "Tracking could not be verified with the carrier yet. You can add it again from Inventory.",
            variant: "destructive",
          });
        }
      }

      const submittedCount = batchLines.length;

      let successDescription =
        submitted.autoApproved
          ? submittedCount > 1
            ? `Inbound approved (${submittedCount} items). Ready for warehouse receive.`
            : "Inbound approved. Ready for warehouse receive (or use Quick Add for immediate putaway)."
          : submittedCount > 1
            ? `Inbound batch submitted (${submittedCount} items). Waiting for admin approval.`
            : "Inventory request submitted. Waiting for admin approval.";

      if (isQuickStock && afterRequestsCreated && submitted.requestIds.length > 0) {
        const after = await afterRequestsCreated({
          requestIds: submitted.requestIds,
          ownerId,
          ownerName,
        });
        if (after?.successDescription) {
          successDescription = after.successDescription;
        } else {
          successDescription =
            submittedCount > 1
              ? `Added ${submittedCount} products to inventory with putaway.`
              : "Product added to inventory with putaway.";
        }
      }

      toast({
        title: "Success",
        description: successDescription,
      });

      form.reset({
        inventoryType: "product",
        productSubType: "new",
        productEntryMode: "single",
        productId: "",
        productName: "",
        sku: "",
        containerSize: undefined,
        quantity: 1,
        remarks: "",
        retailIdentifier: "",
      });
      resetImageStates();
      setVariantColorInput("");
      setVariantSizeInput("");
      clearAllVariantRows();
      clearAllNewProductRows();
      setSingleExpiryDate(undefined);
      setSingleUnitMeasurements({ ...EMPTY_UNIT_MEASUREMENTS });
      setShipmentType("");
      setLoadContents("");
      setProductNotes("");
      resetInboundTrackingState();
      if (mode === "dialog") setOpen(false);
    } catch (error: any) {
      const raw = String(error?.message || error?.code || "");
      let description = raw || "Failed to submit inventory request.";
      // Only blame photos when an image upload actually failed — never remap
      // generic Firestore permission errors to the 1 MB photo message.
      if (/This photo is too large|Please select an image|Could not upload this photo|Could not upload the product photo/i.test(raw)) {
        description = raw;
      } else if (/storage\/unauthorized/i.test(raw)) {
        description =
          "Could not upload this photo (storage permission). Try another image or skip the photo.";
      } else if (/not in your organization|missing organizationId/i.test(raw)) {
        description = raw;
      } else if (/permission-denied|Missing or insufficient permissions|Forbidden/i.test(raw)) {
        description =
          "Could not save this inventory request. If you are a partner admin, make sure this account is in your organization (or select your own user), then try again.";
      }
      toast({
        variant: "destructive",
        title: "Error",
        description,
      });
    } finally {
      setIsLoading(false);
    }
  }

  const getTypeLabel = (type: InventoryType) => {
    switch (type) {
      case "product":
        return "Product";
      case "box":
        return "Carton forwarding (Cross-Dock)";
      case "pallet":
        return "Pallet forwarding (Crossdock)";
      case "container":
        return "Container handling (receiving)";
      default:
        return type;
    }
  };

  const getNameLabel = (type: InventoryType) => {
    switch (type) {
      case "product":
        return "Product Name";
      case "box":
        return "Carton Name/ID";
      case "pallet":
        return "Pallet Name/ID";
      case "container":
        return "Container ID";
      default:
        return "Name";
    }
  };

  const handleBulkRowsImported = async (
    rows: InboundBulkValidatedRow[],
    onProgress?: (progress: { processed: number; total: number }) => void
  ) => {
    const chunkSize = 1000;
    const importId = Date.now();
    onProgress?.({ processed: 0, total: rows.length });

    for (let start = 0; start < rows.length; start += chunkSize) {
      const chunk = rows.slice(start, start + chunkSize);
      setDraftLines((prev) => [
        ...prev,
        ...chunk.map((row) => ({
          draftId: `draft-${row.rowNumber}-${importId}-${Math.random().toString(36).slice(2, 7)}`,
          ...bulkRowToLineInput(row),
        })),
      ]);

      const processed = Math.min(start + chunk.length, rows.length);
      onProgress?.({ processed, total: rows.length });

      // Yield between chunks so the browser can paint progress and stay responsive.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  };

  const createsMultipleInboundRequests =
    (inventoryType === "product" &&
      productSubType === "new" &&
      productEntryMode === "variants" &&
      variantRows.length > 1) ||
    (inventoryType === "product" &&
      productSubType === "new" &&
      productEntryMode === "single" &&
      newProductRows.length > 1);

  const isContainerOnlyDraft = useMemo(
    () => draftLines.length > 0 && draftLines.every((line) => line.inventoryType === "container"),
    [draftLines]
  );

  useEffect(() => {
    if (inventoryType !== "container" && !isContainerOnlyDraft) {
      setLoadContents("");
      setProductNotes("");
    }
  }, [inventoryType, isContainerOnlyDraft]);

  const containerHandlingFields = (
    <div className="space-y-4 rounded-xl border bg-card/90 p-4 shadow-sm">
      <div className="space-y-2">
        <Label className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">
          What&apos;s inside? <span className="font-normal normal-case">(optional)</span>
        </Label>
        <p className="text-xs text-muted-foreground">Cartons, pallets, or both in this container.</p>
        <Select
          value={loadContents || "none"}
          onValueChange={(v) => setLoadContents(v === "none" ? "" : (v as InboundLoadContents))}
        >
          <SelectTrigger>
            <SelectValue placeholder="Select contents" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">Not specified</SelectItem>
            {INBOUND_LOAD_CONTENTS_OPTIONS.map((option) => (
              <SelectItem key={option} value={option}>
                {option === "both" ? "Carton & pallet" : option.charAt(0).toUpperCase() + option.slice(1)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-2">
        <Label className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">
          Description <span className="font-normal normal-case">(recommended)</span>
        </Label>
        <p className="text-xs text-muted-foreground">
          Tell us what you are sending — product types, mix of SKUs, quantities, or anything we should know.
        </p>
        <Textarea
          value={productNotes}
          onChange={(e) => setProductNotes(e.target.value)}
          placeholder="e.g. 200 units restock across 15 SKUs, fragile items, mixed cartons and pallets…"
          rows={3}
          className="resize-y min-h-[80px]"
        />
      </div>
    </div>
  );

  const isInline = mode === "inline";

  const formBody = (
    <Form {...form}>
      <form
        onSubmit={form.handleSubmit(onSubmit)}
        className={
          isInline
            ? "flex flex-col bg-gradient-to-b from-background to-muted/20"
            : "flex min-h-0 flex-1 flex-col bg-gradient-to-b from-background to-muted/20"
        }
      >
        <div
          className={
            isInline
              ? "min-w-0 px-3 py-4 sm:px-6 sm:py-5"
              : "min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6 sm:py-5"
          }
        >
          <div className="space-y-5">
            <div className="space-y-2 rounded-xl border bg-card/90 p-4 shadow-sm">
              <Label className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">
                Shipment type <span className="font-normal normal-case">(optional)</span>
              </Label>
              <p className="text-xs text-muted-foreground">How is your inventory coming?</p>
              <Select
                value={shipmentType || "none"}
                onValueChange={(v) => setShipmentType(v === "none" ? "" : (v as InboundShipmentType))}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select shipment type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Not specified</SelectItem>
                  {INBOUND_SHIPMENT_TYPES.map((type) => (
                    <SelectItem key={type} value={type}>
                      {type.charAt(0).toUpperCase() + type.slice(1)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <InboundBatchDraftReview
              lines={draftLines}
              onRemove={(draftId) => setDraftLines((prev) => prev.filter((l) => l.draftId !== draftId))}
              onClear={() => setDraftLines([])}
            />

            {isContainerOnlyDraft && draftLines.length > 0 ? containerHandlingFields : null}

            {draftLines.length === 0 ? (
            <>
            <FormField
              control={form.control}
              name="inventoryType"
              render={({ field }) => (
                <FormItem className="space-y-3 rounded-xl border bg-card/90 p-4 shadow-sm">
                  <FormLabel className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <Package className="h-3.5 w-3.5 text-primary" />
                    Inventory Type
                  </FormLabel>
                  <FormControl>
                    <RadioGroup
                      onValueChange={field.onChange}
                      value={field.value}
                      className="grid gap-2 sm:grid-cols-2"
                    >
                      <FormItem className="flex items-center rounded-lg border bg-background px-3 py-2 space-x-3 space-y-0">
                        <FormControl>
                          <RadioGroupItem value="product" />
                        </FormControl>
                        <FormLabel className="font-normal cursor-pointer flex items-center gap-2">
                          <Package className="h-4 w-4 text-primary" />
                          Product
                        </FormLabel>
                      </FormItem>
                      {!isQuickStock ? (
                        <>
                      <FormItem className="flex items-center rounded-lg border bg-background px-3 py-2 space-x-3 space-y-0">
                        <FormControl>
                          <RadioGroupItem value="box" />
                        </FormControl>
                        <FormLabel className="font-normal cursor-pointer flex items-center gap-2">
                          <Archive className="h-4 w-4 text-amber-600" />
                          Carton forwarding (Cross-Dock)
                        </FormLabel>
                      </FormItem>
                      <FormItem className="flex items-center rounded-lg border bg-background px-3 py-2 space-x-3 space-y-0">
                        <FormControl>
                          <RadioGroupItem value="pallet" />
                        </FormControl>
                        <FormLabel className="font-normal cursor-pointer flex items-center gap-2">
                          <Boxes className="h-4 w-4 text-violet-600" />
                          Pallet forwarding (Crossdock)
                        </FormLabel>
                      </FormItem>
                      <FormItem className="flex items-center rounded-lg border bg-background px-3 py-2 space-x-3 space-y-0">
                        <FormControl>
                          <RadioGroupItem value="container" />
                        </FormControl>
                        <FormLabel className="font-normal cursor-pointer flex items-center gap-2">
                          <Truck className="h-4 w-4 text-cyan-600" />
                          Container handling (receiving)
                        </FormLabel>
                      </FormItem>
                        </>
                      ) : null}
                    </RadioGroup>
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Product Sub-Type Selection (New/Restock) */}
            {inventoryType === "product" && (
              <FormField
                control={form.control}
                name="productSubType"
                render={({ field }) => (
                  <FormItem className="space-y-3 rounded-xl border bg-card/90 p-4 shadow-sm">
                    <FormLabel className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">
                      <Boxes className="h-3.5 w-3.5 text-violet-600" />
                      Product Type
                    </FormLabel>
                    <FormControl>
                      <RadioGroup
                        onValueChange={(value) => {
                          field.onChange(value);
                          // Reset fields when switching between new/restock
                          if (value === "new") {
                            form.setValue("productId", "");
                            form.setValue("productName", "");
                            form.setValue("sku", "");
                            form.setValue("retailIdentifier", "");
                            setSingleExpiryDate(undefined);
                          } else {
                            form.setValue("productName", "");
                            form.setValue("sku", "");
                            form.setValue("retailIdentifier", "");
                            setSingleExpiryDate(undefined);
                          }
                        }}
                        value={field.value}
                        className="grid gap-2 sm:grid-cols-2"
                      >
                        <FormItem className="flex items-center rounded-lg border bg-background px-3 py-2 space-x-3 space-y-0">
                          <FormControl>
                            <RadioGroupItem value="new" />
                          </FormControl>
                          <FormLabel className="font-normal cursor-pointer">
                            New Product
                          </FormLabel>
                        </FormItem>
                        <FormItem className="flex items-center rounded-lg border bg-background px-3 py-2 space-x-3 space-y-0">
                          <FormControl>
                            <RadioGroupItem value="restock" />
                          </FormControl>
                          <FormLabel className="font-normal cursor-pointer">
                            Restock
                          </FormLabel>
                        </FormItem>
                      </RadioGroup>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {inventoryType === "product" && productSubType === "new" && (
              <FormField
                control={form.control}
                name="productEntryMode"
                render={({ field }) => (
                  <FormItem className="space-y-3 rounded-xl border bg-card/90 p-4 shadow-sm">
                    <FormLabel className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">
                      <Archive className="h-3.5 w-3.5 text-amber-600" />
                      Entry Mode
                    </FormLabel>
                    <FormControl>
                      <RadioGroup
                        onValueChange={(value) => {
                          field.onChange(value);
                          if (value === "single") {
                            clearAllVariantRows();
                            clearAllNewProductRows();
                          } else {
                            setSelectedProductImageFile(null);
                            setSelectedProductImagePreview("");
                            clearAllNewProductRows();
                          }
                        }}
                        value={field.value}
                        className="grid gap-2 sm:grid-cols-2"
                      >
                        <FormItem className="flex items-center rounded-lg border bg-background px-3 py-2 space-x-3 space-y-0">
                          <FormControl>
                            <RadioGroupItem value="single" />
                          </FormControl>
                          <FormLabel className="font-normal cursor-pointer">
                            Product without variant
                          </FormLabel>
                        </FormItem>
                        <FormItem className="flex items-center rounded-lg border bg-background px-3 py-2 space-x-3 space-y-0">
                          <FormControl>
                            <RadioGroupItem value="variants" />
                          </FormControl>
                          <FormLabel className="font-normal cursor-pointer">
                            Product With Variants (Color / Size)
                          </FormLabel>
                        </FormItem>
                      </RadioGroup>
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {/* Restock: Product Selection */}
            {inventoryType === "product" && productSubType === "restock" && canImportInbound && (
              <div className="flex flex-col gap-3 rounded-xl border border-dashed bg-muted/20 p-4">
                <div className="space-y-1">
                  <p className="text-sm font-medium">Bulk restock</p>
                  <p className="text-xs text-muted-foreground">
                    Download a CSV with your SKUs, fill quantities, and add multiple restock lines at once.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full sm:w-auto"
                  onClick={() => setBulkRestockImportOpen(true)}
                >
                  <Upload className="mr-2 h-4 w-4" />
                  Bulk restock import
                </Button>
              </div>
            )}
            {inventoryType === "product" && productSubType === "restock" && (
              <FormField
                control={form.control}
                name="productId"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Select Product to Restock *</FormLabel>
                    <FormControl>
                      <RestockProductCombobox
                        products={availableProductsForRestock}
                        value={field.value || ""}
                        onSelect={(selectedProduct) => {
                          field.onChange(selectedProduct.id);
                          form.setValue("productName", selectedProduct.productName);
                          form.setValue("sku", selectedProduct.sku || "");
                          setRestockImageUrls(extractImageUrls(selectedProduct));
                          setSingleUnitMeasurements({
                            unitLengthIn:
                              selectedProduct.unitLengthIn != null
                                ? String(selectedProduct.unitLengthIn)
                                : "",
                            unitWidthIn:
                              selectedProduct.unitWidthIn != null
                                ? String(selectedProduct.unitWidthIn)
                                : "",
                            unitHeightIn:
                              selectedProduct.unitHeightIn != null
                                ? String(selectedProduct.unitHeightIn)
                                : "",
                            unitWeightLb:
                              selectedProduct.unitWeightLb != null
                                ? String(selectedProduct.unitWeightLb)
                                : "",
                            weightUnit: "lb",
                          });
                        }}
                      />
                      </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {inventoryType === "product" && productSubType === "restock" && (
              <div className="space-y-2">
                <Label>Expiry date (optional, if applicable)</Label>
                <DatePicker date={singleExpiryDate} setDate={setSingleExpiryDate} />
                <p className="text-xs text-muted-foreground">
                  Use when this restock lot has a different shelf life than earlier stock. FEFO will
                  keep each expiry separate.
                </p>
              </div>
            )}

            {inventoryType === "product" && productSubType === "restock" && (
              <ProductUnitMeasurementsFields
                idPrefix="restock-m"
                value={singleUnitMeasurements}
                onChange={setSingleUnitMeasurements}
              />
            )}

            {inventoryType === "product" && productSubType === "restock" && restockImageUrls.length > 0 && (
              <div className="space-y-2">
                <Label>Current product picture</Label>
                <div className="rounded-lg border bg-muted/20 p-3">
                  <img
                    src={restockImageUrls[0]}
                    alt="Current product"
                    className="h-24 w-24 rounded-md border object-cover"
                  />
                  <p className="mt-2 text-xs text-muted-foreground">
                    This existing product photo will be reused for this restock request.
                  </p>
                </div>
              </div>
            )}

            {/* Container Size Selection */}
            {inventoryType === "container" && (
              <>
              <FormField
                control={form.control}
                name="containerSize"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Container Size <span className="font-normal text-muted-foreground">(optional)</span></FormLabel>
                    <Select 
                      onValueChange={field.onChange}
                      value={field.value}
                    >
                      <FormControl>
                        <SelectTrigger className="h-11 rounded-lg">
                          <SelectValue placeholder="Select container size (optional)" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {CONTAINER_SIZE_OPTIONS.map((size) => (
                          <SelectItem key={size} value={size}>
                            {size.replace(" feet", " Feet")}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {draftLines.length === 0 ? containerHandlingFields : null}
              </>
            )}

            {/* Product Name - hidden in single new product mode (use product rows instead) */}
            {(inventoryType !== "product" || productSubType === "new") &&
              !(inventoryType === "product" && productSubType === "new" && productEntryMode === "single") && (
              <FormField
                control={form.control}
                name="productName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{getNameLabel(inventoryType)}</FormLabel>
                    <FormControl>
                      <Input
                        placeholder={`Enter ${getTypeLabel(inventoryType).toLowerCase()} name`}
                        {...field}
                        readOnly={inventoryType === "box" || inventoryType === "pallet" || inventoryType === "container"}
                        className={`h-11 rounded-lg ${inventoryType === "box" || inventoryType === "pallet" || inventoryType === "container" ? "bg-muted" : ""}`}
                      />
                    </FormControl>
                    {(inventoryType === "box" || inventoryType === "pallet" || inventoryType === "container") && generatedId && (
                      <p className="text-xs text-muted-foreground">
                        ID will be auto-generated: {generatedId}
                      </p>
                    )}
                    {inventoryType === "container" && containerPricing && (
                      <p className="text-xs text-muted-foreground">
                        Pricing: ${containerPricing.price.toFixed(2)} per {containerSize} container
                      </p>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            {/* New products (single mode) — compact essential row; optionals behind More */}
            {inventoryType === "product" && productSubType === "new" && productEntryMode === "single" && (
              <div className="min-w-0 space-y-2 rounded-xl border bg-card/90 p-3 shadow-sm sm:p-4">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-sm font-medium">Products *</Label>
                  <p className="hidden text-[11px] text-muted-foreground sm:block">
                    Name, SKU, qty on one row — More for optionals
                  </p>
                </div>

                <div className="space-y-2">
                  {newProductRows.map((row, index) => {
                    const extrasOpen = expandedNewProductExtras.has(row.id);
                    const hasOptionalValue = Boolean(
                      row.retailIdentifier?.trim() ||
                        row.expiryDate ||
                        row.remarks?.trim() ||
                        row.imagePreviewUrl ||
                        row.measurements.unitLengthIn ||
                        row.measurements.unitWidthIn ||
                        row.measurements.unitHeightIn ||
                        row.measurements.unitWeightLb ||
                        row.trackingNumber?.trim()
                    );
                    const toggleExtras = () =>
                      setExpandedNewProductExtras((prev) => {
                        const next = new Set(prev);
                        if (next.has(row.id)) next.delete(row.id);
                        else next.add(row.id);
                        return next;
                      });
                    return (
                      <div
                        key={row.id}
                        className="min-w-0 rounded-lg border bg-background"
                      >
                        {/* Essential row: # | name | SKU | qty | More | remove */}
                        <div className="flex flex-wrap items-center gap-1.5 p-2 sm:flex-nowrap sm:gap-2 sm:p-2.5">
                          <span className="w-5 shrink-0 text-center text-xs font-semibold tabular-nums text-muted-foreground sm:w-7">
                            {index + 1}
                          </span>
                          <Input
                            placeholder="Product name *"
                            aria-label="Product name"
                            value={row.productName}
                            onChange={(e) =>
                              updateNewProductRow(row.id, { productName: e.target.value })
                            }
                            className="h-9 min-w-0 flex-1 basis-[min(100%,12rem)] rounded-md sm:basis-auto"
                          />
                          <Input
                            placeholder="SKU"
                            aria-label="SKU (optional)"
                            value={row.sku}
                            onChange={(e) =>
                              updateNewProductRow(row.id, { sku: e.target.value })
                            }
                            className="h-9 w-[7.5rem] shrink-0 rounded-md sm:w-[8.5rem]"
                          />
                          <Input
                            type="number"
                            min="1"
                            aria-label="Quantity"
                            value={row.quantity}
                            onChange={(e) =>
                              updateNewProductRow(row.id, {
                                quantity: Math.max(
                                  1,
                                  Number.parseInt(e.target.value || "1", 10)
                                ),
                              })
                            }
                            className="h-9 w-[4.25rem] shrink-0 rounded-md tabular-nums"
                          />
                          <div className="ml-auto flex shrink-0 items-center gap-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className={cn(
                                "h-9 gap-1 px-2 text-[11px]",
                                extrasOpen && "border-primary/40 bg-primary/5",
                                hasOptionalValue && !extrasOpen && "border-amber-300/80"
                              )}
                              onClick={toggleExtras}
                              aria-expanded={extrasOpen}
                            >
                              More
                              {hasOptionalValue && !extrasOpen ? (
                                <span className="text-[10px] text-amber-700">•</span>
                              ) : null}
                              <ChevronDown
                                className={cn(
                                  "h-3.5 w-3.5 transition-transform",
                                  extrasOpen && "rotate-180"
                                )}
                              />
                            </Button>
                            {newProductRows.length > 1 ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-9 w-9 text-destructive hover:text-destructive"
                                onClick={() => {
                                  removeNewProductRow(row.id);
                                  setExpandedNewProductExtras((prev) => {
                                    const next = new Set(prev);
                                    next.delete(row.id);
                                    return next;
                                  });
                                }}
                                aria-label={`Remove product ${index + 1}`}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            ) : null}
                          </div>
                        </div>

                        {extrasOpen ? (
                          <div className="grid grid-cols-2 gap-2 border-t bg-muted/20 px-2.5 py-2.5 sm:gap-3 sm:px-3 sm:py-3">
                            <div className="col-span-2 space-y-1 sm:col-span-1">
                              <Label className="text-[11px] text-muted-foreground">
                                UPC / EAN / FNSKU / ASIN
                              </Label>
                              <Input
                                placeholder="Identifier (optional)"
                                value={row.retailIdentifier}
                                onChange={(e) =>
                                  updateNewProductRow(row.id, {
                                    retailIdentifier: e.target.value,
                                  })
                                }
                                className="h-9 rounded-md"
                              />
                            </div>
                            <div className="col-span-2 space-y-1 sm:col-span-1">
                              <Label className="text-[11px] text-muted-foreground">Expiry</Label>
                              <DatePicker
                                className="h-9"
                                date={row.expiryDate}
                                setDate={(date) =>
                                  updateNewProductRow(row.id, { expiryDate: date })
                                }
                              />
                            </div>
                            <div className="col-span-2">
                              <ProductUnitMeasurementsFields
                                compact
                                idPrefix={`np-m-${row.id}`}
                                value={row.measurements}
                                onChange={(measurements) =>
                                  updateNewProductRow(row.id, { measurements })
                                }
                              />
                            </div>
                            <div className="col-span-2 space-y-1">
                              <Label className="text-[11px] text-muted-foreground">Remarks</Label>
                              <Textarea
                                placeholder="Notes for this product"
                                value={row.remarks}
                                onChange={(e) =>
                                  updateNewProductRow(row.id, { remarks: e.target.value })
                                }
                                className="min-h-[52px] rounded-md text-sm"
                              />
                            </div>
                            <div className="col-span-2 space-y-1.5">
                              <Label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                                <ImagePlus className="h-3.5 w-3.5" />
                                Picture
                              </Label>
                              <Input
                                type="file"
                                accept="image/*"
                                onChange={(e) => handleNewProductImageSelect(row.id, e)}
                                className="h-9 rounded-md text-xs file:mr-2 file:text-xs"
                              />
                              {row.imagePreviewUrl ? (
                                <div className="rounded-md border bg-background p-2">
                                  <img
                                    src={row.imagePreviewUrl}
                                    alt={`${row.productName || "Product"} preview`}
                                    className="h-14 w-14 rounded-md border object-cover"
                                  />
                                </div>
                              ) : null}
                            </div>
                            {createsMultipleInboundRequests &&
                            inboundTrackingMode === "per_item" ? (
                              <div className="col-span-2 space-y-1 border-t pt-2">
                                <Label className="text-[11px] font-medium text-muted-foreground">
                                  Tracking
                                </Label>
                                <InboundTrackingFields
                                  compact
                                  idPrefix={`product-trk-${row.id}`}
                                  value={{
                                    trackingNumber: row.trackingNumber,
                                    carrier: row.carrier,
                                  }}
                                  onChange={(next) =>
                                    updateNewProductRow(row.id, {
                                      trackingNumber: next.trackingNumber,
                                      carrier: next.carrier,
                                    })
                                  }
                                />
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>

                <div className="flex sm:justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9 w-full sm:w-auto"
                    onClick={addNewProductRow}
                  >
                    <Plus className="mr-1.5 h-4 w-4" />
                    Add Product
                  </Button>
                </div>
              </div>
            )}

            {inventoryType === "product" && productSubType === "new" && productEntryMode !== "single" && (
              <>
                <FormField
                  control={form.control}
                  name="retailIdentifier"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>UPC / EAN / FNSKU / ASIN (optional)</FormLabel>
                      <FormControl>
                        <Input
                          placeholder="Enter one identifier if applicable"
                          {...field}
                          className="h-11 rounded-lg"
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <div className="space-y-2">
                  <Label>Expiry date (optional, if applicable)</Label>
                  <DatePicker date={singleExpiryDate} setDate={setSingleExpiryDate} />
                  <p className="text-xs text-muted-foreground">
                    {productEntryMode === "variants"
                      ? "Applies to the whole product; each variant request will include the same expiry when applicable."
                      : "Use when the product has a shelf life or lot expiry."}
                  </p>
                </div>
                <ProductUnitMeasurementsFields
                  idPrefix="variant-or-single-m"
                  value={singleUnitMeasurements}
                  onChange={setSingleUnitMeasurements}
                />
              </>
            )}

            {inventoryType === "product" && productSubType === "new" && productEntryMode === "variants" && (
              <div className="space-y-4 rounded-xl border bg-card p-4 shadow-sm">
                <p className="text-sm font-medium">Variant Builder</p>
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5">
                      <Label>Colors (comma separated)</Label>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button type="button" variant="ghost" size="icon" className="h-5 w-5">
                              <CircleHelp className="h-3.5 w-3.5 text-muted-foreground" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent side="top" className="max-w-xs text-xs">
                            Add color names separated by commas. Example: Black, White, Red
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </div>
                    <Input
                      placeholder="Black, White, Red"
                      value={variantColorInput}
                      onChange={(e) => setVariantColorInput(e.target.value)}
                      className="h-11 rounded-lg"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5">
                      <Label>Sizes (comma separated)</Label>
                      <TooltipProvider>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button type="button" variant="ghost" size="icon" className="h-5 w-5">
                              <CircleHelp className="h-3.5 w-3.5 text-muted-foreground" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent side="top" className="max-w-xs text-xs">
                            Add sizes separated by commas. Example: S, M, L, XL
                          </TooltipContent>
                        </Tooltip>
                      </TooltipProvider>
                    </div>
                    <Input
                      placeholder="S, M, L, XL"
                      value={variantSizeInput}
                      onChange={(e) => setVariantSizeInput(e.target.value)}
                      className="h-11 rounded-lg"
                    />
                  </div>
                </div>
                <Button type="button" variant="outline" className="h-10 rounded-lg" onClick={regenerateVariantRows}>
                  Generate Variants
                </Button>
                {variantRows.length > 0 && (
                  <div className="space-y-2">
                    {variantRows.map((row) => (
                      <div key={row.id} className="space-y-3 rounded-lg border bg-background p-3">
                        <div className="grid gap-3 md:grid-cols-4">
                          <div className="text-sm">
                            <p className="text-muted-foreground">Color</p>
                            <p className="font-medium">{row.color}</p>
                          </div>
                          <div className="text-sm">
                            <p className="text-muted-foreground">Size</p>
                            <p className="font-medium">{row.size}</p>
                          </div>
                          <div className="space-y-1 md:col-span-2">
                            <Label>Variant SKU</Label>
                            <Input
                              value={row.sku}
                              onChange={(e) => updateVariantRow(row.id, { sku: e.target.value })}
                              className="h-10 rounded-lg"
                            />
                          </div>
                        </div>
                        <div className="grid gap-3 md:grid-cols-3">
                          <div className="space-y-1">
                            <Label>Qty</Label>
                            <Input
                              type="number"
                              min="1"
                              value={row.quantity}
                              onChange={(e) =>
                                updateVariantRow(row.id, {
                                  quantity: Math.max(1, Number.parseInt(e.target.value || "1", 10)),
                                })
                              }
                              className="h-10 rounded-lg"
                            />
                          </div>
                          <div className="space-y-2 md:col-span-2">
                            <Label className="flex items-center gap-2 text-foreground">
                              <ImagePlus className="h-4 w-4" />
                              Picture for this variant (optional)
                            </Label>
                            <Input
                              type="file"
                              accept="image/*"
                              onChange={(e) => handleVariantImageSelect(row.id, e)}
                              className="rounded-lg"
                            />
                            <p className="text-xs text-muted-foreground">
                              Each variant can use a different photo. Max 5 MB, same as the main product upload.
                            </p>
                            {row.imagePreviewUrl && (
                              <div className="flex flex-wrap items-end gap-2">
                                <div className="rounded-lg border bg-muted/20 p-2">
                                  <img
                                    src={row.imagePreviewUrl}
                                    alt={`${row.color} / ${row.size} preview`}
                                    className="h-20 w-20 rounded-md border object-cover"
                                  />
                                </div>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 text-muted-foreground"
                                  onClick={() => clearVariantRowImage(row.id)}
                                >
                                  Remove picture
                                </Button>
                              </div>
                            )}
                          </div>
                        </div>
                        {createsMultipleInboundRequests && inboundTrackingMode === "per_item" && (
                          <div className="space-y-1 border-t pt-3">
                            <Label className="text-xs font-medium text-muted-foreground">
                              Shipment tracking (optional)
                            </Label>
                            <InboundTrackingFields
                              compact
                              idPrefix={`variant-trk-${row.id}`}
                              value={{
                                trackingNumber: row.trackingNumber,
                                carrier: row.carrier,
                              }}
                              onChange={(next) =>
                                updateVariantRow(row.id, {
                                  trackingNumber: next.trackingNumber,
                                  carrier: next.carrier,
                                })
                              }
                            />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {((inventoryType === "product" &&
              productSubType === "new" &&
              productEntryMode !== "variants" &&
              productEntryMode !== "single") ||
              inventoryType === "box" ||
              inventoryType === "pallet") && (
              <div className="space-y-2">
                <Label htmlFor="productImage" className="flex items-center gap-2">
                  <ImagePlus className="h-4 w-4" />
                  {inventoryType === "box"
                    ? "Carton Picture (Optional)"
                    : inventoryType === "pallet"
                      ? "Pallet Picture (Optional)"
                      : "Product Picture (Optional)"}
                </Label>
                <Input
                  id="productImage"
                  type="file"
                  accept="image/*"
                  onChange={handleProductImageSelect}
                  className="rounded-lg"
                />
                <p className="text-xs text-muted-foreground">
                  {inventoryType === "box"
                    ? "Upload if available. A default placeholder will be shown when no image is provided."
                    : inventoryType === "pallet"
                      ? "Upload if available. A default placeholder will be shown when no image is provided."
                      : "Upload if available. A default placeholder will be shown when no image is provided."}
                </p>
                {selectedProductImagePreview && (
                  <div className="rounded-lg border bg-muted/20 p-3">
                    <img
                      src={selectedProductImagePreview}
                      alt="Selected preview"
                      className="h-24 w-24 rounded-md border object-cover"
                    />
                  </div>
                )}
              </div>
            )}

            {!(
              inventoryType === "product" &&
              productSubType === "new" &&
              (productEntryMode === "variants" || productEntryMode === "single")
            ) && (
              <FormField
                control={form.control}
                name="quantity"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Quantity</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        min="1"
                        {...field}
                        onChange={(e) => field.onChange(parseInt(e.target.value) || 1)}
                        value={field.value}
                        className="h-11 rounded-lg"
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}

            <div className="space-y-3 rounded-xl border bg-card/90 p-4 shadow-sm">
              <div>
                <Label className="flex items-center gap-2 text-sm font-medium">
                  <Truck className="h-4 w-4" />
                  Inbound shipment tracking (optional)
                </Label>
                <p className="mt-1 text-xs text-muted-foreground">
                  Uses the same tracking as the inventory table. Carrier status refreshes every 3 hours.
                </p>
              </div>

              {createsMultipleInboundRequests && (
                <RadioGroup
                  value={inboundTrackingMode}
                  onValueChange={(v) => setInboundTrackingMode(v as "shared" | "per_item")}
                  className="space-y-2"
                >
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="shared" id="inbound-trk-shared" />
                    <Label htmlFor="inbound-trk-shared" className="font-normal">
                      One tracking number for all items in this submission
                    </Label>
                  </div>
                  <div className="flex items-center space-x-2">
                    <RadioGroupItem value="per_item" id="inbound-trk-per-item" />
                    <Label htmlFor="inbound-trk-per-item" className="font-normal">
                      Separate tracking per item
                    </Label>
                  </div>
                </RadioGroup>
              )}

              {(!createsMultipleInboundRequests || inboundTrackingMode === "shared") && (
                <InboundTrackingFields
                  idPrefix="inbound-trk-shared"
                  value={sharedInboundTracking}
                  onChange={setSharedInboundTracking}
                />
              )}

              {createsMultipleInboundRequests && inboundTrackingMode === "per_item" && (
                <p className="text-xs text-muted-foreground">
                  Enter tracking on each product or variant card above.
                </p>
              )}
            </div>

            {!(
              inventoryType === "product" &&
              productSubType === "new" &&
              productEntryMode === "single"
            ) && (
            <FormField
              control={form.control}
              name="remarks"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Remarks (Optional)</FormLabel>
                  <FormControl>
                    <Textarea
                      placeholder="Add any additional notes or remarks about this inventory request..."
                      className="min-h-[110px] rounded-lg"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            )}
            </>
            ) : (
              <p className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">
                Your imported items are listed above. Review them, then submit one inbound batch to admin.
              </p>
            )}

            {extraBeforeSubmit ? (
              <div className="pt-1">{extraBeforeSubmit}</div>
            ) : null}
          </div>
        </div>
        <div
          className={
            isInline
              ? "flex flex-col-reverse gap-2 border-t bg-background px-3 py-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end sm:gap-2 sm:px-6 sm:py-4"
              : "mt-auto flex shrink-0 flex-col-reverse gap-2 border-t bg-background/95 px-3 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/85 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end sm:px-6 sm:py-4"
          }
        >
          <Button
            type="button"
            variant="outline"
            className="h-11 w-full rounded-lg px-5 sm:h-10 sm:w-auto"
            onClick={() => {
              if (mode === "dialog") {
                setOpen(false);
                resetImageStates();
                setVariantColorInput("");
                setVariantSizeInput("");
                clearAllVariantRows();
                clearAllNewProductRows();
                setSingleExpiryDate(undefined);
                resetInboundTrackingState();
              } else {
                form.reset({
                  inventoryType: "product",
                  productSubType: "new",
                  productEntryMode: "single",
                  productId: "",
                  productName: "",
                  sku: "",
                  containerSize: undefined,
                  quantity: 1,
                  remarks: "",
                  retailIdentifier: "",
                });
                resetImageStates();
                setVariantColorInput("");
                setVariantSizeInput("");
                clearAllVariantRows();
                clearAllNewProductRows();
                setSingleExpiryDate(undefined);
                resetInboundTrackingState();
              }
            }}
            disabled={isLoading}
          >
            Cancel
          </Button>
          <Button
            type={draftLines.length > 0 ? "button" : "submit"}
            className="h-11 w-full rounded-lg px-5 shadow-sm sm:h-10 sm:w-auto"
            disabled={isLoading}
            onClick={draftLines.length > 0 ? () => void submitDraftBatch() : undefined}
          >
            {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {draftLines.length > 0
              ? isQuickStock
                ? `Receive & put away (${draftLines.length})`
                : `Submit batch (${draftLines.length})`
              : isQuickStock
                ? "Receive & put away"
                : "Submit Request"}
          </Button>
        </div>
      </form>
    </Form>
  );

  if (mode === "inline") {
    return (
      <>
      <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-sm">
        <div className="space-y-1 border-b px-3 py-3 sm:px-6 sm:py-4">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold tracking-tight sm:text-lg">
                {isQuickStock ? "Quick Add — full inbound + putaway" : "Add Inventory Request"}
              </h2>
              <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">
                {isQuickStock
                  ? "Enter full inbound product details and putaway destination. Stock is added to the client immediately."
                  : "Submit an inventory request. Admin will review and approve it."}
          </p>
        </div>
            {canImportInbound && !(inventoryType === "product" && productSubType === "restock") && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-10 w-full shrink-0 sm:h-9 sm:w-auto"
                onClick={() => setBulkImportOpen(true)}
              >
                <Upload className="mr-1.5 h-4 w-4" />
                Import
              </Button>
            )}
      </div>
        </div>
        <div className="flex min-w-0 flex-col">{formBody}</div>
      </div>
        {canImportInbound ? (
          <>
            <InboundBulkImportDialog
              open={bulkImportOpen}
              onOpenChange={setBulkImportOpen}
              ownerId={ownerId}
              ownerName={ownerName}
              onRowsImported={handleBulkRowsImported}
            />
            <InboundBulkRestockDialog
              open={bulkRestockImportOpen}
              onOpenChange={setBulkRestockImportOpen}
              inventory={existingInventory}
              onRowsImported={handleBulkRowsImported}
            />
          </>
        ) : null}
      </>
    );
  }

  return (
    <>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button>
          <Plus className="mr-2 h-4 w-4" />
          Add Inventory
        </Button>
      </SheetTrigger>
      <SheetContent
        side="right"
        className="flex h-full max-h-[100dvh] w-full flex-col gap-0 border-l p-0 sm:max-w-xl md:max-w-[50vw]"
      >
        <SheetHeader className="space-y-2 border-b bg-gradient-to-r from-background via-background to-primary/5 px-6 pb-4 pt-6 pr-14 text-left">
          <div className="flex items-start justify-between gap-3 pr-2">
          <p className="inline-flex w-fit items-center rounded-full border border-primary/15 bg-primary/5 px-2.5 py-1 text-[11px] font-medium uppercase tracking-wide text-primary">
            Request Workspace
          </p>
            {canImportInbound && !(inventoryType === "product" && productSubType === "restock") && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0 -mt-0.5"
                onClick={() => setBulkImportOpen(true)}
              >
                <Upload className="mr-1.5 h-4 w-4" />
                Import
              </Button>
            )}
          </div>
          <SheetTitle className="text-[1.55rem] tracking-tight">Add Inventory Request</SheetTitle>
          <SheetDescription>
            Submit an inventory request. Admin will review and approve it.
          </SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col">{formBody}</div>
      </SheetContent>
    </Sheet>
    {canImportInbound ? (
      <>
        <InboundBulkImportDialog
          open={bulkImportOpen}
          onOpenChange={setBulkImportOpen}
          ownerId={ownerId}
          ownerName={ownerName}
          onRowsImported={handleBulkRowsImported}
        />
        <InboundBulkRestockDialog
          open={bulkRestockImportOpen}
          onOpenChange={setBulkRestockImportOpen}
          inventory={existingInventory}
          onRowsImported={handleBulkRowsImported}
        />
      </>
    ) : null}
    </>
  );
}

