import type { ShippedItem, ShipmentProductItem, ShipmentRequest } from "@/types";

export interface NormalizedShipmentItem extends ShipmentProductItem {
  productName: string;
  boxesShipped: number;
  shippedQty: number;
  packOf: number;
}

export type ShippedOrderDetailLine = NormalizedShipmentItem & {
  unitPrice: number;
  lineTotal: number;
};

export type ShippedOrderOriginalLine = {
  id: string;
  title: string;
  sku?: string;
  quantity: number;
};

export type ShippedOrderDetails = {
  title: string;
  dateLabel?: string;
  shipTo?: string;
  service?: string;
  productType?: string;
  status?: string;
  remarks?: string;
  /** Courier tracking from warehouse dispatch or marketplace fulfill. */
  courierTracking?: string;
  trackingCompany?: string;
  /** Marketplace channel on quick-fulfill shipped docs (shopify, ebay, amazon, …). */
  source?: string;
  /** Original marketplace order lines (e.g. Shopify listing qty), when available. */
  originalOrderLines?: ShippedOrderOriginalLine[];
  lines: ShippedOrderDetailLine[];
  totalBoxes: number;
  totalUnits: number;
  totalSkus: number;
  productsTotal: number;
  additionalServicesTotal: number;
  additionalServiceLines: string[];
  shipmentTotal: number;
};

function coerceNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

export function normalizeShipmentItems(shipment: ShippedItem): NormalizedShipmentItem[] {
  if (
    (shipment as { adminClearedLines?: boolean }).adminClearedLines === true &&
    (!shipment.items || shipment.items.length === 0)
  ) {
    return [];
  }
  if (shipment.items && shipment.items.length > 0) {
    return shipment.items.map((item) => ({
      productId: item.productId,
      productName: item.productName || "Unknown Item",
      boxesShipped: coerceNumber(item.boxesShipped),
      shippedQty: coerceNumber(item.shippedQty),
      packOf: coerceNumber(item.packOf, 1),
      unitPrice: item.unitPrice,
      remainingQty: item.remainingQty,
      sku: item.sku != null && String(item.sku).trim() ? String(item.sku).trim() : undefined,
      retailIdentifier:
        item.retailIdentifier != null && String(item.retailIdentifier).trim()
          ? String(item.retailIdentifier).trim()
          : undefined,
      shopifyLineTitle:
        item.shopifyLineTitle != null && String(item.shopifyLineTitle).trim()
          ? String(item.shopifyLineTitle).trim()
          : undefined,
      shopifyLineSku:
        item.shopifyLineSku != null && String(item.shopifyLineSku).trim()
          ? String(item.shopifyLineSku).trim()
          : undefined,
      shopifyOrderQty:
        item.shopifyOrderQty != null && Number.isFinite(Number(item.shopifyOrderQty))
          ? Math.max(0, Math.floor(Number(item.shopifyOrderQty)))
          : undefined,
      ...(typeof (item as { totalPrice?: unknown }).totalPrice !== "undefined"
        ? { totalPrice: (item as { totalPrice?: unknown }).totalPrice }
        : {}),
    })) as NormalizedShipmentItem[];
  }

  const fallbackBoxes =
    coerceNumber((shipment as { boxesShipped?: unknown })?.boxesShipped) ||
    coerceNumber(shipment.unitsForPricing) ||
    coerceNumber(shipment.shippedQty);
  const fallbackUnits = coerceNumber(shipment.shippedQty, fallbackBoxes);
  const rootSku =
    (shipment as { sku?: unknown }).sku != null &&
    String((shipment as { sku?: unknown }).sku).trim()
      ? String((shipment as { sku?: unknown }).sku).trim()
      : undefined;

  return [
    {
      productName: shipment.productName || "Unknown Item",
      boxesShipped: fallbackBoxes,
      shippedQty: fallbackUnits,
      packOf: coerceNumber(shipment.packOf, 1),
      unitPrice: shipment.unitPrice,
      remainingQty: shipment.remainingQty,
      sku: rootSku,
      ...((shipment as { totalPrice?: unknown }).totalPrice != null
        ? { totalPrice: (shipment as { totalPrice?: unknown }).totalPrice }
        : {}),
    } as NormalizedShipmentItem,
  ];
}

/** One table row per SKU — expands multi-item `shipped` docs for list views. */
export type ShippedDisplayRow = ShippedItem & {
  displayRowId: string;
  /** Firestore parent doc when this row is a line from a multi-SKU shipment. */
  parentShippedItem?: ShippedItem;
};

export function expandShippedItemsForDisplay(items: ShippedItem[]): ShippedDisplayRow[] {
  const rows: ShippedDisplayRow[] = [];
  for (const item of items) {
    const lines = normalizeShipmentItems(item);
    if (lines.length <= 1) {
      const line = lines[0];
      rows.push({
        ...item,
        displayRowId: item.id,
        ...(line
          ? {
              productName: line.productName,
              shippedQty: line.shippedQty,
              boxesShipped: line.boxesShipped,
              packOf: line.packOf,
              unitPrice: line.unitPrice ?? item.unitPrice,
              remainingQty: line.remainingQty ?? item.remainingQty,
            }
          : {}),
      });
      continue;
    }
    lines.forEach((line, index) => {
      rows.push({
        ...item,
        displayRowId: `${item.id}-${line.productId || index}`,
        productName: line.productName,
        shippedQty: line.shippedQty,
        boxesShipped: line.boxesShipped,
        packOf: line.packOf,
        unitPrice: line.unitPrice ?? item.unitPrice,
        remainingQty: line.remainingQty ?? item.remainingQty,
        parentShippedItem: item,
      });
    });
  }
  return rows;
}

