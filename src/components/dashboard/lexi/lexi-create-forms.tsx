"use client";

import { useEffect, useMemo, useState } from "react";
import { collection, getDocs } from "firebase/firestore";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { db } from "@/lib/firebase";
import { isIntegrationInventorySource } from "@/lib/integration-inventory-sources";
import { cn } from "@/lib/utils";

export type LexiFormKind = "inbound_create" | "outbound_create" | "report_generate";

type InventoryOption = {
  id: string;
  productName: string;
  sku: string;
  quantity: number;
};

type OutboundLineDraft = {
  key: string;
  productId: string;
  productName: string;
  sku: string;
  quantity: string;
  packOf: string;
};

function Field({
  label,
  required,
  children,
}: {
  label: string;
  required?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
        {label}
        {required ? <span className="text-violet-600"> *</span> : null}
      </span>
      {children}
    </label>
  );
}

function selectClassName(extra?: string) {
  return cn(
    "flex h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-[13px] text-slate-900 shadow-sm outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-200 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100",
    extra
  );
}

function useClientInventory(userId: string | undefined) {
  const [items, setItems] = useState<InventoryOption[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const snap = await getDocs(collection(db, `users/${userId}/inventory`));
        if (cancelled) return;
        const next = snap.docs
          .map((d) => {
            const data = d.data() as Record<string, unknown>;
            return {
              id: d.id,
              productName: String(data.productName || "Product"),
              sku: data.sku != null ? String(data.sku) : "",
              quantity: Math.max(0, Math.floor(Number(data.quantity) || 0)),
              source: data.source != null ? String(data.source) : undefined,
            };
          })
          .filter((item) => !isIntegrationInventorySource(item.source))
          .sort((a, b) => a.productName.localeCompare(b.productName, undefined, { sensitivity: "base" }))
          .slice(0, 400);
        setItems(next);
      } catch {
        if (!cancelled) setItems([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [userId]);

  return { items, loading };
}

type InboundLineDraft = {
  key: string;
  productSubType: "new" | "restock";
  productId: string;
  productName: string;
  sku: string;
  quantity: string;
};

function newInboundLineKey(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function LexiInboundCreateForm({
  userId,
  disabled,
  initialIntent,
  onCancel,
  onSubmit,
}: {
  userId: string;
  disabled?: boolean;
  /** Rough chat details — prefill and let the user finish anything missing. */
  initialIntent?: import("@/lib/lexi/parse-inbound-intent").ParsedInboundIntent | null;
  onCancel: () => void;
  onSubmit: (fields: Record<string, unknown>) => Promise<void>;
}) {
  const { items, loading: inventoryLoading } = useClientInventory(userId);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hintApplied, setHintApplied] = useState(false);
  const [lines, setLines] = useState<InboundLineDraft[]>([
    {
      key: "1",
      productSubType: initialIntent?.productSubType || "new",
      productId: initialIntent?.productId || "",
      productName: initialIntent?.productName || "",
      sku: initialIntent?.sku || "",
      quantity: initialIntent?.quantity != null ? String(initialIntent.quantity) : "1",
    },
  ]);
  const [expiryDate, setExpiryDate] = useState(initialIntent?.expiryDate || "");
  const [retailIdentifier, setRetailIdentifier] = useState(
    initialIntent?.retailIdentifier || ""
  );
  const [trackingNumber, setTrackingNumber] = useState(initialIntent?.trackingNumber || "");
  const [carrier, setCarrier] = useState(initialIntent?.carrier || "");
  const [unitLengthIn, setUnitLengthIn] = useState("");
  const [unitWidthIn, setUnitWidthIn] = useState("");
  const [unitHeightIn, setUnitHeightIn] = useState("");
  const [unitWeightLb, setUnitWeightLb] = useState("");
  const [remarks, setRemarks] = useState(initialIntent?.remarks || "");

  const updateLine = (key: string, patch: Partial<InboundLineDraft>) => {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  useEffect(() => {
    if (hintApplied || inventoryLoading || !initialIntent) {
      if (!inventoryLoading && !initialIntent) setHintApplied(true);
      return;
    }

    let cancelled = false;
    void (async () => {
      const { matchInboundInventoryProduct } = await import("@/lib/lexi/parse-inbound-intent");
      if (cancelled) return;

      const sourceLines =
        initialIntent.lines?.length > 0
          ? initialIntent.lines
          : initialIntent.productName || initialIntent.quantity != null
            ? [
                {
                  productName: initialIntent.productName || "",
                  sku: initialIntent.sku,
                  quantity: initialIntent.quantity || 1,
                  productSubType: initialIntent.productSubType,
                  productId: initialIntent.productId,
                },
              ]
            : [];

      if (sourceLines.length === 0) {
        setHintApplied(true);
        return;
      }

      const unresolved: string[] = [];
      const nextLines: InboundLineDraft[] = sourceLines.map((src, index) => {
        const match = src.productName
          ? matchInboundInventoryProduct(items, src)
          : null;
        if (match && src.productSubType !== "new") {
          return {
            key: String(index + 1),
            productSubType: "restock" as const,
            productId: match.id,
            productName: match.productName || src.productName || "",
            sku: match.sku || src.sku || "",
            quantity: String(Math.max(1, src.quantity || 1)),
          };
        }
        if (src.productName && src.productSubType === "restock" && !match) {
          unresolved.push(src.productName);
        }
        return {
          key: String(index + 1),
          productSubType: (src.productSubType || "new") as "new" | "restock",
          productId: src.productId || "",
          productName: src.productName || "",
          sku: src.sku || "",
          quantity: String(Math.max(1, src.quantity || 1)),
        };
      });

      setLines(nextLines);
      if (initialIntent.expiryDate) setExpiryDate(initialIntent.expiryDate);
      if (initialIntent.retailIdentifier) setRetailIdentifier(initialIntent.retailIdentifier);
      if (initialIntent.trackingNumber) setTrackingNumber(initialIntent.trackingNumber);
      if (initialIntent.carrier) setCarrier(initialIntent.carrier);
      if (initialIntent.remarks) setRemarks(initialIntent.remarks);

      if (unresolved.length) {
        setError(
          `Couldn't auto-match: ${unresolved.join(", ")}. Pick products from the dropdown — qty is already filled.`
        );
      }

      setHintApplied(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [hintApplied, initialIntent, inventoryLoading, items]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    try {
      if (lines.length === 0) {
        throw new Error("Add at least one product line.");
      }
      const prepared = lines.map((line, index) => {
        const qty = Math.floor(Number(line.quantity));
        const selected = items.find((item) => item.id === line.productId);
        if (!Number.isFinite(qty) || qty <= 0) {
          throw new Error(`Quantity must be greater than 0 on line ${index + 1}.`);
        }
        if (line.productSubType === "restock" && !line.productId) {
          throw new Error(`Select a product to restock on line ${index + 1}.`);
        }
        const productName =
          line.productSubType === "restock"
            ? selected?.productName || line.productName.trim()
            : line.productName.trim();
        if (!productName) {
          throw new Error(`Product name is required on line ${index + 1}.`);
        }
        return {
          productSubType: line.productSubType,
          productName,
          quantity: qty,
          ...(line.productSubType === "restock" ? { productId: line.productId } : {}),
          ...(line.sku.trim() ? { sku: line.sku.trim() } : {}),
        };
      });

      const fields: Record<string, unknown> = {
        lines: prepared,
        // Mirror first line for older single-product paths.
        productSubType: prepared[0].productSubType,
        productName: prepared[0].productName,
        quantity: prepared[0].quantity,
      };
      if (prepared[0].productId) fields.productId = prepared[0].productId;
      if (prepared[0].sku) fields.sku = prepared[0].sku;
      if (expiryDate.trim()) fields.expiryDate = expiryDate.trim();
      if (retailIdentifier.trim()) fields.retailIdentifier = retailIdentifier.trim();
      if (trackingNumber.trim()) fields.trackingNumber = trackingNumber.trim();
      if (carrier.trim()) fields.carrier = carrier.trim();
      if (remarks.trim()) fields.remarks = remarks.trim();
      if (unitLengthIn) fields.unitLengthIn = Number(unitLengthIn);
      if (unitWidthIn) fields.unitWidthIn = Number(unitWidthIn);
      if (unitHeightIn) fields.unitHeightIn = Number(unitHeightIn);
      if (unitWeightLb) fields.unitWeightLb = Number(unitWeightLb);

      setSubmitting(true);
      await onSubmit(fields);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not prepare inbound.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="rounded-2xl border border-violet-200 bg-white p-3 shadow-sm dark:border-violet-900 dark:bg-slate-900"
    >
      <div className="mb-2">
        <p className="text-sm font-semibold text-slate-900 dark:text-slate-50">
          {initialIntent ? "Lexi inbound assistant" : "Create inbound"}
        </p>
        <p className="text-[11px] text-slate-500">
          {initialIntent
            ? "I filled what you already said — add/fix lines if needed, then Review & Confirm. Each line becomes its own pending inbound."
            : "Add one or more products — each line becomes its own pending inbound. Then Confirm."}
        </p>
      </div>

      <div className="space-y-2.5">
        {lines.map((line, index) => (
          <div
            key={line.key}
            className="space-y-2 rounded-xl border border-violet-100 bg-violet-50/40 p-2.5 dark:border-violet-900/60 dark:bg-violet-950/20"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-violet-800 dark:text-violet-200">
                Product line {index + 1}
              </p>
              {lines.length > 1 ? (
                <button
                  type="button"
                  className="text-[11px] text-red-600 hover:underline disabled:opacity-50"
                  disabled={disabled || submitting}
                  onClick={() => setLines((prev) => prev.filter((row) => row.key !== line.key))}
                >
                  Remove
                </button>
              ) : null}
            </div>

            <Field label="Type" required>
              <select
                className={selectClassName()}
                value={line.productSubType}
                disabled={disabled || submitting}
                onChange={(e) =>
                  updateLine(line.key, {
                    productSubType: e.target.value as "new" | "restock",
                    productId: "",
                  })
                }
              >
                <option value="new">New product</option>
                <option value="restock">Restock existing</option>
              </select>
            </Field>

            {line.productSubType === "restock" ? (
              <Field label="Product" required>
                <select
                  className={selectClassName()}
                  value={line.productId}
                  disabled={disabled || submitting || inventoryLoading}
                  onChange={(e) => {
                    const selected = items.find((item) => item.id === e.target.value);
                    updateLine(line.key, {
                      productId: e.target.value,
                      productName: selected?.productName || "",
                      sku: selected?.sku || line.sku,
                    });
                  }}
                >
                  <option value="">
                    {inventoryLoading ? "Loading inventory…" : "Select product…"}
                  </option>
                  {items.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.productName}
                      {item.sku ? ` · ${item.sku}` : ""} · qty {item.quantity}
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <Field label="Product name" required>
                <Input
                  value={line.productName}
                  disabled={disabled || submitting}
                  onChange={(e) => updateLine(line.key, { productName: e.target.value })}
                  placeholder="Product name"
                  className="h-9 rounded-lg text-[13px]"
                />
              </Field>
            )}

            <div className="grid grid-cols-2 gap-2">
              <Field label="Quantity" required>
                <Input
                  type="number"
                  min={1}
                  value={line.quantity}
                  disabled={disabled || submitting}
                  onChange={(e) => updateLine(line.key, { quantity: e.target.value })}
                  className="h-9 rounded-lg text-[13px]"
                />
              </Field>
              <Field label="SKU">
                <Input
                  value={line.sku}
                  disabled={disabled || submitting}
                  onChange={(e) => updateLine(line.key, { sku: e.target.value })}
                  placeholder="Optional"
                  className="h-9 rounded-lg text-[13px]"
                />
              </Field>
            </div>
          </div>
        ))}

        <button
          type="button"
          className="inline-flex items-center gap-1 text-[12px] font-medium text-violet-700 hover:underline disabled:opacity-50 dark:text-violet-300"
          disabled={disabled || submitting}
          onClick={() =>
            setLines((prev) => [
              ...prev,
              {
                key: newInboundLineKey(),
                productSubType: "new",
                productId: "",
                productName: "",
                sku: "",
                quantity: "1",
              },
            ])
          }
        >
          <Plus className="h-3.5 w-3.5" />
          Add another product
        </button>

        <div className="grid grid-cols-2 gap-2">
          <Field label="Expiry date">
            <Input
              type="date"
              value={expiryDate}
              disabled={disabled || submitting}
              onChange={(e) => setExpiryDate(e.target.value)}
              className="h-9 rounded-lg text-[13px]"
            />
          </Field>
          <Field label="Retail ID (UPC/FNSKU)">
            <Input
              value={retailIdentifier}
              disabled={disabled || submitting}
              onChange={(e) => setRetailIdentifier(e.target.value)}
              placeholder="Optional"
              className="h-9 rounded-lg text-[13px]"
            />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <Field label="Tracking #">
            <Input
              value={trackingNumber}
              disabled={disabled || submitting}
              onChange={(e) => setTrackingNumber(e.target.value)}
              placeholder="Optional"
              className="h-9 rounded-lg text-[13px]"
            />
          </Field>
          <Field label="Carrier">
            <select
              className={selectClassName()}
              value={carrier}
              disabled={disabled || submitting}
              onChange={(e) => setCarrier(e.target.value)}
            >
              <option value="">Optional</option>
              <option value="ups">UPS</option>
              <option value="fedex">FedEx</option>
              <option value="usps">USPS</option>
              <option value="dhl">DHL</option>
              <option value="other">Other</option>
            </select>
          </Field>
        </div>

        <div>
          <p className="mb-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
            Unit size / weight (optional)
          </p>
          <div className="grid grid-cols-4 gap-1.5">
            <Input
              type="number"
              min={0}
              step="0.01"
              value={unitLengthIn}
              disabled={disabled || submitting}
              onChange={(e) => setUnitLengthIn(e.target.value)}
              placeholder="L in"
              className="h-9 rounded-lg px-2 text-[12px]"
            />
            <Input
              type="number"
              min={0}
              step="0.01"
              value={unitWidthIn}
              disabled={disabled || submitting}
              onChange={(e) => setUnitWidthIn(e.target.value)}
              placeholder="W in"
              className="h-9 rounded-lg px-2 text-[12px]"
            />
            <Input
              type="number"
              min={0}
              step="0.01"
              value={unitHeightIn}
              disabled={disabled || submitting}
              onChange={(e) => setUnitHeightIn(e.target.value)}
              placeholder="H in"
              className="h-9 rounded-lg px-2 text-[12px]"
            />
            <Input
              type="number"
              min={0}
              step="0.01"
              value={unitWeightLb}
              disabled={disabled || submitting}
              onChange={(e) => setUnitWeightLb(e.target.value)}
              placeholder="lb"
              className="h-9 rounded-lg px-2 text-[12px]"
            />
          </div>
        </div>

        <Field label="Remarks">
          <Textarea
            value={remarks}
            disabled={disabled || submitting}
            onChange={(e) => setRemarks(e.target.value)}
            rows={2}
            placeholder="Optional notes"
            className="min-h-[56px] resize-none rounded-lg text-[13px]"
          />
        </Field>
      </div>

      {error ? <p className="mt-2 text-[12px] text-red-600">{error}</p> : null}

      <div className="mt-3 flex gap-2">
        <Button
          type="submit"
          size="sm"
          className="bg-violet-600 hover:bg-violet-700"
          disabled={disabled || submitting}
        >
          {submitting ? (
            <>
              <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
              Preparing…
            </>
          ) : (
            "Review & Confirm"
          )}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={submitting} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function todayYmd(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function LexiOutboundCreateForm({
  userId,
  disabled,
  onCancel,
  onSubmit,
}: {
  userId: string;
  disabled?: boolean;
  onCancel: () => void;
  onSubmit: (fields: Record<string, unknown>) => Promise<void>;
}) {
  const { items, loading: inventoryLoading } = useClientInventory(userId);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shipmentKind, setShipmentKind] = useState<"product" | "forwarding">("product");
  const [service, setService] = useState("FBA/WFS/TFS");
  const [shipmentPreference, setShipmentPreference] = useState<"box" | "pallet">("box");
  const [productType, setProductType] = useState<"Standard" | "Custom">("Standard");
  const [customDimensions, setCustomDimensions] = useState("");
  const [shippingDate, setShippingDate] = useState(todayYmd());
  const [shipTo, setShipTo] = useState("");
  const [remarks, setRemarks] = useState("");
  const [productQuery, setProductQuery] = useState("");
  const [bubbleWrap, setBubbleWrap] = useState(false);
  const [bubbleWrapFeet, setBubbleWrapFeet] = useState("1");
  const [stickerRemoval, setStickerRemoval] = useState(false);
  const [stickerRemovalItems, setStickerRemovalItems] = useState("1");
  const [warningLabelsOn, setWarningLabelsOn] = useState(false);
  const [warningLabels, setWarningLabels] = useState("1");
  const [lines, setLines] = useState<OutboundLineDraft[]>([
    { key: "1", productId: "", productName: "", sku: "", quantity: "1", packOf: "1" },
  ]);

  const sellableItems = useMemo(
    () => items.filter((item) => item.quantity > 0),
    [items]
  );

  const filteredItems = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    if (!q) return sellableItems;
    return sellableItems.filter(
      (item) =>
        item.productName.toLowerCase().includes(q) || item.sku.toLowerCase().includes(q)
    );
  }, [productQuery, sellableItems]);

  const updateLine = (key: string, patch: Partial<OutboundLineDraft>) => {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  const handleProductPick = (key: string, productId: string) => {
    const product = items.find((item) => item.id === productId);
    updateLine(key, {
      productId,
      productName: product?.productName || "",
      sku: product?.sku || "",
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (shipmentKind === "forwarding") {
      setError(
        "Box / pallet forwarding needs Outbound Shipment in PrepCorex (labels & forwarding flow). Lexi creates product outbounds here."
      );
      return;
    }

    const prepared = lines
      .map((line) => ({
        productId: line.productId,
        productName: line.productName,
        sku: line.sku || undefined,
        quantity: Math.floor(Number(line.quantity)),
        packOf: Math.max(1, Math.floor(Number(line.packOf) || 1)),
      }))
      .filter((line) => line.productId && line.quantity > 0);

    if (prepared.length === 0) {
      setError("Add at least one product line with quantity.");
      return;
    }
    if (!service) {
      setError("Select a service.");
      return;
    }
    if (!productType) {
      setError("Select product type / dimension.");
      return;
    }
    if (productType === "Custom" && !customDimensions.trim()) {
      setError("Enter custom dimensions (L × W × H / weight).");
      return;
    }
    if (!shippingDate) {
      setError("Shipping date is required.");
      return;
    }

    setSubmitting(true);
    try {
      await onSubmit({
        service,
        shipmentPreference,
        productType,
        shippingDate,
        customDimensions: productType === "Custom" ? customDimensions.trim() : undefined,
        shipTo: shipTo.trim() || undefined,
        remarks: remarks.trim() || undefined,
        bubbleWrapFeet: bubbleWrap ? Math.max(1, Math.floor(Number(bubbleWrapFeet) || 1)) : undefined,
        stickerRemovalItems: stickerRemoval
          ? Math.max(1, Math.floor(Number(stickerRemovalItems) || 1))
          : undefined,
        warningLabels: warningLabelsOn
          ? Math.max(1, Math.floor(Number(warningLabels) || 1))
          : undefined,
        lines: prepared,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not prepare outbound.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="rounded-2xl border border-violet-200 bg-white p-3 shadow-sm dark:border-violet-900 dark:bg-slate-900"
    >
      <div className="mb-2">
        <p className="text-sm font-semibold text-slate-900 dark:text-slate-50">Create outbound</p>
        <p className="text-[11px] text-slate-500">
          Same core fields as Outbound Shipment — then Review & Confirm.
        </p>
      </div>

      <div className="space-y-2.5">
        <Field label="Shipment type" required>
          <select
            className={selectClassName()}
            value={shipmentKind}
            disabled={disabled || submitting}
            onChange={(e) => setShipmentKind(e.target.value as "product" | "forwarding")}
          >
            <option value="product">Product (prep / ship stock)</option>
            <option value="forwarding">Box / pallet forwarding</option>
          </select>
        </Field>

        {shipmentKind === "forwarding" ? (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-950 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-50">
            Box and pallet forwarding (labels, carton/pallet workflows) use{" "}
            <span className="font-medium">Outbound Shipment</span> in PrepCorex. Switch to{" "}
            <span className="font-medium">Product</span> here for a normal stock outbound.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Service" required>
                <select
                  className={selectClassName()}
                  value={service}
                  disabled={disabled || submitting}
                  onChange={(e) => setService(e.target.value)}
                >
                  <option value="FBA/WFS/TFS">FBA / WFS / TFS</option>
                  <option value="DTC/FBM">DTC / FBM</option>
                </select>
              </Field>
              <Field label="SPD / LTL" required>
                <select
                  className={selectClassName()}
                  value={shipmentPreference}
                  disabled={disabled || submitting}
                  onChange={(e) => setShipmentPreference(e.target.value as "box" | "pallet")}
                >
                  <option value="box">Box (SPD)</option>
                  <option value="pallet">Pallet (LTL)</option>
                </select>
              </Field>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <Field label="Product type / dimension" required>
                <select
                  className={selectClassName()}
                  value={productType}
                  disabled={disabled || submitting}
                  onChange={(e) => setProductType(e.target.value as "Standard" | "Custom")}
                >
                  <option value="Standard">Standard</option>
                  <option value="Custom">Custom</option>
                </select>
              </Field>
              <Field label="Shipping date" required>
                <Input
                  type="date"
                  value={shippingDate}
                  disabled={disabled || submitting}
                  onChange={(e) => setShippingDate(e.target.value)}
                  className="h-9 rounded-lg text-[13px]"
                />
              </Field>
            </div>

            {productType === "Custom" ? (
              <Field label="Custom dimensions" required>
                <Textarea
                  value={customDimensions}
                  disabled={disabled || submitting}
                  onChange={(e) => setCustomDimensions(e.target.value)}
                  rows={2}
                  placeholder="L × W × H (inches), weight (lb)"
                  className="min-h-[56px] resize-none rounded-lg text-[13px]"
                />
              </Field>
            ) : null}

            {service === "FBA/WFS/TFS" ? (
              <p className="rounded-lg bg-violet-50 px-2.5 py-1.5 text-[11px] text-violet-900 dark:bg-violet-950/40 dark:text-violet-100">
                FBA/WFS/TFS: after Confirm, upload labels in Outbound Shipment if needed.
              </p>
            ) : null}

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-[11px] font-medium text-slate-600">Product lines *</Label>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-[11px] text-violet-700"
                  disabled={disabled || submitting}
                  onClick={() =>
                    setLines((prev) => [
                      ...prev,
                      {
                        key: `${Date.now()}`,
                        productId: "",
                        productName: "",
                        sku: "",
                        quantity: "1",
                        packOf: "1",
                      },
                    ])
                  }
                >
                  <Plus className="mr-1 h-3 w-3" />
                  Add line
                </Button>
              </div>

              <Input
                value={productQuery}
                disabled={disabled || submitting || inventoryLoading}
                onChange={(e) => setProductQuery(e.target.value)}
                placeholder="Search products by name or SKU…"
                className="h-9 rounded-lg text-[13px]"
              />

              {lines.map((line, index) => (
                <div
                  key={line.key}
                  className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/80 p-2 dark:border-slate-700 dark:bg-slate-950/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] font-medium text-slate-500">Line {index + 1}</p>
                    {lines.length > 1 ? (
                      <button
                        type="button"
                        className="text-slate-400 hover:text-red-600"
                        disabled={disabled || submitting}
                        onClick={() => setLines((prev) => prev.filter((row) => row.key !== line.key))}
                        aria-label="Remove line"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                  <select
                    className={selectClassName("bg-white")}
                    value={line.productId}
                    disabled={disabled || submitting || inventoryLoading}
                    onChange={(e) => handleProductPick(line.key, e.target.value)}
                  >
                    <option value="">
                      {inventoryLoading
                        ? "Loading inventory…"
                        : sellableItems.length === 0
                          ? "No in-stock warehouse products"
                          : "Select product…"}
                    </option>
                    {line.productId &&
                    !filteredItems.some((item) => item.id === line.productId) ? (
                      <option value={line.productId}>
                        {line.productName}
                        {line.sku ? ` · ${line.sku}` : ""}
                      </option>
                    ) : null}
                    {filteredItems.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.productName}
                        {item.sku ? ` · ${item.sku}` : ""} · qty {item.quantity}
                      </option>
                    ))}
                  </select>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Field label="Boxes / qty" required>
                      <Input
                        type="number"
                        min={1}
                        value={line.quantity}
                        disabled={disabled || submitting}
                        onChange={(e) => updateLine(line.key, { quantity: e.target.value })}
                        placeholder="1"
                        className="h-9 rounded-lg text-[13px]"
                      />
                    </Field>
                    <Field label="Pack of" required>
                      <Input
                        type="number"
                        min={1}
                        value={line.packOf}
                        disabled={disabled || submitting}
                        onChange={(e) => updateLine(line.key, { packOf: e.target.value })}
                        placeholder="1"
                        className="h-9 rounded-lg text-[13px]"
                      />
                    </Field>
                  </div>
                </div>
              ))}
            </div>

            <Field label="Ship-to / destination">
              <Input
                value={shipTo}
                disabled={disabled || submitting}
                onChange={(e) => setShipTo(e.target.value)}
                placeholder="Warehouse, FC, address notes…"
                className="h-9 rounded-lg text-[13px]"
              />
            </Field>

            <div className="space-y-1.5 rounded-xl border border-slate-200 p-2 dark:border-slate-700">
              <p className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                Additional services (optional)
              </p>
              <label className="flex items-center gap-2 text-[12px] text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={bubbleWrap}
                  disabled={disabled || submitting}
                  onChange={(e) => setBubbleWrap(e.target.checked)}
                />
                Bubble wrap
                {bubbleWrap ? (
                  <Input
                    type="number"
                    min={1}
                    value={bubbleWrapFeet}
                    disabled={disabled || submitting}
                    onChange={(e) => setBubbleWrapFeet(e.target.value)}
                    className="ml-auto h-8 w-20 rounded-lg text-[12px]"
                    placeholder="ft"
                  />
                ) : null}
              </label>
              <label className="flex items-center gap-2 text-[12px] text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={stickerRemoval}
                  disabled={disabled || submitting}
                  onChange={(e) => setStickerRemoval(e.target.checked)}
                />
                Sticker removal
                {stickerRemoval ? (
                  <Input
                    type="number"
                    min={1}
                    value={stickerRemovalItems}
                    disabled={disabled || submitting}
                    onChange={(e) => setStickerRemovalItems(e.target.value)}
                    className="ml-auto h-8 w-20 rounded-lg text-[12px]"
                    placeholder="qty"
                  />
                ) : null}
              </label>
              <label className="flex items-center gap-2 text-[12px] text-slate-700 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={warningLabelsOn}
                  disabled={disabled || submitting}
                  onChange={(e) => setWarningLabelsOn(e.target.checked)}
                />
                Warning labels
                {warningLabelsOn ? (
                  <Input
                    type="number"
                    min={1}
                    value={warningLabels}
                    disabled={disabled || submitting}
                    onChange={(e) => setWarningLabels(e.target.value)}
                    className="ml-auto h-8 w-20 rounded-lg text-[12px]"
                    placeholder="qty"
                  />
                ) : null}
              </label>
            </div>

            <Field label="Remarks">
              <Textarea
                value={remarks}
                disabled={disabled || submitting}
                onChange={(e) => setRemarks(e.target.value)}
                rows={2}
                placeholder="Notes for warehouse / admin"
                className="min-h-[56px] resize-none rounded-lg text-[13px]"
              />
            </Field>
          </>
        )}
      </div>

      {error ? <p className="mt-2 text-[12px] leading-snug text-red-600">{error}</p> : null}

      <div className="mt-3 flex gap-2">
        <Button
          type="submit"
          size="sm"
          className="bg-violet-600 hover:bg-violet-700"
          disabled={disabled || submitting || shipmentKind === "forwarding"}
        >
          {submitting ? (
            <>
              <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
              Preparing…
            </>
          ) : (
            "Review & Confirm"
          )}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={submitting} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function LexiReportGenerateForm({
  disabled,
  onCancel,
  onSubmit,
}: {
  disabled?: boolean;
  onCancel: () => void;
  onSubmit: (fields: {
    reportType: string;
    period?: string;
    from?: string;
    to?: string;
  }) => Promise<void>;
}) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reportType, setReportType] = useState("inventory");
  const [periodMode, setPeriodMode] = useState<"preset" | "custom">("preset");
  const [period, setPeriod] = useState("sep and october");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (periodMode === "custom" && (!from || !to)) {
      setError("Choose From and To dates.");
      return;
    }
    setSubmitting(true);
    try {
      await onSubmit(
        periodMode === "custom" ? { reportType, from, to } : { reportType, period }
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate report.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="rounded-2xl border border-violet-200 bg-white p-3 shadow-sm dark:border-violet-900 dark:bg-slate-900"
    >
      <div className="mb-2">
        <p className="text-sm font-semibold text-slate-900 dark:text-slate-50">Generate report CSV</p>
        <p className="text-[11px] text-slate-500">
          Pick exactly what you want — Inventory products and Inbound requests are separate.
        </p>
      </div>

      <div className="space-y-2.5">
        <Field label="Report type" required>
          <select
            className={selectClassName()}
            value={reportType}
            disabled={disabled || submitting}
            onChange={(e) => setReportType(e.target.value)}
          >
            <option value="invoices">Monthly invoices</option>
            <option value="inbound">Inbound requests</option>
            <option value="outbound">Outbound / shipped</option>
            <option value="buy_labels">Buy Labels</option>
            <option value="returns">Product returns</option>
            <option value="dispose">Dispose</option>
            <option value="restock">Restock history</option>
            <option value="affiliate">Affiliate / commission</option>
            <option value="inventory">Inventory products</option>
          </select>
        </Field>

        <Field label="Period mode" required>
          <select
            className={selectClassName()}
            value={periodMode}
            disabled={disabled || submitting}
            onChange={(e) => setPeriodMode(e.target.value as "preset" | "custom")}
          >
            <option value="preset">Preset / month name</option>
            <option value="custom">Custom from–to dates</option>
          </select>
        </Field>

        {periodMode === "preset" ? (
          <Field label="Period" required>
            <select
              className={selectClassName()}
              value={period}
              disabled={disabled || submitting}
              onChange={(e) => setPeriod(e.target.value)}
            >
              <option value="this_month">This month</option>
              <option value="last_month">Last month</option>
              <option value="sep and october">September and October</option>
              <option value="september">September</option>
              <option value="october">October</option>
              <option value="last_30_days">Last 30 days</option>
              <option value="this_year">This year</option>
              <option value="all_time">All time</option>
            </select>
          </Field>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <Field label="From" required>
              <Input
                type="date"
                value={from}
                disabled={disabled || submitting}
                onChange={(e) => setFrom(e.target.value)}
                className="h-9 rounded-lg text-[13px]"
              />
            </Field>
            <Field label="To" required>
              <Input
                type="date"
                value={to}
                disabled={disabled || submitting}
                onChange={(e) => setTo(e.target.value)}
                className="h-9 rounded-lg text-[13px]"
              />
            </Field>
          </div>
        )}
      </div>

      {error ? <p className="mt-2 text-[12px] text-red-600">{error}</p> : null}

      <div className="mt-3 flex gap-2">
        <Button
          type="submit"
          size="sm"
          className="bg-violet-600 hover:bg-violet-700"
          disabled={disabled || submitting}
        >
          {submitting ? (
            <>
              <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
              Generating…
            </>
          ) : (
            "Generate CSV"
          )}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={submitting} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
