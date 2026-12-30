"use client";

import { useEffect, useMemo, useState } from "react";
import { collection, getDocs } from "firebase/firestore";
import type { AdminShopifyOrder } from "@/lib/shopify-admin-orders";
import type { InventoryItem } from "@/types";
import { isIntegrationInventorySource } from "@/lib/integration-inventory-sources";
import { db } from "@/lib/firebase";
import { useToast } from "@/hooks/use-toast";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Loader2, Package, Truck, ChevronsUpDown, Check, Search, Plus, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { QuickFulfillInvoiceOffer } from "@/components/admin/quick-fulfill-invoice-offer";
import { CreateOutboundInvoiceDialog } from "@/components/admin/create-outbound-invoice-dialog";
import type { ShippedItem } from "@/types";

type WarehouseAllocDraft = {
  key: string;
  inventoryId: string;
  quantity: number;
};

type LineDraft = {
  shopifyLineItemId: string;
  title: string;
  sku: string | null;
  /** Shopify order line qty (fulfilled on Shopify as the listing qty). */
  orderQty: number;
  /** One or more warehouse products + units to deduct in PrepCorex. */
  warehouseItems: WarehouseAllocDraft[];
};

function newWarehouseAllocKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `wh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  order: AdminShopifyOrder | null;
  getAuthToken: () => Promise<string>;
  onCompleted: () => void;
  /** Prefill from PrepCorex Buy Labels → Quick Fulfill handoff. */
  labelHandoff?: {
    inventoryProductId?: string | null;
    trackingNumber?: string | null;
    trackingCompany?: string | null;
    labelPrice?: number | null;
    labelPurchaseId?: string | null;
  } | null;
};

function suggestInventoryId(lineSku: string | null, inventory: InventoryItem[]): string {
  const sku = (lineSku || "").trim().toLowerCase();
  if (!sku) return "";
  const exact = inventory.find(
    (item) => String(item.sku || "").trim().toLowerCase() === sku && item.quantity > 0
  );
  if (exact) return exact.id;
  const any = inventory.find((item) => String(item.sku || "").trim().toLowerCase() === sku);
  return any?.id || "";
}

export function ShopifyQuickFulfillDialog({
  open,
  onOpenChange,
  order,
  getAuthToken,
  onCompleted,
  labelHandoff = null,
}: Props) {
  const { toast } = useToast();
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [loadingInventory, setLoadingInventory] = useState(false);
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [trackingNumber, setTrackingNumber] = useState("");
  const [trackingCompany, setTrackingCompany] = useState("");
  const [notifyCustomer, setNotifyCustomer] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [productPickerTarget, setProductPickerTarget] = useState<{
    lineIndex: number;
    warehouseIndex: number;
  } | null>(null);
  const [productPickerSearch, setProductPickerSearch] = useState("");
  const [postFulfillShippedId, setPostFulfillShippedId] = useState<string | null>(null);
  const [invoiceShipment, setInvoiceShipment] = useState<ShippedItem | null>(null);
  const [invoiceMode, setInvoiceMode] = useState<"prepcorex" | "crm_draft">("prepcorex");
  const [invoiceClient, setInvoiceClient] = useState<{
    uid: string;
    name: string;
    email: string;
    phone: string;
  } | null>(null);
  const [labelPrice, setLabelPrice] = useState("");

  useEffect(() => {
    if (!open || !order) return;

    setPostFulfillShippedId(null);
    setTrackingNumber(
      (labelHandoff?.trackingNumber || "").trim() || order.trackingNumbers[0] || ""
    );
    setTrackingCompany(
      (labelHandoff?.trackingCompany || "").trim() || order.trackingCompanies[0] || ""
    );
    setNotifyCustomer(true);
    setProductPickerTarget(null);
    setProductPickerSearch("");
    setLabelPrice(
      labelHandoff?.labelPrice != null && Number.isFinite(Number(labelHandoff.labelPrice))
        ? String(Number(labelHandoff.labelPrice).toFixed(2))
        : ""
    );

    let cancelled = false;
    const load = async () => {
      setLoadingInventory(true);
      try {
        const snap = await getDocs(collection(db, `users/${order.ownerUserId}/inventory`));
        if (cancelled) return;
        const items = snap.docs
          .map((docSnap) => ({
            id: docSnap.id,
            ...(docSnap.data() as Omit<InventoryItem, "id">),
          }))
          .filter((item) => !isIntegrationInventorySource((item as { source?: string }).source));
        setInventory(items);

        const handoffProductId = (labelHandoff?.inventoryProductId || "").trim();
        const drafts: LineDraft[] = order.lineItems.map((li, index) => {
          const suggested = suggestInventoryId(li.sku, items);
          const useHandoff =
            Boolean(handoffProductId) &&
            items.some((item) => item.id === handoffProductId) &&
            index === 0;
          return {
            shopifyLineItemId: li.id,
            title: li.variantTitle ? `${li.title} · ${li.variantTitle}` : li.title,
            sku: li.sku,
            orderQty: li.quantity,
            warehouseItems: [
              {
                key: newWarehouseAllocKey(),
                inventoryId: useHandoff ? handoffProductId : suggested,
                // Default warehouse qty to Shopify qty when a product is mapped.
                quantity: useHandoff || suggested ? li.quantity : 0,
              },
            ],
          };
        });
        if (drafts.length === 0 && handoffProductId && items.some((i) => i.id === handoffProductId)) {
          const product = items.find((i) => i.id === handoffProductId)!;
          drafts.push({
            shopifyLineItemId: "manual",
            title: product.productName || "Warehouse product",
            sku: product.sku || null,
            orderQty: 1,
            warehouseItems: [
              {
                key: newWarehouseAllocKey(),
                inventoryId: handoffProductId,
                quantity: 1,
              },
            ],
          });
        }
        setLines(drafts);
      } catch (error) {
        if (!cancelled) {
          toast({
            variant: "destructive",
            title: "Could not load warehouse inventory",
            description: error instanceof Error ? error.message : "Try again.",
          });
          setInventory([]);
          setLines([]);
        }
      } finally {
        if (!cancelled) setLoadingInventory(false);
      }
    };

    void load();
    return () => {
      cancelled = true;
    };
  }, [open, order, toast, labelHandoff]);

  const selectableInventory = useMemo(() => {
    return inventory
      .filter((item) => !isIntegrationInventorySource((item as { source?: string }).source))
      .filter((item) => item.status !== "Out of Stock" || item.quantity > 0)
      .sort((a, b) => a.productName.localeCompare(b.productName));
  }, [inventory]);

  const filteredPickerInventory = useMemo(() => {
    const q = productPickerSearch.trim().toLowerCase();
    if (!q) return selectableInventory;
    return selectableInventory.filter(
      (item) =>
        item.productName.toLowerCase().includes(q) ||
        String(item.sku || "")
          .toLowerCase()
          .includes(q)
    );
  }, [selectableInventory, productPickerSearch]);

  const updateWarehouseItem = (
    lineIndex: number,
    warehouseIndex: number,
    patch: Partial<WarehouseAllocDraft>
  ) => {
    setLines((prev) =>
      prev.map((line, i) => {
        if (i !== lineIndex) return line;
        return {
          ...line,
          warehouseItems: line.warehouseItems.map((row, wi) =>
            wi === warehouseIndex ? { ...row, ...patch } : row
          ),
        };
      })
    );
  };

  const addWarehouseItem = (lineIndex: number) => {
    setLines((prev) =>
      prev.map((line, i) => {
        if (i !== lineIndex) return line;
        return {
          ...line,
          warehouseItems: [
            ...line.warehouseItems,
            { key: newWarehouseAllocKey(), inventoryId: "", quantity: 1 },
          ],
        };
      })
    );
  };

  const removeWarehouseItem = (lineIndex: number, warehouseIndex: number) => {
    setLines((prev) =>
      prev.map((line, i) => {
        if (i !== lineIndex) return line;
        if (line.warehouseItems.length <= 1) return line;
        return {
          ...line,
          warehouseItems: line.warehouseItems.filter((_, wi) => wi !== warehouseIndex),
        };
      })
    );
  };

  const submit = async () => {
    if (!order) return;

    for (const line of lines) {
      for (const row of line.warehouseItems) {
        if (!row.inventoryId) continue;
        if (row.quantity <= 0) {
          toast({
            variant: "destructive",
            title: "Invalid warehouse quantity",
            description: `Enter a warehouse ship quantity greater than 0 for "${line.title}".`,
          });
          return;
        }
        const inv = inventory.find((item) => item.id === row.inventoryId);
        if (!inv) {
          toast({
            variant: "destructive",
            title: "Product missing",
            description: `Warehouse product for "${line.title}" was not found.`,
          });
          return;
        }
      }
    }

    // Aggregate per inventory for stock check against duplicates
    const needed = new Map<string, number>();
    for (const line of lines) {
      for (const row of line.warehouseItems) {
        if (!row.inventoryId) continue;
        needed.set(row.inventoryId, (needed.get(row.inventoryId) || 0) + row.quantity);
      }
    }
    for (const [inventoryId, qty] of needed) {
      const inv = inventory.find((item) => item.id === inventoryId);
      if (!inv || inv.quantity < qty) {
        toast({
          variant: "destructive",
          title: "Insufficient warehouse stock",
          description: `${inv?.productName || inventoryId} has ${inv?.quantity ?? 0} available, but ${qty} requested.`,
        });
        return;
      }
    }

    const apiLines = lines.flatMap((line) =>
      line.warehouseItems
        .filter((row) => row.inventoryId && row.quantity > 0)
        .map((row) => ({
          shopifyLineItemId: line.shopifyLineItemId,
          inventoryId: row.inventoryId,
          quantity: row.quantity,
          shopifyLineTitle: line.title || undefined,
          shopifyLineSku: line.sku || undefined,
          shopifyOrderQty: line.orderQty,
        }))
    );
    const mappedAny = apiLines.length > 0;
    const shopifyOrderLines = lines
      .filter((line) => line.shopifyLineItemId && line.shopifyLineItemId !== "manual")
      .map((line) => ({
        id: line.shopifyLineItemId,
        title: line.title || "Shopify line",
        sku: line.sku || null,
        quantity: line.orderQty,
      }));

    setSubmitting(true);
    try {
      const token = await getAuthToken();
      const res = await fetch("/api/shopify/quick-fulfill", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          userId: order.ownerUserId,
          shop: order.shop,
          orderId: order.id,
          orderName: order.name,
          orderNumber: order.orderNumber,
          shipTo: [
            order.shippingAddress?.name,
            order.shippingAddress?.company,
            order.shippingAddress?.address1,
            order.shippingAddress?.address2,
            [order.shippingAddress?.city, order.shippingAddress?.province, order.shippingAddress?.zip]
              .filter(Boolean)
              .join(", "),
            order.shippingAddress?.country,
          ]
            .filter(Boolean)
            .join(", ") || undefined,
          lines: apiLines,
          shopifyOrderLines:
            shopifyOrderLines.length > 0 ? shopifyOrderLines : undefined,
          tracking_number: trackingNumber || undefined,
          tracking_company: trackingCompany || undefined,
          notify_customer: notifyCustomer,
          label_price: (() => {
            const n = Number.parseFloat(labelPrice);
            return Number.isFinite(n) && n > 0 ? n : undefined;
          })(),
          label_purchase_id: labelHandoff?.labelPurchaseId || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof data.error === "string" ? data.error : "Quick fulfill failed");
      }

      toast({
        title: data.alreadyProcessed ? "Already fulfilled" : "Order fulfilled & dispatched",
        description: data.alreadyProcessed
          ? "This Shopify order was already quick-fulfilled."
          : mappedAny
            ? "Warehouse stock deducted, Shopify marked fulfilled, and a shipped order was created."
            : "Shopify marked fulfilled with tracking. Select the warehouse product later from Shipped Orders.",
      });
      if (Array.isArray(data.syncErrors) && data.syncErrors.length) {
        toast({
          variant: "destructive",
          title: "PrepCorex updated; Shopify inventory sync had issues",
          description: data.syncErrors.slice(0, 2).join("; "),
        });
      }
      if (Number(data.warehouseShortfall) > 0) {
        toast({
          variant: "destructive",
          title: "Client inventory updated; some bin qty was not found",
          description: `Could not deduct ${data.warehouseShortfall} unit(s) from Warehouse Ops bins (SKU/bin mismatch). Check inventory search and adjust the carton qty.`,
        });
      }
      const shippedId = String(data.shippedId || "").trim();
      if (shippedId && !data.alreadyProcessed) {
        setPostFulfillShippedId(shippedId);
        onCompleted();
        return;
      }
      onOpenChange(false);
      onCompleted();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Quick fulfill failed",
        description: error instanceof Error ? error.message : "Unknown error",
      });
    } finally {
      setSubmitting(false);
    }
  };

  const clientUser = order
    ? {
        uid: order.ownerUserId,
        name: order.ownerName,
        email: order.ownerEmail || "",
        phone: "",
      }
    : null;

  const finishFulfillDialog = () => {
    setPostFulfillShippedId(null);
    onOpenChange(false);
  };

  return (
    <>
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-4 overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Truck className="h-5 w-5 text-emerald-600" />
            {postFulfillShippedId ? "Fulfilled — create invoice?" : "Quick Fulfill & Dispatch"}
          </DialogTitle>
          <DialogDescription>
            {postFulfillShippedId
              ? "Invoice now or skip and create it later from Shipped Orders."
              : "Shopify keeps the order line qty. Warehouse product is optional — fulfill with tracking now, then select or correct the product later from Shipped Orders."}
          </DialogDescription>
        </DialogHeader>

        {order && postFulfillShippedId && clientUser ? (
          <QuickFulfillInvoiceOffer
            channelLabel="Shopify"
            shippedId={postFulfillShippedId}
            clientUser={clientUser}
            onCloseForNow={finishFulfillDialog}
            onOpenInvoice={(shipment, mode) => {
              setInvoiceClient(clientUser);
              setInvoiceMode(mode);
              setInvoiceShipment(shipment);
              finishFulfillDialog();
            }}
          />
        ) : order ? (
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
            <div className="rounded-md border bg-muted/30 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{order.name || `#${order.orderNumber}`}</span>
                <Badge variant="outline" className="text-[10px]">
                  {order.ownerName}
                </Badge>
                <Badge variant="outline" className="text-[10px]">
                  {order.shopName || order.shop.replace(".myshopify.com", "")}
                </Badge>
              </div>
              <p className="mt-1 text-muted-foreground">
                {order.customerName || order.email || "Customer"}
              </p>
            </div>

            {loadingInventory ? (
              <div className="flex items-center justify-center py-8 text-muted-foreground">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Loading warehouse inventory…
              </div>
            ) : (
              <div className="space-y-3">
                  {lines.map((line, index) => {
                    const warehouseTotal = line.warehouseItems.reduce(
                      (sum, row) => sum + Math.max(0, row.quantity || 0),
                      0
                    );
                    return (
                      <div key={line.shopifyLineItemId} className="rounded-lg border p-3 space-y-3">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium text-sm truncate">{line.title}</p>
                            <p className="text-xs text-muted-foreground">
                              Shopify qty: {line.orderQty}
                              {line.sku ? ` · SKU: ${line.sku}` : ""}
                              {" · "}
                              Warehouse ship: {warehouseTotal}
                            </p>
                          </div>
                          <Package className="h-4 w-4 shrink-0 text-muted-foreground" />
                        </div>

                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <Label className="text-xs text-muted-foreground">
                              Warehouse products optional (qty can differ from Shopify)
                            </Label>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              onClick={() => addWarehouseItem(index)}
                            >
                              <Plus className="mr-1 h-3.5 w-3.5" />
                              Add product
                            </Button>
                          </div>

                          {line.warehouseItems.map((row, warehouseIndex) => {
                            const selected = inventory.find((item) => item.id === row.inventoryId);
                            const pickerOpen =
                              productPickerTarget?.lineIndex === index &&
                              productPickerTarget?.warehouseIndex === warehouseIndex;
                            return (
                              <div
                                key={row.key}
                                className="grid gap-3 rounded-md border bg-muted/20 p-2 sm:grid-cols-[1fr_7rem_auto]"
                              >
                                <div className="space-y-1.5">
                                  <Label className="text-xs">Warehouse product</Label>
                                  <Popover
                                    open={pickerOpen}
                                    modal={false}
                                    onOpenChange={(openNext) => {
                                      setProductPickerTarget(
                                        openNext
                                          ? { lineIndex: index, warehouseIndex }
                                          : null
                                      );
                                      if (!openNext) setProductPickerSearch("");
                                    }}
                                  >
                                    <PopoverTrigger asChild>
                                      <Button
                                        type="button"
                                        variant="outline"
                                        role="combobox"
                                        aria-expanded={pickerOpen}
                                        className="w-full justify-between font-normal"
                                      >
                                        <span className="flex min-w-0 flex-1 items-center gap-2 truncate text-left">
                                          <span className="truncate">
                                            {selected
                                              ? `${selected.productName}${
                                                  selected.sku ? ` (${selected.sku})` : ""
                                                }`
                                              : "Select product…"}
                                          </span>
                                          {selected?.source === "shopify" ? (
                                            <Badge
                                              variant="secondary"
                                              className="shrink-0 border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0 text-[10px] font-medium text-emerald-800 dark:text-emerald-200"
                                            >
                                              Shopify
                                            </Badge>
                                          ) : null}
                                        </span>
                                        <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                                      </Button>
                                    </PopoverTrigger>
                                    <PopoverContent
                                      className="z-[200] w-[min(100vw-2rem,28rem)] overflow-hidden p-0"
                                      align="start"
                                      side="bottom"
                                      sideOffset={4}
                                      collisionPadding={16}
                                      onOpenAutoFocus={(e) => e.preventDefault()}
                                      onCloseAutoFocus={(e) => e.preventDefault()}
                                      onWheel={(e) => e.stopPropagation()}
                                    >
                                      <div className="flex items-center gap-2 border-b px-3 py-2">
                                        <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
                                        <Input
                                          value={productPickerSearch}
                                          onChange={(e) => setProductPickerSearch(e.target.value)}
                                          placeholder="Search warehouse products…"
                                          className="h-8 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0"
                                          autoFocus
                                        />
                                      </div>
                                      <div
                                        className="max-h-[240px] overflow-y-scroll overscroll-contain p-1 touch-pan-y"
                                        onWheel={(e) => e.stopPropagation()}
                                      >
                                        <button
                                          type="button"
                                          className={cn(
                                            "flex w-full items-start gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground",
                                            !row.inventoryId && "bg-accent text-accent-foreground"
                                          )}
                                          onClick={() => {
                                            updateWarehouseItem(index, warehouseIndex, {
                                              inventoryId: "",
                                            });
                                            setProductPickerTarget(null);
                                            setProductPickerSearch("");
                                          }}
                                        >
                                          <Check
                                            className={cn(
                                              "mt-0.5 h-4 w-4 shrink-0",
                                              !row.inventoryId ? "opacity-100" : "opacity-0"
                                            )}
                                          />
                                          <div className="min-w-0 flex-1">
                                            <div className="font-medium">No warehouse product</div>
                                            <div className="text-xs text-muted-foreground">
                                              Fulfill Shopify now and select the product later
                                            </div>
                                          </div>
                                        </button>
                                        {filteredPickerInventory.length === 0 ? (
                                          <p className="py-6 text-center text-sm text-muted-foreground">
                                            No inventory found
                                          </p>
                                        ) : (
                                          filteredPickerInventory.map((item) => {
                                            const isSelected = row.inventoryId === item.id;
                                            const isShopifyLinked = item.source === "shopify";
                                            return (
                                              <button
                                                key={item.id}
                                                type="button"
                                                className={cn(
                                                  "flex w-full items-start gap-2 rounded-sm px-2 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground",
                                                  isSelected && "bg-accent text-accent-foreground"
                                                )}
                                                onClick={() => {
                                                  updateWarehouseItem(index, warehouseIndex, {
                                                    inventoryId: item.id,
                                                    quantity:
                                                      row.quantity > 0
                                                        ? row.quantity
                                                        : Math.max(1, line.orderQty || 1),
                                                  });
                                                  setProductPickerTarget(null);
                                                  setProductPickerSearch("");
                                                }}
                                              >
                                                <Check
                                                  className={cn(
                                                    "mt-0.5 h-4 w-4 shrink-0",
                                                    isSelected ? "opacity-100" : "opacity-0"
                                                  )}
                                                />
                                                <div className="min-w-0 flex-1">
                                                  <div className="flex items-start gap-2">
                                                    <span className="min-w-0 flex-1 truncate font-medium">
                                                      {item.productName}
                                                    </span>
                                                    {isShopifyLinked ? (
                                                      <Badge
                                                        variant="secondary"
                                                        className="shrink-0 border border-emerald-500/30 bg-emerald-500/10 px-1.5 py-0 text-[10px] font-medium text-emerald-800 dark:text-emerald-200"
                                                      >
                                                        Shopify
                                                      </Badge>
                                                    ) : null}
                                                  </div>
                                                  <div className="truncate text-xs text-muted-foreground">
                                                    {[
                                                      item.sku ? `SKU: ${item.sku}` : null,
                                                      `${item.quantity} avail`,
                                                      isShopifyLinked
                                                        ? "Linked catalog"
                                                        : "Warehouse stock",
                                                    ]
                                                      .filter(Boolean)
                                                      .join(" · ")}
                                                  </div>
                                                </div>
                                              </button>
                                            );
                                          })
                                        )}
                                      </div>
                                    </PopoverContent>
                                  </Popover>
                                  {selected ? (
                                    <p className="text-[11px] text-muted-foreground">
                                      Available: {selected.quantity}
                                      {selected.source === "shopify" ? (
                                        <>
                                          {" · "}
                                          <span className="text-emerald-700 dark:text-emerald-300">
                                            Shopify-linked — prefer warehouse-only stock if this was
                                            selected by mistake
                                          </span>
                                        </>
                                      ) : (
                                        " · Warehouse stock"
                                      )}
                                    </p>
                                  ) : (
                                    <p className="text-[11px] text-muted-foreground">
                                      Optional. Leave blank to fulfill Shopify now and select the
                                      product later.
                                    </p>
                                  )}
                                </div>

                                <div className="space-y-1.5">
                                  <Label className="text-xs">Warehouse qty</Label>
                                  <Input
                                    type="number"
                                    min={1}
                                    value={row.quantity}
                                    onChange={(e) =>
                                      updateWarehouseItem(index, warehouseIndex, {
                                        quantity: Math.max(
                                          0,
                                          Math.floor(Number(e.target.value) || 0)
                                        ),
                                      })
                                    }
                                  />
                                </div>

                                <div className="flex items-end">
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="h-10 w-10 text-muted-foreground hover:text-destructive"
                                    disabled={line.warehouseItems.length <= 1}
                                    onClick={() => removeWarehouseItem(index, warehouseIndex)}
                                    aria-label="Remove warehouse product"
                                  >
                                    <Trash2 className="h-4 w-4" />
                                  </Button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label>Tracking number</Label>
                <Input
                  value={trackingNumber}
                  onChange={(e) => setTrackingNumber(e.target.value)}
                  placeholder="1Z999…"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Carrier</Label>
                <Input
                  value={trackingCompany}
                  onChange={(e) => setTrackingCompany(e.target.value)}
                  placeholder="USPS, FedEx, UPS…"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Label price (USD)</Label>
              <Input
                type="number"
                min="0"
                step="0.01"
                value={labelPrice}
                onChange={(e) => setLabelPrice(e.target.value)}
                placeholder="0.00"
              />
              <p className="text-xs text-muted-foreground">
                Saved on the shipped order remarks and added to the client invoice. Prep is billed as
                DTC/FBM.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <Checkbox
                id="qf-notify"
                checked={notifyCustomer}
                onCheckedChange={(v) => setNotifyCustomer(v === true)}
              />
              <Label htmlFor="qf-notify">Notify customer by email</Label>
            </div>
          </div>
        ) : null}

        {!postFulfillShippedId ? (
          <DialogFooter>
            <Button variant="outline" disabled={submitting} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              disabled={submitting || loadingInventory || !order || lines.length === 0}
              onClick={() => void submit()}
            >
              {submitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Fulfill &amp; Dispatch
            </Button>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>

    {invoiceShipment && invoiceClient ? (
      <CreateOutboundInvoiceDialog
        open={Boolean(invoiceShipment)}
        onOpenChange={(next) => {
          if (!next) {
            setInvoiceShipment(null);
            setInvoiceClient(null);
          }
        }}
        clientUser={invoiceClient}
        shipments={[invoiceShipment]}
        mode={invoiceMode}
        onCreated={() => {
          setInvoiceShipment(null);
          setInvoiceClient(null);
        }}
      />
    ) : null}
    </>
  );
}