export function getShipmentSummary(shipment: ShippedItem) {
  const items = normalizeShipmentItems(shipment);
  const totalBoxes = items.reduce((sum, item) => sum + (item.boxesShipped || 0), 0);
  const totalUnits = items.reduce((sum, item) => sum + (item.shippedQty || 0), 0);
  const totalSkus = items.length;

  const code = String(
    (shipment as ShippedItem & { crossdockUnitCode?: string | null }).crossdockUnitCode || ""
  ).trim();
  const primaryName = items[0]?.productName || shipment.productName || "Shipment";
  const title =
    code && !primaryName.includes(code)
      ? totalSkus <= 1
        ? `${code} · ${primaryName}`
        : `${code} · ${primaryName} + ${totalSkus - 1} more`
      : totalSkus <= 1
        ? primaryName
        : `${primaryName} + ${totalSkus - 1} more`;

  return {
    items,
    totalBoxes,
    totalUnits,
    totalSkus,
    title,
    primaryPackOf: totalSkus === 1 ? items[0]?.packOf : undefined,
  };
}

const LEGACY_SERVICE_LABELS: Record<string, string> = {
  bubbleWrap: "Bubble wrap",
  stickerRemoval: "Sticker removal",
  warningLabels: "Warning labels",
  polybag: "Polybag",
  bubbleMailer: "Bubble mailer",
  boxSmall: "Box (Small)",
  boxLarge: "Box (Large)",
};

function formatExtraServiceLabel(
  key: string,
  names?: Record<string, string> | null
): string {
  const named = String(names?.[key] || "").trim();
  if (named) return named;
  const known = LEGACY_SERVICE_LABELS[key];
  if (known) return known;
  if (key.startsWith("mycat_")) {
    const id = key.slice("mycat_".length).trim();
    // Firestore catalog doc ids are not human labels (e.g. AveaOqN2GjhQpZvjOf5D).
    if (/^[A-Za-z0-9_-]{16,}$/.test(id) && !/\s/.test(id)) {
      return "Catalog service";
    }
    return id.replace(/_/g, " ") || "Catalog service";
  }
  // Admin CRM invoice lines stored as inv_{index}_{description}
  if (key.startsWith("inv_")) {
    const rest = key.replace(/^inv_\d+_/, "").trim();
    if (rest) return rest;
  }
  return key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase());
}

export type AdminInvoiceServiceLine = {
  description: string;
  quantity: number;
  unitPrice: number;
};

/** Normalize admin CRM / invoice service lines for client display + totals. */
export function normalizeAdminInvoiceServiceLines(
  raw: unknown
): AdminInvoiceServiceLine[] {
  if (!Array.isArray(raw)) return [];
  const lines: AdminInvoiceServiceLine[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const description = String(row.description || row.name || "").trim();
    const quantity = coerceNumber(row.quantity);
    const unitPrice = coerceNumber(row.unitPrice);
    if (!description || quantity <= 0) continue;
    lines.push({ description, quantity, unitPrice });
  }
  return lines;
}

export function adminInvoiceServicesTotal(lines: AdminInvoiceServiceLine[]): number {
  return Math.round(
    lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0) * 100
  ) / 100;
}

/**
 * Collapse duplicate extra service keys that share the same display label
 * (e.g. boxLarge + inv_0_Box (Large) → one Box (Large) line).
 * Pass `names` so my-catalog keys keep distinct human labels instead of
 * all collapsing into "Catalog service".
 */
export function collapseExtraServicesByLabel(
  quantities: Record<string, number>,
  prices: Record<string, number>,
  names?: Record<string, string> | null
): { quantities: Record<string, number>; prices: Record<string, number> } {
  const byLabel = new Map<string, { key: string; qty: number; price: number }>();
  Object.entries(quantities || {}).forEach(([key, rawQty]) => {
    const qty = Math.floor(coerceNumber(rawQty));
    if (!key || qty <= 0) return;
    // Keep unnamed mycat_* keys unique — never merge them under "catalog service".
    const formatted = formatExtraServiceLabel(key, names).trim();
    const label =
      key.startsWith("mycat_") && (!names?.[key] || formatted.toLowerCase() === "catalog service")
        ? `mycat:${key}`
        : formatted.toLowerCase();
    if (!label) return;
    const price = coerceNumber(prices?.[key]);
    const prev = byLabel.get(label);
    if (!prev) {
      byLabel.set(label, { key, qty, price });
      return;
    }
    byLabel.set(label, {
      key: key.startsWith("inv_")
        ? key
        : prev.key.startsWith("inv_")
          ? prev.key
          : prev.key,
      qty: Math.max(prev.qty, qty),
      price: Math.max(price, prev.price),
    });
  });
  const quantitiesOut: Record<string, number> = {};
  const pricesOut: Record<string, number> = {};
  byLabel.forEach((row) => {
    quantitiesOut[row.key] = row.qty;
    pricesOut[row.key] = row.price;
  });
  return { quantities: quantitiesOut, prices: pricesOut };
}

/** Convert priced additionalServices payload → adminInvoiceServices lines (for shipment details). */
export function outboundAdditionalServicesToAdminInvoiceLines(
  add: OutboundAdditionalServicesPayload | null | undefined
): AdminInvoiceServiceLine[] {
  if (!add) return [];
  const lines: AdminInvoiceServiceLine[] = [];
  const bubble = coerceNumber(add.bubbleWrapFeet);
  if (bubble > 0) {
    lines.push({
      description: LEGACY_SERVICE_LABELS.bubbleWrap || "Bubble Wrap",
      quantity: bubble,
      unitPrice: coerceNumber(add.pricePerFoot),
    });
  }
  const sticker = coerceNumber(add.stickerRemovalItems);
  if (sticker > 0) {
    lines.push({
      description: LEGACY_SERVICE_LABELS.stickerRemoval || "Sticker Removal",
      quantity: sticker,
      unitPrice: coerceNumber(add.pricePerItem),
    });
  }
  const warning = coerceNumber(add.warningLabels);
  if (warning > 0) {
    lines.push({
      description: LEGACY_SERVICE_LABELS.warningLabels || "Warning Labels",
      quantity: warning,
      unitPrice: coerceNumber(add.pricePerLabel),
    });
  }
  const extras = add.extraServiceQuantities || {};
  const prices = add.extraServiceUnitPrices || {};
  const collapsed = collapseExtraServicesByLabel(
    extras as Record<string, number>,
    prices as Record<string, number>,
    add.extraServiceNames || null
  );
  Object.entries(collapsed.quantities).forEach(([key, qty]) => {
    lines.push({
      description: formatExtraServiceLabel(key, add.extraServiceNames),
      quantity: qty,
      unitPrice: coerceNumber(collapsed.prices[key]),
    });
  });
  // Merge same description (case-insensitive).
  const merged = new Map<string, AdminInvoiceServiceLine>();
  for (const line of lines) {
    const k = line.description.trim().toLowerCase();
    if (!k) continue;
    const prev = merged.get(k);
    if (!prev) {
      merged.set(k, { ...line });
      continue;
    }
    merged.set(k, {
      description: prev.description,
      quantity: Math.max(prev.quantity, line.quantity),
      unitPrice: line.unitPrice > 0 ? line.unitPrice : prev.unitPrice,
    });
  }
  return Array.from(merged.values());
}

