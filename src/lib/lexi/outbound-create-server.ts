import { adminDb } from "@/lib/firebase-admin";
import { computeOutboundLinePricing } from "@/lib/outbound-bulk-import";
import { resolvePrepUnitPrice } from "@/lib/pricing-utils";
import { loadUserPrepPricingContext } from "@/lib/user-prep-pricing-server";
import type { LexiOutboundCreatePayload, LexiOutboundLinePayload } from "@/lib/lexi/types";
import type { ServiceType } from "@/types";

export type LexiOutboundLineInput = {
  productId: string;
  productName?: string;
  sku?: string;
  quantity: number;
  packOf?: number;
};

const VALID_SERVICES = new Set<ServiceType>(["FBA/WFS/TFS", "DTC/FBM"]);

function normalizeService(raw: string): ServiceType | null {
  const value = String(raw ?? "").trim();
  if (value === "FBA" || value === "WFS" || value === "TFS" || value === "FBA/WFS/TFS") {
    return "FBA/WFS/TFS";
  }
  if (value === "DTC/FBM" || value === "FBM" || value === "DTC" || value === "Merchant") {
    return "DTC/FBM";
  }
  return VALID_SERVICES.has(value as ServiceType) ? (value as ServiceType) : null;
}

function normalizeShipmentPreference(raw: string): "box" | "pallet" | null {
  const value = String(raw ?? "").trim().toLowerCase();
  if (value === "box" || value === "spd" || value === "small parcel") return "box";
  if (value === "pallet" || value === "ltl") return "pallet";
  return null;
}

/** Validate lines, pricing, and stock; return a client-ready outbound create payload. */
function normalizeShippingDate(raw: string | undefined): string | undefined {
  const value = String(raw ?? "").trim();
  if (!value) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("Shipping date must be YYYY-MM-DD.");
  }
  return value;
}

function normalizePositiveInt(raw: unknown): number | undefined {
  if (raw == null || raw === "") return undefined;
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n;
}

export async function prepareLexiOutboundCreate(opts: {
  clientUserId: string;
  clientUserName: string;
  service: string;
  shipmentPreference: string;
  productType?: string;
  shippingDate?: string;
  customDimensions?: string;
  shipTo?: string;
  remarks?: string;
  bubbleWrapFeet?: number;
  stickerRemovalItems?: number;
  warningLabels?: number;
  labelUrl?: string;
  lines: LexiOutboundLineInput[];
}): Promise<LexiOutboundCreatePayload> {
  const service = normalizeService(opts.service);
  if (!service) {
    throw new Error(
      'Service is required: "FBA/WFS/TFS" (marketplace) or "DTC/FBM" (merchant fulfilled).'
    );
  }
  const shipmentPreference = normalizeShipmentPreference(opts.shipmentPreference);
  if (!shipmentPreference) {
    throw new Error('Shipment preference is required: "box" (SPD) or "pallet" (LTL).');
  }
  if (!opts.lines.length) {
    throw new Error("At least one product line is required.");
  }

  // Guided Ship-with-Lexi uses the assigned pricing profile (Standard). Custom/dimensions
  // are no longer a guided step — match auto-assigned profile pricing like Create Outbound.
  const productTypeRaw = String(opts.productType ?? "Standard").trim();
  const productType = productTypeRaw === "Custom" ? "Custom" : "Standard";
  const customDimensions = String(opts.customDimensions ?? "").trim();
  if (productType === "Custom" && !customDimensions) {
    throw new Error("Custom product type requires dimensions (L × W × H / weight).");
  }
  const shippingDate = normalizeShippingDate(opts.shippingDate);

  const pricing = await loadUserPrepPricingContext(opts.clientUserId);
  const demandByProduct = new Map<string, number>();
  const preparedLines: LexiOutboundLinePayload[] = [];

  for (const line of opts.lines) {
    const productId = String(line.productId ?? "").trim();
    if (!productId) throw new Error("Each line needs a product from inventory.");

    const productSnap = await adminDb()
      .collection(`users/${opts.clientUserId}/inventory`)
      .doc(productId)
      .get();
    if (!productSnap.exists) {
      throw new Error(`Product ${productId} not found in client inventory.`);
    }
    const product = productSnap.data()!;
    const packOf = Math.max(1, Math.floor(Number(line.packOf) || 1));
    const quantity = Math.floor(Number(line.quantity));
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error("Each line quantity must be a positive whole number (packs/boxes).");
    }

    const units = quantity * packOf;
    demandByProduct.set(productId, (demandByProduct.get(productId) || 0) + units);

    // Custom = placeholder $1 (same as Outbound Shipment UI); admin finalizes pricing later.
    let unitPrice = 0;
    let totalPrice = 0;
    if (productType === "Custom") {
      unitPrice = 1;
      totalPrice = 1 * quantity;
    } else {
      const priced = computeOutboundLinePricing(
        pricing.prepRules,
        service,
        quantity,
        packOf,
        undefined,
        { productId, productPrepRates: pricing.productPrepRates }
      );
      unitPrice = priced.unitPrice;
      totalPrice = priced.totalPrice;
      // Same fallbacks as Create Outbound UI: profile tiers, then built-in Standard defaults.
      if (unitPrice <= 0) {
        const resolved =
          resolvePrepUnitPrice({
            pricingRules: pricing.prepRules,
            productPrepRates: pricing.productPrepRates,
            productId,
            service,
            productType: "Standard",
            totalUnits: quantity,
          }) ||
          resolvePrepUnitPrice({
            pricingRules: [],
            service,
            productType: "Standard",
            totalUnits: quantity,
          });
        if (resolved && resolved.rate > 0) {
          unitPrice = resolved.rate;
          totalPrice = parseFloat((unitPrice * quantity).toFixed(2));
        }
      }
    }
    if (unitPrice <= 0) {
      const name = String(product.productName ?? line.productName ?? productId);
      throw new Error(
        `No prep pricing for "${name}" on ${service} (pricing profile: ${pricing.profileLabel}). Ask admin to check your assigned pricing profile.`
      );
    }

    preparedLines.push({
      productId,
      productName: String(product.productName ?? line.productName ?? "Product"),
      sku: line.sku?.trim() || (product.sku ? String(product.sku) : undefined),
      quantity,
      packOf,
      unitPrice,
      totalPrice,
    });
  }

  for (const [productId, totalUnits] of demandByProduct) {
    const productSnap = await adminDb()
      .collection(`users/${opts.clientUserId}/inventory`)
      .doc(productId)
      .get();
    const available = Math.max(0, Number(productSnap.data()?.quantity) || 0);
    if (totalUnits > available) {
      const name = String(productSnap.data()?.productName ?? productId);
      throw new Error(
        `Not enough stock for ${name}. Available: ${available}, requested: ${totalUnits}.`
      );
    }
  }

  return {
    clientUserId: opts.clientUserId,
    clientUserName: opts.clientUserName,
    service,
    shipmentPreference,
    productType,
    shippingDate,
    customDimensions: productType === "Custom" ? customDimensions : undefined,
    shipTo: opts.shipTo?.trim() || undefined,
    remarks: opts.remarks?.trim() || undefined,
    bubbleWrapFeet: normalizePositiveInt(opts.bubbleWrapFeet),
    stickerRemovalItems: normalizePositiveInt(opts.stickerRemovalItems),
    warningLabels: normalizePositiveInt(opts.warningLabels),
    labelUrl: String(opts.labelUrl || "").trim() || undefined,
    lines: preparedLines,
    fbaLabelWorkflow: service === "FBA/WFS/TFS",
  };
}
