import type { UserFeature, UserProfile } from "@/types";

export const CLIENT_DELEGATE_FEATURES: { feature: UserFeature; label: string }[] = [
  { feature: "view_dashboard", label: "Dashboard" },
  { feature: "view_inventory", label: "Inventory" },
  { feature: "create_shipment", label: "Outbound shipment" },
  { feature: "buy_labels", label: "Buy labels" },
  { feature: "upload_labels", label: "Upload labels" },
  { feature: "shipped_orders", label: "Shipped orders" },
  { feature: "track_shipment", label: "Track shipment" },
  { feature: "view_shopify_orders", label: "Shopify orders" },
  { feature: "view_ebay_orders", label: "eBay orders" },
  { feature: "view_tiktok_orders", label: "TikTok Shop orders" },
  { feature: "view_etsy_orders", label: "Etsy orders" },
  { feature: "view_amazon_orders", label: "Amazon orders" },
  { feature: "view_shipstation_orders", label: "ShipStation orders" },
  { feature: "view_veeqo_orders", label: "Veeqo orders" },
  { feature: "view_woocommerce_orders", label: "WooCommerce orders" },
  { feature: "request_product_returns", label: "Product returns" },
  { feature: "disposed_inventory", label: "Disposed inventory" },
  { feature: "quarantine_inventory", label: "Quarantine" },
  { feature: "view_invoices", label: "Invoices" },
  { feature: "view_reports", label: "Reports" },
  { feature: "restock_summary", label: "Restock summary" },
  { feature: "modification_logs", label: "Modification logs" },
  { feature: "delete_logs", label: "Deleted logs" },
  { feature: "my_pricing", label: "My pricing" },
  { feature: "client_documents", label: "Documents" },
  { feature: "integrations", label: "Integrations" },
  { feature: "integration_shopify", label: "Shopify integration" },
  { feature: "integration_ebay", label: "eBay integration" },
  { feature: "integration_amazon", label: "Amazon integration" },
  { feature: "integration_tiktok", label: "TikTok integration" },
  { feature: "integration_etsy", label: "Etsy integration" },
  { feature: "integration_woocommerce", label: "WooCommerce integration" },
  { feature: "integration_shipstation", label: "ShipStation integration" },
  { feature: "integration_veeqo", label: "Veeqo integration" },
  { feature: "lexi_assistant", label: "LEXI assistant" },
  { feature: "csv_import_inbound", label: "CSV import inbound" },
  { feature: "csv_import_outbound", label: "CSV import outbound" },
  { feature: "csv_import_buy_labels", label: "CSV import buy labels" },
  { feature: "csv_import_dispose", label: "CSV import dispose" },
  { feature: "csv_import_product_returns", label: "CSV import product returns" },
];

const CLIENT_DELEGATE_FEATURE_SET = new Set<UserFeature>(
  CLIENT_DELEGATE_FEATURES.map((row) => row.feature)
);

export function isClientDelegateProfile(
  profile: Pick<UserProfile, "clientAccountOwnerUid" | "isClientDelegate"> | null | undefined
): boolean {
  if (!profile) return false;
  if (profile.isClientDelegate === true) return true;
  return Boolean(String(profile.clientAccountOwnerUid || "").trim());
}

export function clientAccountOwnerUidOf(
  profile: Pick<UserProfile, "uid" | "clientAccountOwnerUid"> | null | undefined,
  fallbackUid?: string | null
): string {
  const owner = String(profile?.clientAccountOwnerUid || "").trim();
  if (owner) return owner;
  return String(profile?.uid || fallbackUid || "").trim();
}

export function actorUidOf(
  profile: Pick<UserProfile, "uid" | "actorUid"> | null | undefined,
  authUid?: string | null
): string {
  return String(profile?.actorUid || authUid || profile?.uid || "").trim();
}

export function grantableClientDelegateFeatures(
  owner: UserProfile | null | undefined,
  ownerHasFeature: (owner: UserProfile, feature: UserFeature) => boolean
): UserFeature[] {
  if (!owner) return [];
  return CLIENT_DELEGATE_FEATURES.map((row) => row.feature).filter((feature) =>
    ownerHasFeature(owner, feature)
  );
}

export function sanitizeDelegateFeatures(
  requested: unknown,
  owner: UserProfile | null | undefined,
  ownerHasFeature: (owner: UserProfile, feature: UserFeature) => boolean
): UserFeature[] {
  const allowed = new Set(grantableClientDelegateFeatures(owner, ownerHasFeature));
  const list = Array.isArray(requested) ? requested : [];
  const unique: UserFeature[] = [];
  for (const raw of list) {
    const feature = String(raw || "").trim() as UserFeature;
    if (!CLIENT_DELEGATE_FEATURE_SET.has(feature) || !allowed.has(feature)) continue;
    if (!unique.includes(feature)) unique.push(feature);
  }
  return unique;
}

export function normalizeTeamAccessLimit(value: unknown): number | null {
  if (value == null || value === "") return null;
  const limit = Math.floor(Number(value));
  if (!Number.isFinite(limit) || limit <= 0) return null;
  return Math.min(limit, 50);
}

export function isActiveDelegateDoc(data: Record<string, unknown> | null | undefined): boolean {
  if (!data) return false;
  const owner = String(data.clientAccountOwnerUid || "").trim();
  if (!owner) return false;
  const status = String(data.status || "approved");
  return status !== "deleted" && status !== "disabled";
}