/** Product $ from outbound request lines (quantity × unitPrice). Skips removed lines. */
export function computeOutboundRequestProductTotal(request: {
  shipments?: Array<{
    quantity?: unknown;
    unitPrice?: unknown;
    warehouseLineRemoved?: unknown;
  }> | null;
}): number {
  const shipments = Array.isArray(request?.shipments) ? request.shipments : [];
  let total = 0;
  for (const shipment of shipments) {
    if (shipment?.warehouseLineRemoved) continue;
    total += coerceNumber(shipment.quantity) * coerceNumber(shipment.unitPrice);
  }
  return Math.round(total * 100) / 100;
}

/**
 * Services $ for an outbound.
 * Once `adminInvoiceServices` exists (including []), it is the source of truth so
 * removals / price edits from Save→CRM clear PrepCorex + CRM correctly.
 */
export function computeOutboundRequestServicesTotal(request: {
  adminInvoiceServices?: unknown;
  additionalServices?: unknown;
  adminAdditionalServices?: unknown;
}): number {
  if (Array.isArray(request?.adminInvoiceServices)) {
    return adminInvoiceServicesTotal(
      normalizeAdminInvoiceServiceLines(request.adminInvoiceServices)
    );
  }
  const stored = request?.adminAdditionalServices || request?.additionalServices;
  return additionalServicesBreakdown(
    stored as OutboundAdditionalServicesPayload | null
  ).total;
}

/** Single source of truth for PrepCorex outbound → CRM order-line amount. */
export function computeOutboundRequestGrandTotal(request: {
  shipments?: Array<{
    quantity?: unknown;
    unitPrice?: unknown;
    warehouseLineRemoved?: unknown;
  }> | null;
  adminInvoiceServices?: unknown;
  additionalServices?: unknown;
  adminAdditionalServices?: unknown;
}): { productsTotal: number; servicesTotal: number; grandTotal: number } {
  const productsTotal = computeOutboundRequestProductTotal(request);
  const servicesTotal = computeOutboundRequestServicesTotal(request);
  return {
    productsTotal,
    servicesTotal,
    grandTotal: Math.round((productsTotal + servicesTotal) * 100) / 100,
  };
}

/** Empty additionalServices blob used when CRM/admin clears all services. */
export function clearedOutboundAdditionalServicesPayload(): OutboundAdditionalServicesPayload {
  return {
    bubbleWrapFeet: 0,
    stickerRemovalItems: 0,
    warningLabels: 0,
    pricePerFoot: 0,
    pricePerItem: 0,
    pricePerLabel: 0,
    extraServiceQuantities: {},
    extraServiceUnitPrices: {},
    total: 0,
  };
}

/**
 * Convert admin CRM service lines into the priced additionalServices shape
 * clients already see on Shipped Orders. Empty lines → cleared payload (not undefined)
 * so removals wipe stale Box/service totals on PrepCorex.
 */
export function adminInvoiceServicesToAdditionalServicesPayload(
  lines: AdminInvoiceServiceLine[]
): OutboundAdditionalServicesPayload {
  const usable = normalizeAdminInvoiceServiceLines(lines);
  if (usable.length === 0) return clearedOutboundAdditionalServicesPayload();
  const extraServiceQuantities: Record<string, number> = {};
  const extraServiceUnitPrices: Record<string, number> = {};
  let total = 0;
  usable.forEach((line, index) => {
    const key = `inv_${index}_${line.description}`.slice(0, 120);
    extraServiceQuantities[key] = line.quantity;
    extraServiceUnitPrices[key] = line.unitPrice;
    total += line.quantity * line.unitPrice;
  });
  return {
    bubbleWrapFeet: 0,
    stickerRemovalItems: 0,
    warningLabels: 0,
    pricePerFoot: 0,
    pricePerItem: 0,
    pricePerLabel: 0,
    extraServiceQuantities,
    extraServiceUnitPrices,
    total: Math.round(total * 100) / 100,
  };
}

/** Prefer billed CRM service lines when present; otherwise existing additional services. */
export function resolveClientVisibleAdditionalServices(
  source: {
    additionalServices?: unknown;
    selectedAdditionalServices?: unknown;
    adminInvoiceServices?: unknown;
  } | null | undefined
): ShippedItem["additionalServices"] | AdminInvoiceServiceLine[] | undefined {
  if (!source) return undefined;
  const billed = normalizeAdminInvoiceServiceLines(source.adminInvoiceServices);
  if (billed.length > 0) return billed;
  const fromAdd =
    resolveOutboundAdditionalServicesPayload(source) ||
    (source.additionalServices as ShippedItem["additionalServices"] | undefined) ||
    (source.selectedAdditionalServices as ShippedItem["additionalServices"] | undefined);
  return fromAdd || undefined;
}

