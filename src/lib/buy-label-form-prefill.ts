import type { ParcelDetails, ShippingAddress } from "@/types";

const STORAGE_KEY = "prepcorex:buy-label-form-copy";

export type BuyLabelCopiedProduct = {
  id: string;
  productName: string;
  sku?: string;
  quantity: number;
};

export type BuyLabelFormCopy = {
  fromAddress: ShippingAddress;
  toAddress: ShippingAddress;
  parcel: ParcelDetails;
  labelNote?: string;
  packageProducts?: BuyLabelCopiedProduct[];
  packageOwnerUserId?: string;
  ownerUserId?: string;
};

function clean(value: unknown): string {
  return String(value ?? "").trim();
}

function asAddress(raw: unknown): ShippingAddress | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const street1 = clean(data.street1);
  const city = clean(data.city);
  if (!street1 && !city && !clean(data.name)) return null;
  return {
    name: clean(data.name),
    street1,
    street2: clean(data.street2) || undefined,
    city,
    state: clean(data.state),
    zip: clean(data.zip),
    country: clean(data.country) || "US",
    phone: clean(data.phone) || undefined,
    email: clean(data.email) || undefined,
  };
}

function asParcel(raw: unknown): ParcelDetails | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const length = Number(data.length);
  const width = Number(data.width);
  const height = Number(data.height);
  const weight = Number(data.weight);
  if (![length, width, height, weight].every((n) => Number.isFinite(n) && n > 0)) {
    return null;
  }
  const weightUnit = clean(data.weightUnit);
  const distanceUnit = clean(data.distanceUnit);
  return {
    length,
    width,
    height,
    weight,
    weightUnit: weightUnit === "oz" || weightUnit === "kg" || weightUnit === "g" ? weightUnit : "lb",
    distanceUnit:
      distanceUnit === "ft" || distanceUnit === "cm" || distanceUnit === "m" ? distanceUnit : "in",
  };
}

export function normalizeBuyLabelPackageProducts(raw: unknown): BuyLabelCopiedProduct[] {
  if (!Array.isArray(raw)) return [];
  const products: BuyLabelCopiedProduct[] = [];
  for (const item of raw.slice(0, 40)) {
    if (!item || typeof item !== "object") continue;
    const data = item as Record<string, unknown>;
    const id = clean(data.id);
    const productName = clean(data.productName);
    const quantity = Math.max(1, Math.floor(Number(data.quantity) || 1));
    if (!id || !productName) continue;
    const sku = clean(data.sku);
    products.push({
      id,
      productName,
      quantity,
      ...(sku ? { sku } : {}),
    });
  }
  return products;
}

export function normalizeBuyLabelPackageOwnerUserId(raw: unknown): string {
  return clean(raw).slice(0, 128);
}

export function saveBuyLabelFormCopy(copy: BuyLabelFormCopy): boolean {
  if (typeof sessionStorage === "undefined") return false;
  if (!asAddress(copy.fromAddress) || !asAddress(copy.toAddress) || !asParcel(copy.parcel)) {
    return false;
  }
  sessionStorage.setItem(STORAGE_KEY, JSON.stringify(copy));
  return true;
}

export function loadBuyLabelFormCopyFromSession(): BuyLabelFormCopy | null {
  if (typeof sessionStorage === "undefined") return null;
  const raw = sessionStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const fromAddress = asAddress(parsed.fromAddress);
    const toAddress = asAddress(parsed.toAddress);
    const parcel = asParcel(parsed.parcel);
    if (!fromAddress || !toAddress || !parcel) return null;
    const packageProducts = normalizeBuyLabelPackageProducts(parsed.packageProducts);
    const labelNote = clean(parsed.labelNote);
    const packageOwnerUserId = clean(parsed.packageOwnerUserId || parsed.ownerUserId);
    const ownerUserId = clean(parsed.ownerUserId || parsed.packageOwnerUserId);
    return {
      fromAddress,
      toAddress,
      parcel,
      ...(labelNote ? { labelNote } : {}),
      ...(packageProducts.length > 0 ? { packageProducts } : {}),
      ...(packageOwnerUserId ? { packageOwnerUserId } : {}),
      ...(ownerUserId ? { ownerUserId } : {}),
    };
  } catch {
    return null;
  }
}

export function clearBuyLabelFormCopyFromSession(): void {
  if (typeof sessionStorage === "undefined") return;
  sessionStorage.removeItem(STORAGE_KEY);
}

export function parcelToBuyLabelFormWeight(parcel: ParcelDetails): {
  weightPounds: number;
  weightOunces: number;
} {
  const weight = Number(parcel.weight) || 0;
  let totalLb = weight;
  if (parcel.weightUnit === "oz") totalLb = weight / 16;
  else if (parcel.weightUnit === "kg") totalLb = weight * 2.20462;
  else if (parcel.weightUnit === "g") totalLb = weight / 453.592;
  const weightPounds = Math.floor(Math.max(0, totalLb));
  const weightOunces = Math.round((Math.max(0, totalLb) - weightPounds) * 16 * 1000) / 1000;
  return { weightPounds, weightOunces };
}
