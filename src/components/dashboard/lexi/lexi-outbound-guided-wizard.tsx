"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { collection, getDocs } from "firebase/firestore";
import { ChevronLeft, ChevronRight, Loader2, Plus, Trash2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/hooks/use-auth";
import { db } from "@/lib/firebase";
import { isIntegrationInventorySource } from "@/lib/integration-inventory-sources";
import type { ParsedOutboundIntent } from "@/lib/lexi/parse-outbound-intent";
import { cn } from "@/lib/utils";

type InventoryOption = {
  id: string;
  productName: string;
  sku: string;
  quantity: number;
};

type LineDraft = {
  key: string;
  productId: string;
  productName: string;
  sku: string;
  quantity: string;
  packOf: string;
};

type StepId = "products" | "service" | "preference" | "productType" | "date" | "extras" | "review";

const STEPS: Array<{ id: StepId; title: string; hint: string }> = [
  {
    id: "products",
    title: "Which products?",
    hint: "Add one or more SKUs for this shipment — same as multi-line outbound.",
  },
  {
    id: "service",
    title: "Which service?",
    hint: "FBA / WFS / TFS for marketplace prep, or DTC / FBM for merchant fulfilled.",
  },
  {
    id: "preference",
    title: "Box or pallet?",
    hint: "SPD (box) or LTL (pallet) — same shipment preference as your outbound form.",
  },
  {
    id: "productType",
    title: "Product type / dimension?",
    hint: "Standard or Custom. Custom needs dimensions (admin finalizes pricing).",
  },
  {
    id: "date",
    title: "Shipping date?",
    hint: "Requested ship date for this outbound.",
  },
  {
    id: "extras",
    title: "Anything else?",
    hint: "Optional ship-to, remarks, shipping labels, and additional services. Skip if none.",
  },
  {
    id: "review",
    title: "Review & create",
    hint: "Confirm the summary. Nothing is created until you Confirm in Lexi.",
  },
];

function todayYmd(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function selectClassName(extra?: string) {
  return cn(
    "flex h-9 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-[13px] text-slate-900 shadow-sm outline-none focus:border-violet-400 focus:ring-2 focus:ring-violet-200 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100",
    extra
  );
}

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

function useWarehouseInventory(userId: string | undefined) {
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
          .filter((item) => !isIntegrationInventorySource(item.source) && item.quantity > 0)
          .sort((a, b) => a.productName.localeCompare(b.productName, undefined, { sensitivity: "base" }))
          .slice(0, 500);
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

function matchInventoryHint(items: InventoryOption[], hint: string): InventoryOption | null {
  const q = hint.trim().toLowerCase();
  if (!q) return null;
  const exactSku = items.find((item) => item.sku.toLowerCase() === q);
  if (exactSku) return exactSku;
  const skuContains = items.find((item) => item.sku.toLowerCase().includes(q));
  if (skuContains) return skuContains;
  const nameContains = items.find((item) => item.productName.toLowerCase().includes(q));
  return nameContains || null;
}

export function LexiOutboundGuidedWizard({
  userId,
  disabled,
  initialProductHint,
  initialIntent,
  onCancel,
  onSubmit,
}: {
  userId: string;
  disabled?: boolean;
  /** SKU or product name from chat, e.g. "create outbound for san234". */
  initialProductHint?: string;
  /** Parsed chat intent: multi-SKU lines + any options already stated. */
  initialIntent?: ParsedOutboundIntent | null;
  onCancel: () => void;
  onSubmit: (fields: Record<string, unknown>) => Promise<void>;
}) {
  const { userProfile } = useAuth();
  const { items, loading: inventoryLoading } = useWarehouseInventory(userId);
  const labelInputRef = useRef<HTMLInputElement>(null);
  const [stepIndex, setStepIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [productQuery, setProductQuery] = useState(
    String(initialIntent?.lines?.[0]?.hint || initialProductHint || "").trim()
  );
  const [hintApplied, setHintApplied] = useState(false);
  const serviceKnown = Boolean(initialIntent?.service);
  const preferenceKnown = Boolean(initialIntent?.shipmentPreference);
  const productTypeKnown = Boolean(initialIntent?.productType);
  const dateKnown = Boolean(initialIntent?.shippingDate);
  const [service, setService] = useState(initialIntent?.service || "FBA/WFS/TFS");
  const [shipmentPreference, setShipmentPreference] = useState<"box" | "pallet">(
    initialIntent?.shipmentPreference || "box"
  );
  const [productType, setProductType] = useState<"Standard" | "Custom">(
    initialIntent?.productType || "Standard"
  );
  const [customDimensions, setCustomDimensions] = useState("");
  const [shippingDate, setShippingDate] = useState(initialIntent?.shippingDate || todayYmd());
  const [shipTo, setShipTo] = useState(initialIntent?.shipTo || "");
  const [remarks, setRemarks] = useState(initialIntent?.remarks || "");
  const [bubbleWrap, setBubbleWrap] = useState(false);
  const [bubbleWrapFeet, setBubbleWrapFeet] = useState("1");
  const [stickerRemoval, setStickerRemoval] = useState(false);
  const [stickerRemovalItems, setStickerRemovalItems] = useState("1");
  const [warningLabelsOn, setWarningLabelsOn] = useState(false);
  const [warningLabels, setWarningLabels] = useState("1");
  const [labelFiles, setLabelFiles] = useState<File[]>([]);
  const [uploadingLabels, setUploadingLabels] = useState(false);
  const [lines, setLines] = useState<LineDraft[]>([
    { key: "1", productId: "", productName: "", sku: "", quantity: "1", packOf: "1" },
  ]);

  const step = STEPS[stepIndex] || STEPS[0];

  const filteredItems = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.productName.toLowerCase().includes(q) || item.sku.toLowerCase().includes(q)
    );
  }, [items, productQuery]);

  useEffect(() => {
    if (hintApplied || inventoryLoading || !items.length) return;

    const intentLines =
      initialIntent?.lines?.length
        ? initialIntent.lines
        : String(initialProductHint || "").trim()
          ? [{ hint: String(initialProductHint).trim(), quantity: 1, packOf: 1 }]
          : [];

    if (intentLines.length === 0) {
      setHintApplied(true);
      return;
    }

    const resolved: LineDraft[] = [];
    const unresolved: string[] = [];
    intentLines.forEach((line, index) => {
      const match = matchInventoryHint(items, line.hint);
      if (match) {
        resolved.push({
          key: `${index + 1}`,
          productId: match.id,
          productName: match.productName,
          sku: match.sku,
          quantity: String(Math.max(1, line.quantity || 1)),
          packOf: String(Math.max(1, line.packOf || 1)),
        });
      } else {
        unresolved.push(line.hint);
        resolved.push({
          key: `${index + 1}`,
          productId: "",
          productName: "",
          sku: "",
          quantity: String(Math.max(1, line.quantity || 1)),
          packOf: String(Math.max(1, line.packOf || 1)),
        });
      }
    });

    if (resolved.length) setLines(resolved);
    setProductQuery(resolved[0]?.sku || resolved[0]?.productName || intentLines[0]?.hint || "");

    const productsReady = resolved.every((line) => Boolean(line.productId));
    // Jump to first missing required step (products → service → preference → type → date → extras).
    let nextStep = 0;
    if (productsReady) nextStep = 1;
    if (productsReady && serviceKnown) nextStep = 2;
    if (productsReady && serviceKnown && preferenceKnown) nextStep = 3;
    if (productsReady && serviceKnown && preferenceKnown && productTypeKnown) nextStep = 4;
    if (productsReady && serviceKnown && preferenceKnown && productTypeKnown && dateKnown) {
      nextStep = 5; // extras (optional)
    }
    setStepIndex(nextStep);

    if (unresolved.length) {
      setError(
        `I couldn't auto-match: ${unresolved.join(", ")}. Please select the correct product(s) from the dropdown.`
      );
    }

    setHintApplied(true);
  }, [
    dateKnown,
    hintApplied,
    initialIntent,
    initialProductHint,
    inventoryLoading,
    items,
    preferenceKnown,
    productTypeKnown,
    serviceKnown,
  ]);

  const preparedLines = useMemo(
    () =>
      lines
        .map((line) => ({
          productId: line.productId,
          productName: line.productName,
          sku: line.sku || undefined,
          quantity: Math.floor(Number(line.quantity)),
          packOf: Math.max(1, Math.floor(Number(line.packOf) || 1)),
        }))
        .filter((line) => line.productId && line.quantity > 0),
    [lines]
  );

  const updateLine = (key: string, patch: Partial<LineDraft>) => {
    setLines((prev) => prev.map((line) => (line.key === key ? { ...line, ...patch } : line)));
  };

  const pickProduct = (key: string, productId: string) => {
    const product = items.find((item) => item.id === productId);
    updateLine(key, {
      productId,
      productName: product?.productName || "",
      sku: product?.sku || "",
    });
  };

  const validateStep = (): string | null => {
    if (step.id === "products") {
      if (preparedLines.length === 0) return "Select at least one product with quantity.";
      for (const line of preparedLines) {
        const stock = items.find((item) => item.id === line.productId);
        const need = line.quantity * line.packOf;
        if (stock && need > stock.quantity) {
          return `Not enough stock for ${line.productName}. Available ${stock.quantity}, need ${need}.`;
        }
      }
    }
    if (step.id === "service" && !service) return "Select a service.";
    if (step.id === "preference" && !shipmentPreference) return "Select box (SPD) or pallet (LTL).";
    if (step.id === "productType") {
      if (!productType) return "Select product type.";
      if (productType === "Custom" && !customDimensions.trim()) {
        return "Enter custom dimensions.";
      }
    }
    if (step.id === "date" && !shippingDate) return "Shipping date is required.";
    return null;
  };

  const goNext = () => {
    setError(null);
    const problem = validateStep();
    if (problem) {
      setError(problem);
      return;
    }
    setStepIndex((i) => Math.min(i + 1, STEPS.length - 1));
  };

  const goBack = () => {
    setError(null);
    setStepIndex((i) => Math.max(i - 1, 0));
  };

  const uploadLabelFiles = async (): Promise<string | undefined> => {
    if (labelFiles.length === 0) return undefined;
    const clientName =
      String(userProfile?.companyName || userProfile?.name || "Client").trim() || "Client";
    const currentDate = new Date();
    const year = currentDate.getFullYear().toString();
    const month = currentDate.toLocaleString("en-US", { month: "long" });
    const dateStr = currentDate.toISOString().split("T")[0];
    const folderPath = `${year}/${month}/${clientName}/${dateStr}`;
    const urls: string[] = [];

    setUploadingLabels(true);
    try {
      for (const file of labelFiles) {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("clientName", clientName);
        if (file.name) formData.append("fileName", file.name);
        formData.append("folderPath", folderPath);
        const response = await fetch("/api/onedrive/upload", { method: "POST", body: formData });
        if (!response.ok) {
          const errorData = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(errorData.error || `Label upload failed for ${file.name}.`);
        }
        const result = (await response.json()) as { webUrl?: string; downloadURL?: string };
        const url = result.webUrl || result.downloadURL;
        if (!url) throw new Error(`Label upload failed for ${file.name}.`);
        urls.push(url);
      }
    } finally {
      setUploadingLabels(false);
    }

    return urls.length ? urls.join(",") : undefined;
  };

  const handleCreate = async () => {
    setError(null);
    const problem = validateStep();
    if (problem) {
      setError(problem);
      return;
    }
    if (preparedLines.length === 0) {
      setError("Select at least one product.");
      return;
    }
    setSubmitting(true);
    try {
      const labelUrl = await uploadLabelFiles();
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
        labelUrl,
        lines: preparedLines,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not prepare outbound.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="rounded-2xl border border-violet-200 bg-white p-3 shadow-sm dark:border-violet-900 dark:bg-slate-900">
      <div className="mb-3">
        <p className="text-sm font-semibold text-slate-900 dark:text-slate-50">
          Lexi outbound assistant
        </p>
        <p className="text-[11px] text-slate-500">
          Step {stepIndex + 1} of {STEPS.length} — I&apos;ll ask only what&apos;s needed, with the same
          options as your outbound form.
        </p>
        <div className="mt-2 flex gap-1">
          {STEPS.map((s, i) => (
            <span
              key={s.id}
              className={cn(
                "h-1.5 flex-1 rounded-full",
                i <= stepIndex ? "bg-violet-600" : "bg-slate-200 dark:bg-slate-700"
              )}
            />
          ))}
        </div>
      </div>

      <div className="mb-3 rounded-xl bg-violet-50 px-3 py-2 dark:bg-violet-950/40">
        <p className="text-[13px] font-medium text-violet-950 dark:text-violet-50">{step.title}</p>
        <p className="mt-0.5 text-[11px] text-violet-800/80 dark:text-violet-200/80">{step.hint}</p>
      </div>

      <div className="space-y-2.5">
        {step.id === "products" ? (
          <>
            <Input
              value={productQuery}
              disabled={disabled || submitting || inventoryLoading}
              onChange={(e) => setProductQuery(e.target.value)}
              placeholder="Search by name or SKU…"
              className="h-9 rounded-lg text-[13px]"
            />
            {lines.map((line, index) => (
              <div
                key={line.key}
                className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50/80 p-2 dark:border-slate-700 dark:bg-slate-950/40"
              >
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-medium text-slate-500">SKU line {index + 1}</p>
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
                  onChange={(e) => pickProduct(line.key, e.target.value)}
                >
                  <option value="">
                    {inventoryLoading ? "Loading…" : "Select product…"}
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
                      className="h-9 rounded-lg text-[13px]"
                    />
                  </Field>
                </div>
              </div>
            ))}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 px-2 text-[11px] text-violet-700"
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
              Add another SKU
            </Button>
          </>
        ) : null}

        {step.id === "service" ? (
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
        ) : null}

        {step.id === "preference" ? (
          <Field label="Shipment preference" required>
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
        ) : null}

        {step.id === "productType" ? (
          <>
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
              <p className="text-[11px] text-violet-800 dark:text-violet-200">
                Shipping labels are optional — use Upload labels in the &quot;Anything else?&quot; step
                (or skip and attach later).
              </p>
            ) : null}
          </>
        ) : null}

        {step.id === "date" ? (
          <Field label="Shipping date" required>
            <Input
              type="date"
              value={shippingDate}
              disabled={disabled || submitting}
              onChange={(e) => setShippingDate(e.target.value)}
              className="h-9 rounded-lg text-[13px]"
            />
          </Field>
        ) : null}

        {step.id === "extras" ? (
          <>
            <Field label="Ship-to / destination">
              <Input
                value={shipTo}
                disabled={disabled || submitting}
                onChange={(e) => setShipTo(e.target.value)}
                placeholder="Optional"
                className="h-9 rounded-lg text-[13px]"
              />
            </Field>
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

            <div className="space-y-1.5 rounded-xl border border-violet-200 bg-violet-50/60 p-2 dark:border-violet-900 dark:bg-violet-950/30">
              <p className="text-[11px] font-medium text-violet-900 dark:text-violet-100">
                Shipping labels (optional)
                {service === "FBA/WFS/TFS" ? " · common for FBA/WFS/TFS" : ""}
              </p>
              <p className="text-[10px] text-violet-800/80 dark:text-violet-200/80">
                PDF or image, up to 10 MB each. Skip if you&apos;ll upload later.
              </p>
              <input
                ref={labelInputRef}
                type="file"
                accept="application/pdf,image/*"
                multiple
                className="hidden"
                disabled={disabled || submitting || uploadingLabels}
                onChange={(e) => {
                  const picked = Array.from(e.target.files || []);
                  const accepted = picked.filter((file) => file.size <= 10 * 1024 * 1024);
                  if (accepted.length) {
                    setLabelFiles((prev) => [...prev, ...accepted].slice(0, 20));
                  }
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-8 border-violet-300 text-[11px]"
                disabled={disabled || submitting || uploadingLabels}
                onClick={() => labelInputRef.current?.click()}
              >
                <Upload className="mr-1 h-3.5 w-3.5" />
                Upload labels
              </Button>
              {labelFiles.length > 0 ? (
                <ul className="space-y-1">
                  {labelFiles.map((file, index) => (
                    <li
                      key={`${file.name}-${index}`}
                      className="flex items-center gap-2 rounded-lg bg-white px-2 py-1 text-[11px] dark:bg-slate-950"
                    >
                      <span className="min-w-0 flex-1 truncate">{file.name}</span>
                      <button
                        type="button"
                        className="text-slate-400 hover:text-red-600"
                        disabled={disabled || submitting || uploadingLabels}
                        onClick={() =>
                          setLabelFiles((prev) => prev.filter((_, i) => i !== index))
                        }
                        aria-label="Remove label file"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            <div className="space-y-1.5 rounded-xl border border-slate-200 p-2 dark:border-slate-700">
              <p className="text-[11px] font-medium text-slate-600">Additional services (optional)</p>
              <label className="flex items-center gap-2 text-[12px]">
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
                  />
                ) : null}
              </label>
              <label className="flex items-center gap-2 text-[12px]">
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
                  />
                ) : null}
              </label>
              <label className="flex items-center gap-2 text-[12px]">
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
                  />
                ) : null}
              </label>
            </div>
          </>
        ) : null}

        {step.id === "review" ? (
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/80 p-3 text-[12px] text-slate-800 dark:border-slate-700 dark:bg-slate-950/40 dark:text-slate-100">
            <p>
              <span className="font-medium">Service:</span> {service}
            </p>
            <p>
              <span className="font-medium">Preference:</span>{" "}
              {shipmentPreference === "box" ? "Box (SPD)" : "Pallet (LTL)"}
            </p>
            <p>
              <span className="font-medium">Type:</span> {productType}
              {productType === "Custom" && customDimensions ? ` · ${customDimensions}` : ""}
            </p>
            <p>
              <span className="font-medium">Ship date:</span> {shippingDate}
            </p>
            {shipTo ? (
              <p>
                <span className="font-medium">Ship-to:</span> {shipTo}
              </p>
            ) : null}
            <div>
              <p className="font-medium">Lines ({preparedLines.length})</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {preparedLines.map((line) => (
                  <li key={line.productId + line.packOf + line.quantity}>
                    {line.productName}
                    {line.sku ? ` · ${line.sku}` : ""} — {line.quantity} × pack {line.packOf}
                  </li>
                ))}
              </ul>
            </div>
            {labelFiles.length > 0 ? (
              <p>
                <span className="font-medium">Shipping labels:</span>{" "}
                {labelFiles.length} file{labelFiles.length === 1 ? "" : "s"} ready to upload
                {labelFiles.length <= 3
                  ? ` (${labelFiles.map((f) => f.name).join(", ")})`
                  : ""}
              </p>
            ) : (
              <p className="text-slate-500">
                <span className="font-medium text-slate-800 dark:text-slate-100">
                  Shipping labels:
                </span>{" "}
                none (optional — you can add later)
              </p>
            )}
            {(bubbleWrap || stickerRemoval || warningLabelsOn) && (
              <p>
                <span className="font-medium">Extras:</span>{" "}
                {[
                  bubbleWrap ? `bubble wrap ${bubbleWrapFeet}ft` : null,
                  stickerRemoval ? `sticker removal ×${stickerRemovalItems}` : null,
                  warningLabelsOn ? `warning labels ×${warningLabels}` : null,
                ]
                  .filter(Boolean)
                  .join(", ")}
              </p>
            )}
          </div>
        ) : null}
      </div>

      {error ? <p className="mt-2 text-[12px] leading-snug text-red-600">{error}</p> : null}

      <div className="mt-3 flex flex-wrap gap-2">
        {stepIndex > 0 ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={submitting}
            onClick={goBack}
          >
            <ChevronLeft className="mr-1 h-3.5 w-3.5" />
            Back
          </Button>
        ) : (
          <Button type="button" size="sm" variant="outline" disabled={submitting} onClick={onCancel}>
            Cancel
          </Button>
        )}

        {step.id !== "review" ? (
          <Button
            type="button"
            size="sm"
            className="bg-violet-600 hover:bg-violet-700"
            disabled={disabled || submitting}
            onClick={goNext}
          >
            Next
            <ChevronRight className="ml-1 h-3.5 w-3.5" />
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            className="bg-violet-600 hover:bg-violet-700"
            disabled={disabled || submitting}
            onClick={() => void handleCreate()}
          >
            {submitting || uploadingLabels ? (
              <>
                <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                {uploadingLabels ? "Uploading labels…" : "Preparing…"}
              </>
            ) : (
              "Review & Confirm"
            )}
          </Button>
        )}

        {step.id === "extras" ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-[11px] text-violet-700"
            disabled={disabled || submitting}
            onClick={() => {
              setError(null);
              setStepIndex(STEPS.length - 1);
            }}
          >
            Skip extras
          </Button>
        ) : null}
      </div>
    </div>
  );
}