/** True when a priced additional-services blob has any billable qty (legacy or extras). */
export function hasOutboundAdditionalServicesContent(
  add: ShippedItem["additionalServices"] | AdminInvoiceServiceLine[] | null | undefined
): boolean {
  if (!add) return false;
  if (Array.isArray(add)) {
    if (add.length === 0) return false;
    if (typeof add[0] === "string") return true;
    return normalizeAdminInvoiceServiceLines(add).length > 0;
  }
  if (typeof add !== "object") return false;
  if (coerceNumber(add.bubbleWrapFeet) > 0) return true;
  if (coerceNumber(add.stickerRemovalItems) > 0) return true;
  if (coerceNumber(add.warningLabels) > 0) return true;
  const extras = add.extraServiceQuantities;
  if (extras && typeof extras === "object") {
    return Object.values(extras).some((qty) => coerceNumber(qty) > 0);
  }
  return coerceNumber(add.total) > 0;
}

function additionalServicesBreakdown(add: ShippedItem["additionalServices"] | null | undefined): {
  lines: string[];
  total: number;
} {
  if (!add) return { lines: [], total: 0 };
  const lines: string[] = [];
  const bubble = coerceNumber(add.bubbleWrapFeet);
  const sticker = coerceNumber(add.stickerRemovalItems);
  const warning = coerceNumber(add.warningLabels);
  if (bubble > 0) {
    lines.push(
      `Bubble wrap: ${bubble} ft` +
        (add.pricePerFoot ? ` × $${coerceNumber(add.pricePerFoot).toFixed(2)}` : "")
    );
  }
  if (sticker > 0) {
    lines.push(
      `Sticker removal: ${sticker} items` +
        (add.pricePerItem ? ` × $${coerceNumber(add.pricePerItem).toFixed(2)}` : "")
    );
  }
  if (warning > 0) {
    lines.push(
      `Warning labels: ${warning}` +
        (add.pricePerLabel ? ` × $${coerceNumber(add.pricePerLabel).toFixed(2)}` : "")
    );
  }
  const extras =
    add.extraServiceQuantities && typeof add.extraServiceQuantities === "object"
      ? add.extraServiceQuantities
      : {};
  const extraPrices =
    add.extraServiceUnitPrices && typeof add.extraServiceUnitPrices === "object"
      ? add.extraServiceUnitPrices
      : {};
  Object.entries(extras).forEach(([key, rawQty]) => {
    const qty = coerceNumber(rawQty);
    if (qty <= 0) return;
    const unit = coerceNumber(extraPrices[key]);
    lines.push(
      `${formatExtraServiceLabel(key, add.extraServiceNames)}: ${qty}` +
        (unit > 0 ? ` × $${unit.toFixed(2)}` : "")
    );
  });
  // Always recompute from qty × unit price so a stale/low stored `total` cannot
  // undercount (e.g. boxes priced but warning labels / catalog missing prices).
  const computed =
    bubble * coerceNumber(add.pricePerFoot) +
    sticker * coerceNumber(add.pricePerItem) +
    warning * coerceNumber(add.pricePerLabel) +
    Object.entries(extras).reduce(
      (sum, [key, rawQty]) => sum + coerceNumber(rawQty) * coerceNumber(extraPrices[key]),
      0
    );
  const stored = coerceNumber(add.total);
  const total = Math.round(Math.max(stored, computed) * 100) / 100;
  return { lines, total };
}

function lineMoney(item: NormalizedShipmentItem & { totalPrice?: unknown }): {
  unitPrice: number;
  lineTotal: number;
} {
  const boxes = coerceNumber(item.boxesShipped);
  const unitPrice = coerceNumber(item.unitPrice);
  const explicitTotal = coerceNumber(item.totalPrice);
  if (explicitTotal > 0) {
    return {
      unitPrice: unitPrice > 0 ? unitPrice : boxes > 0 ? explicitTotal / boxes : 0,
      lineTotal: explicitTotal,
    };
  }
  return { unitPrice, lineTotal: unitPrice * boxes };
}

/** Resolve courier tracking from a shipped doc and/or linked outbound request. */
export function resolveShippedCourierTracking(input: {
  shipment?: ShippedItem | null;
  request?: Pick<ShipmentRequest, "warehouseCourierTracking"> | null;
}): { courierTracking?: string; trackingCompany?: string } {
  const fromRequest = String(input.request?.warehouseCourierTracking || "").trim();
  const fromShipped = String(input.shipment?.trackingNumber || "").trim();
  const company = String(input.shipment?.trackingCompany || "").trim();
  const courierTracking = fromRequest || fromShipped || undefined;
  return {
    ...(courierTracking ? { courierTracking } : {}),
    ...(company ? { trackingCompany: company } : {}),
  };
}

/** Original Shopify (or marketplace) order lines for Shipment details. */
export function resolveOriginalOrderLines(
  shipment: ShippedItem
): ShippedOrderOriginalLine[] | undefined {
  const fromDoc = Array.isArray(shipment.shopifyOrderLines)
    ? shipment.shopifyOrderLines
    : [];
  const fromSnapshot: ShippedOrderOriginalLine[] = [];
  const seen = new Set<string>();
  for (const raw of fromDoc) {
    if (!raw || typeof raw !== "object") continue;
    const title = String((raw as { title?: unknown }).title || "").trim();
    if (!title) continue;
    const id = String((raw as { id?: unknown }).id || title).trim() || title;
    const skuRaw = (raw as { sku?: unknown }).sku;
    const sku =
      skuRaw != null && String(skuRaw).trim() ? String(skuRaw).trim() : undefined;
    const quantity = Math.max(
      0,
      Math.floor(Number((raw as { quantity?: unknown }).quantity) || 0)
    );
    const key = `${id}|${title}|${sku || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    fromSnapshot.push({ id, title, ...(sku ? { sku } : {}), quantity });
  }
  if (fromSnapshot.length > 0) return fromSnapshot;

  // Older quick-fulfill docs: unique titles from warehouse line mappings
  const derived: ShippedOrderOriginalLine[] = [];
  const derivedSeen = new Set<string>();
  for (const item of shipment.items || []) {
    const title =
      item.shopifyLineTitle != null && String(item.shopifyLineTitle).trim()
        ? String(item.shopifyLineTitle).trim()
        : "";
    if (!title) continue;
    const sku =
      item.shopifyLineSku != null && String(item.shopifyLineSku).trim()
        ? String(item.shopifyLineSku).trim()
        : undefined;
    const key = `${title}|${sku || ""}`;
    if (derivedSeen.has(key)) continue;
    derivedSeen.add(key);
    const qty =
      item.shopifyOrderQty != null && Number.isFinite(Number(item.shopifyOrderQty))
        ? Math.max(0, Math.floor(Number(item.shopifyOrderQty)))
        : 0;
    derived.push({
      id: key,
      title,
      ...(sku ? { sku } : {}),
      quantity: qty,
    });
  }
  return derived.length > 0 ? derived : undefined;
}

/** Build line items + totals for the shipped-order details dialog. */
export function buildShippedOrderDetails(
  shipment: ShippedItem,
  options?: {
    status?: string;
    dateLabel?: string;
    courierTracking?: string;
    trackingCompany?: string;
    source?: string;
    request?: Pick<ShipmentRequest, "warehouseCourierTracking"> | null;
  }
): ShippedOrderDetails {
  const summary = getShipmentSummary(shipment);
  const lines: ShippedOrderDetailLine[] = summary.items.map((item) => {
    const money = lineMoney(item as NormalizedShipmentItem & { totalPrice?: unknown });
    return {
      ...item,
      unitPrice: money.unitPrice,
      lineTotal: money.lineTotal,
    };
  });
  const originalOrderLines = resolveOriginalOrderLines(shipment);
  const productsTotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  const rawBilled = (shipment as { adminInvoiceServices?: unknown }).adminInvoiceServices;
  const billedLines = normalizeAdminInvoiceServiceLines(rawBilled);
  const fromAdd = additionalServicesBreakdown(shipment.additionalServices);
  // Prefer CRM-billed catalog/service lines; fall back to priced additionalServices.
  // If both exist, union by description so Save-to-CRM catalog adds are never hidden.
  // Explicit adminInvoiceServices: [] (after remove in Save→CRM) must clear details.
  // When billed lines have qty but $0 unit price, prefer the priced blob's total/lines.
  const add = (() => {
    if (Array.isArray(rawBilled) && billedLines.length === 0) {
      return { lines: [] as string[], total: 0 };
    }
    if (billedLines.length === 0) return fromAdd;
    const billedTotal = adminInvoiceServicesTotal(billedLines);
    const billedHasZeroPrice = billedLines.some((l) => l.quantity > 0 && !(l.unitPrice > 0));
    if (fromAdd.lines.length === 0) {
      return {
        lines: billedLines.map(
          (line) =>
            `${line.description}: ${line.quantity}` +
            (line.unitPrice > 0 ? ` × $${line.unitPrice.toFixed(2)}` : "")
        ),
        total: billedTotal,
      };
    }
    // Priced blob is more trustworthy when billed lines omitted unit prices.
    if (billedHasZeroPrice && fromAdd.total > billedTotal) {
      return fromAdd;
    }
    const seen = new Set(billedLines.map((l) => l.description.trim().toLowerCase()));
    const mergedLines = billedLines.map(
      (line) =>
        `${line.description}: ${line.quantity}` +
        (line.unitPrice > 0 ? ` × $${line.unitPrice.toFixed(2)}` : "")
    );
    for (const line of fromAdd.lines) {
      const desc = String(line.split(":")[0] || "")
        .trim()
        .toLowerCase();
      if (!desc || seen.has(desc)) continue;
      seen.add(desc);
      mergedLines.push(line);
    }
    return {
      lines: mergedLines,
      total: Math.max(billedTotal, fromAdd.total),
    };
  })();
  const tracking = resolveShippedCourierTracking({
    shipment,
    request: options?.request,
  });
  const courierTracking =
    String(options?.courierTracking || "").trim() || tracking.courierTracking;
  const trackingCompany =
    String(options?.trackingCompany || "").trim() || tracking.trackingCompany;
  const source =
    String(options?.source || shipment.source || "").trim() || undefined;
  return {
    title: summary.title,
    dateLabel: options?.dateLabel,
    shipTo: shipment.shipTo,
    service: shipment.service,
    productType: shipment.productType,
    status: options?.status,
    remarks: shipment.remarks,
    ...(courierTracking ? { courierTracking } : {}),
    ...(trackingCompany ? { trackingCompany } : {}),
    ...(source ? { source } : {}),
    ...(originalOrderLines ? { originalOrderLines } : {}),
    lines,
    totalBoxes: summary.totalBoxes,
    totalUnits: summary.totalUnits,
    totalSkus: summary.totalSkus,
    productsTotal,
    additionalServicesTotal: add.total,
    additionalServiceLines: add.lines,
    shipmentTotal: productsTotal + add.total,
  };
}

/** Fill missing warehouse SKU / retail ID from live inventory (older shipped docs). */
export function enrichShippedOrderDetailsFromInventory(
  details: ShippedOrderDetails,
  inventory: Array<{ id: string; sku?: string | null; retailIdentifier?: string | null }>
): ShippedOrderDetails {
  if (!inventory?.length) return details;
  const byId = new Map(inventory.map((item) => [item.id, item]));
  return {
    ...details,
    lines: details.lines.map((line) => {
      const inv = line.productId ? byId.get(line.productId) : undefined;
      if (!inv) return line;
      return {
        ...line,
        sku: line.sku || (inv.sku != null && String(inv.sku).trim() ? String(inv.sku).trim() : undefined),
        retailIdentifier:
          line.retailIdentifier ||
          (inv.retailIdentifier != null && String(inv.retailIdentifier).trim()
            ? String(inv.retailIdentifier).trim()
            : undefined),
      };
    }),
  };
}

/** Normalized additional-services payload used on shipped docs and Create Invoice seeding. */
export type OutboundAdditionalServicesPayload = {
  bubbleWrapFeet?: number;
  stickerRemovalItems?: number;
  warningLabels?: number;
  pricePerFoot?: number;
  pricePerItem?: number;
  pricePerLabel?: number;
  total?: number;
  extraServiceQuantities?: Record<string, number>;
  extraServiceUnitPrices?: Record<string, number>;
  /** Display names for catalog / custom keys (avoids “Catalog service” in details). */
  extraServiceNames?: Record<string, string>;
};

function positiveInt(value: unknown): number {
  const n = Math.floor(coerceNumber(value));
  return n > 0 ? n : 0;
}

function hasOutboundAdditionalServices(
  add: OutboundAdditionalServicesPayload | null | undefined
): boolean {
  if (!add) return false;
  if (positiveInt(add.bubbleWrapFeet) > 0) return true;
  if (positiveInt(add.stickerRemovalItems) > 0) return true;
  if (positiveInt(add.warningLabels) > 0) return true;
  if (coerceNumber(add.total) > 0) return true;
  const extras = add.extraServiceQuantities;
  if (extras && typeof extras === "object") {
    return Object.values(extras).some((q) => positiveInt(q) > 0);
  }
  return false;
}

function normalizeOutboundAdditionalServices(
  raw: Record<string, unknown> | null | undefined
): OutboundAdditionalServicesPayload | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const extraRaw = raw.extraServiceQuantities;
  const extraPricesRaw = raw.extraServiceUnitPrices;
  const extraNamesRaw = raw.extraServiceNames;
  const extraServiceQuantities: Record<string, number> = {};
  if (extraRaw && typeof extraRaw === "object" && !Array.isArray(extraRaw)) {
    Object.entries(extraRaw as Record<string, unknown>).forEach(([key, qty]) => {
      const n = positiveInt(qty);
      if (key && n > 0) extraServiceQuantities[key] = n;
    });
  }
  const extraServiceUnitPrices: Record<string, number> = {};
  if (extraPricesRaw && typeof extraPricesRaw === "object" && !Array.isArray(extraPricesRaw)) {
    Object.entries(extraPricesRaw as Record<string, unknown>).forEach(([key, price]) => {
      const n = coerceNumber(price);
      if (key && n > 0) extraServiceUnitPrices[key] = n;
    });
  }
  const extraServiceNames: Record<string, string> = {};
  if (extraNamesRaw && typeof extraNamesRaw === "object" && !Array.isArray(extraNamesRaw)) {
    Object.entries(extraNamesRaw as Record<string, unknown>).forEach(([key, name]) => {
      const label = String(name || "").trim();
      if (key && label) extraServiceNames[key] = label;
    });
  }
  const payload: OutboundAdditionalServicesPayload = {
    bubbleWrapFeet: positiveInt(raw.bubbleWrapFeet) || undefined,
    stickerRemovalItems: positiveInt(raw.stickerRemovalItems) || undefined,
    warningLabels: positiveInt(raw.warningLabels) || undefined,
    pricePerFoot: coerceNumber(raw.pricePerFoot) || undefined,
    pricePerItem: coerceNumber(raw.pricePerItem) || undefined,
    pricePerLabel: coerceNumber(raw.pricePerLabel) || undefined,
    total: coerceNumber(raw.total) || undefined,
    ...(Object.keys(extraServiceQuantities).length > 0 ? { extraServiceQuantities } : {}),
    ...(Object.keys(extraServiceUnitPrices).length > 0 ? { extraServiceUnitPrices } : {}),
    ...(Object.keys(extraServiceNames).length > 0 ? { extraServiceNames } : {}),
  };
  return hasOutboundAdditionalServices(payload) ? payload : undefined;
}

/**
 * Merge additional-services payloads for CRM/invoice seeding.
 * Uses max qty per service so shipped + request copies of the same selection
 * do not double-count, while still keeping every distinct service.
 */
export function mergeOutboundAdditionalServicesPayloads(
  payloads: Array<OutboundAdditionalServicesPayload | null | undefined>
): OutboundAdditionalServicesPayload | undefined {
  let bubble = 0;
  let sticker = 0;
  let warning = 0;
  let pricePerFoot = 0;
  let pricePerItem = 0;
  let pricePerLabel = 0;
  const extras: Record<string, number> = {};
  const extraPrices: Record<string, number> = {};

  for (const add of payloads) {
    if (!add) continue;
    const b = positiveInt(add.bubbleWrapFeet);
    const s = positiveInt(add.stickerRemovalItems);
    const w = positiveInt(add.warningLabels);
    if (b > 0) {
      bubble = Math.max(bubble, b);
      if (!(pricePerFoot > 0)) pricePerFoot = coerceNumber(add.pricePerFoot);
    }
    if (s > 0) {
      sticker = Math.max(sticker, s);
      if (!(pricePerItem > 0)) pricePerItem = coerceNumber(add.pricePerItem);
    }
    if (w > 0) {
      warning = Math.max(warning, w);
      if (!(pricePerLabel > 0)) pricePerLabel = coerceNumber(add.pricePerLabel);
    }
    const extraQty = add.extraServiceQuantities || {};
    const extraUnit = add.extraServiceUnitPrices || {};
    Object.entries(extraQty).forEach(([key, qty]) => {
      const n = positiveInt(qty);
      if (!key || n <= 0) return;
      extras[key] = Math.max(extras[key] || 0, n);
      if (!(extraPrices[key] > 0)) extraPrices[key] = coerceNumber(extraUnit[key]);
    });
  }

  const payload: OutboundAdditionalServicesPayload = {
    ...(bubble > 0 ? { bubbleWrapFeet: bubble, pricePerFoot } : {}),
    ...(sticker > 0 ? { stickerRemovalItems: sticker, pricePerItem } : {}),
    ...(warning > 0 ? { warningLabels: warning, pricePerLabel } : {}),
    ...(Object.keys(extras).length > 0 ? { extraServiceQuantities: extras } : {}),
    ...(Object.keys(extraPrices).length > 0 ? { extraServiceUnitPrices: extraPrices } : {}),
  };
  let total =
    bubble * pricePerFoot + sticker * pricePerItem + warning * pricePerLabel;
  Object.entries(extras).forEach(([key, qty]) => {
    total += positiveInt(qty) * coerceNumber(extraPrices[key]);
  });
  if (total > 0) payload.total = Math.round(total * 100) / 100;
  return hasOutboundAdditionalServices(payload) ? payload : undefined;
}

function outboundPayloadLooksPriced(
  add: OutboundAdditionalServicesPayload | null | undefined
): boolean {
  if (!add) return false;
  if (coerceNumber(add.total) > 0) return true;
  if (positiveInt(add.bubbleWrapFeet) > 0 && coerceNumber(add.pricePerFoot) > 0) return true;
  if (positiveInt(add.stickerRemovalItems) > 0 && coerceNumber(add.pricePerItem) > 0) return true;
  if (positiveInt(add.warningLabels) > 0 && coerceNumber(add.pricePerLabel) > 0) return true;
  const extras = add.extraServiceQuantities || {};
  const prices = add.extraServiceUnitPrices || {};
  return Object.keys(extras).some(
    (key) => positiveInt(extras[key]) > 0 && coerceNumber(prices[key]) > 0
  );
}

/**
 * Resolve additional services for invoice / CRM draft seeding / shipment details.
 *
 * Prefer a priced admin/additionalServices blob (written at Confirm / Save).
 * Only rebuild from selection maps when no priced blob exists — and never
 * double-add the same tracking of qty from root + per-line maps.
 */
export function resolveOutboundAdditionalServicesPayload(
  source: unknown
): OutboundAdditionalServicesPayload | undefined {
  if (!source || typeof source !== "object") return undefined;
  const root = source as Record<string, unknown>;

  const adminPriced = normalizeOutboundAdditionalServices(
    (root.adminAdditionalServices as Record<string, unknown> | undefined) || undefined
  );
  const clientPriced = normalizeOutboundAdditionalServices(
    (root.additionalServices as Record<string, unknown> | undefined) || undefined
  );

  // Confirm writes the authoritative priced blob on adminAdditionalServices.
  if (adminPriced && outboundPayloadLooksPriced(adminPriced)) {
    return adminPriced;
  }
  if (clientPriced && outboundPayloadLooksPriced(clientPriced)) {
    return clientPriced;
  }
  if (adminPriced) return adminPriced;
  if (clientPriced) return clientPriced;

  let bubble = 0;
  let sticker = 0;
  let warning = 0;
  const extras: Record<string, number> = {};

  // Use Math.max so root legacy fields + per-line maps of the same key do not double-count.
  const addKeyQty = (key: string, qty: number) => {
    const n = positiveInt(qty);
    if (!key || n <= 0) return;
    if (key === "bubbleWrap") bubble = Math.max(bubble, n);
    else if (key === "stickerRemoval") sticker = Math.max(sticker, n);
    else if (key === "warningLabels") warning = Math.max(warning, n);
    else extras[key] = Math.max(extras[key] || 0, n);
  };

  addKeyQty("bubbleWrap", root.bubbleWrapFeet as number);
  addKeyQty("stickerRemoval", root.stickerRemovalItems as number);
  addKeyQty("warningLabels", root.warningLabels as number);

  const requestQtyMap =
    (root.requestAdditionalServiceQuantities &&
    typeof root.requestAdditionalServiceQuantities === "object" &&
    !Array.isArray(root.requestAdditionalServiceQuantities)
      ? (root.requestAdditionalServiceQuantities as Record<string, unknown>)
      : null) ||
    (root.additionalServiceQuantities &&
    typeof root.additionalServiceQuantities === "object" &&
    !Array.isArray(root.additionalServiceQuantities)
      ? (root.additionalServiceQuantities as Record<string, unknown>)
      : null);
  if (requestQtyMap) {
    Object.entries(requestQtyMap).forEach(([key, qty]) => addKeyQty(key, qty as number));
  }

  const shipments = Array.isArray(root.shipments) ? root.shipments : [];
  shipments.forEach((raw) => {
    if (!raw || typeof raw !== "object") return;
    const line = raw as Record<string, unknown>;
    const qtyMap =
      line.additionalServiceQuantities &&
      typeof line.additionalServiceQuantities === "object" &&
      !Array.isArray(line.additionalServiceQuantities)
        ? (line.additionalServiceQuantities as Record<string, unknown>)
        : {};
    const selected = Array.isArray(line.selectedAdditionalServices)
      ? (line.selectedAdditionalServices as unknown[])
          .map((k) => String(k || "").trim())
          .filter(Boolean)
      : Object.keys(qtyMap);
    selected.forEach((key) => {
      const fromMap = positiveInt(qtyMap[key]);
      // Only default to 1 when the key is selected and no qty was recorded yet.
      if (fromMap > 0) addKeyQty(key, fromMap);
      else if (
        (key === "bubbleWrap" && bubble <= 0) ||
        (key === "stickerRemoval" && sticker <= 0) ||
        (key === "warningLabels" && warning <= 0) ||
        (key !== "bubbleWrap" &&
          key !== "stickerRemoval" &&
          key !== "warningLabels" &&
          !(extras[key] > 0))
      ) {
        addKeyQty(key, 1);
      }
    });
  });

  const requestLevelSelected = (
    Array.isArray(root.requestSelectedAdditionalServices)
      ? (root.requestSelectedAdditionalServices as unknown[])
      : Array.isArray(root.selectedAdditionalServices)
        ? (root.selectedAdditionalServices as unknown[])
        : []
  )
    .map((k) => String(k || "").trim())
    .filter(Boolean);
  requestLevelSelected.forEach((key) => {
    if (key === "bubbleWrap" && bubble <= 0) bubble = 1;
    else if (key === "stickerRemoval" && sticker <= 0) sticker = 1;
    else if (key === "warningLabels" && warning <= 0) warning = 1;
    else if (
      key !== "bubbleWrap" &&
      key !== "stickerRemoval" &&
      key !== "warningLabels" &&
      !(extras[key] > 0)
    ) {
      extras[key] = 1;
    }
  });

  const fromSelections: OutboundAdditionalServicesPayload = {
    ...(bubble > 0 ? { bubbleWrapFeet: bubble } : {}),
    ...(sticker > 0 ? { stickerRemovalItems: sticker } : {}),
    ...(warning > 0 ? { warningLabels: warning } : {}),
    ...(Object.keys(extras).length > 0 ? { extraServiceQuantities: extras } : {}),
  };
  return hasOutboundAdditionalServices(fromSelections) ? fromSelections : undefined;
}

/** Attach catalog unit prices + total onto an additional-services payload. */
export function applyCatalogPricesToAdditionalServices(
  payload: OutboundAdditionalServicesPayload | undefined,
  priceForKey: (key: string) => number
): OutboundAdditionalServicesPayload | undefined {
  if (!payload) return undefined;
  const pricePerFoot = coerceNumber(payload.pricePerFoot) || priceForKey("bubbleWrap");
  const pricePerItem = coerceNumber(payload.pricePerItem) || priceForKey("stickerRemoval");
  const pricePerLabel = coerceNumber(payload.pricePerLabel) || priceForKey("warningLabels");
  const extraServiceUnitPrices: Record<string, number> = {
    ...(payload.extraServiceUnitPrices || {}),
  };
  const extras = payload.extraServiceQuantities || {};
  Object.keys(extras).forEach((key) => {
    if (!(coerceNumber(extraServiceUnitPrices[key]) > 0)) {
      const p = priceForKey(key);
      if (p > 0) extraServiceUnitPrices[key] = p;
    }
  });
  const bubble = positiveInt(payload.bubbleWrapFeet);
  const sticker = positiveInt(payload.stickerRemovalItems);
  const warning = positiveInt(payload.warningLabels);
  let total =
    bubble * pricePerFoot + sticker * pricePerItem + warning * pricePerLabel;
  Object.entries(extras).forEach(([key, qty]) => {
    total += positiveInt(qty) * coerceNumber(extraServiceUnitPrices[key]);
  });
  return {
    ...payload,
    ...(bubble > 0 ? { bubbleWrapFeet: bubble, pricePerFoot } : {}),
    ...(sticker > 0 ? { stickerRemovalItems: sticker, pricePerItem } : {}),
    ...(warning > 0 ? { warningLabels: warning, pricePerLabel } : {}),
    ...(Object.keys(extras).length > 0 ? { extraServiceQuantities: extras } : {}),
    ...(Object.keys(extraServiceUnitPrices).length > 0 ? { extraServiceUnitPrices } : {}),
    ...(total > 0 ? { total } : {}),
  };
}

/** Map an outbound request into a ShippedItem-shaped payload for details. */
export function shippedItemFromShipmentRequest(req: ShipmentRequest): ShippedItem {
  const items = (req.shipments || []).map((raw) => {
    const s = raw as Record<string, unknown>;
    const quantity = coerceNumber(s.quantity ?? s.boxesShipped, 1);
    const packOf = coerceNumber(s.packOf, 1);
    const shippedQty = coerceNumber(s.shippedQty, quantity * packOf);
    return {
      productId: typeof s.productId === "string" ? s.productId : undefined,
      productName: String(s.productName ?? "").trim() || "Unknown Product",
      boxesShipped: quantity,
      shippedQty,
      packOf,
      unitPrice: coerceNumber(s.unitPrice),
      totalPrice: coerceNumber(s.totalPrice),
      sku: typeof s.sku === "string" && s.sku.trim() ? s.sku.trim() : undefined,
      retailIdentifier:
        typeof s.retailIdentifier === "string" && s.retailIdentifier.trim()
          ? s.retailIdentifier.trim()
          : undefined,
      shopifyLineTitle:
        typeof s.shopifyLineTitle === "string" && s.shopifyLineTitle.trim()
          ? s.shopifyLineTitle.trim()
          : undefined,
      shopifyLineSku:
        typeof s.shopifyLineSku === "string" && s.shopifyLineSku.trim()
          ? s.shopifyLineSku.trim()
          : undefined,
    } as ShipmentProductItem & { totalPrice?: number };
  });

  const first = items[0];
  const additionalServices = resolveOutboundAdditionalServicesPayload(req);
  const adminInvoiceServices = normalizeAdminInvoiceServiceLines(
    (req as { adminInvoiceServices?: unknown }).adminInvoiceServices
  );
  const courierTracking = String(req.warehouseCourierTracking || "").trim();
  return {
    id: req.id || "request",
    productName: first?.productName,
    date: (req.date || req.requestedAt || "") as ShippedItem["date"],
    shipTo: req.shipTo || "",
    remarks: req.remarks,
    service: req.service,
    productType: req.productType,
    shipmentPreference: req.shipmentPreference,
    items,
    boxesShipped: first?.boxesShipped,
    shippedQty: first?.shippedQty,
    packOf: first?.packOf,
    unitPrice: first?.unitPrice,
    ...(courierTracking ? { trackingNumber: courierTracking } : {}),
    shipmentRequestId: req.id || undefined,
    ...(additionalServices
      ? { additionalServices: additionalServices as ShippedItem["additionalServices"] }
      : {}),
    // CRM Save-to-draft catalog lines (Master Case, etc.) live here — must not be dropped.
    ...(adminInvoiceServices.length > 0 ? { adminInvoiceServices } : {}),
  };
}
