import type { UserFeature } from "@/types";

/**
 * Path → admin feature for partner/sub-admin gates.
 * Longer / more specific paths first where prefixes matter.
 */
const ADMIN_PATH_FEATURE_MAP: {
  path: string;
  feature: UserFeature;
  exact?: boolean;
  anyOf?: readonly UserFeature[];
}[] = [
  { path: "/admin/dashboard/inventory-management", feature: "manage_inventory_admin", exact: true },
  { path: "/admin/dashboard/warehouses", feature: "manage_inventory_admin", exact: true },
  { path: "/admin/dashboard/internal-move", feature: "manage_inventory_admin", exact: true },
  { path: "/admin/dashboard/cycle-count-reports", feature: "manage_inventory_admin", exact: true },
  { path: "/admin/dashboard/warehouse-allocate", feature: "manage_inventory_admin", exact: true },
  { path: "/admin/dashboard/notifications", feature: "manage_notifications", exact: true },
  { path: "/admin/dashboard/buy-labels", feature: "manage_labels", exact: true },
  { path: "/admin/dashboard/product-returns", feature: "manage_product_returns", exact: true },
  { path: "/admin/dashboard/dispose-requests", feature: "manage_dispose_requests", exact: true },
  { path: "/admin/dashboard/invoices", feature: "manage_invoices", exact: true },
  { path: "/admin/dashboard/pricing", feature: "manage_pricing", exact: true },
  { path: "/admin/dashboard/documents", feature: "manage_documents", exact: true },
  { path: "/admin/dashboard/training-videos", feature: "admin_dashboard", exact: true },
  { path: "/admin/dashboard/users", feature: "manage_users", exact: true },
  {
    path: "/admin/dashboard/inbound-tracker",
    feature: "manage_inbound_tracker",
    exact: true,
    anyOf: ["manage_inbound_tracker", "manage_inventory_admin"],
  },
  {
    path: "/admin/dashboard/outbound-tracker",
    feature: "manage_outbound_tracker",
    exact: true,
    anyOf: ["manage_outbound_tracker", "manage_inventory_admin"],
  },
  {
    path: "/admin/dashboard/affiliate-management",
    feature: "manage_affiliate",
    exact: true,
    anyOf: ["manage_affiliate", "manage_users"],
  },
  { path: "/admin/dashboard/reports", feature: "admin_dashboard", exact: true },
  { path: "/admin/dashboard/quotes", feature: "manage_quotes", exact: true },
  { path: "/admin/dashboard/shopify-orders", feature: "manage_shopify_orders", exact: true },
  { path: "/admin/dashboard/tiktok-orders", feature: "manage_tiktok_orders", exact: true },
  { path: "/admin/dashboard/etsy-orders", feature: "manage_etsy_orders", exact: true },
  { path: "/admin/dashboard/amazon-orders", feature: "manage_amazon_orders", exact: true },
  { path: "/admin/dashboard/ebay-orders", feature: "manage_ebay_orders", exact: true },
  { path: "/admin/dashboard/shipstation-orders", feature: "manage_shipstation_orders", exact: true },
  { path: "/admin/dashboard/veeqo-orders", feature: "manage_veeqo_orders", exact: true },
  { path: "/admin/dashboard/woocommerce-orders", feature: "manage_woocommerce_orders", exact: true },
  {
    path: "/admin/dashboard/integrations",
    feature: "integrations",
    exact: false,
    anyOf: [
      "integrations",
      "manage_shopify_orders",
      "manage_ebay_orders",
      "manage_shipstation_orders",
      "manage_veeqo_orders",
      "manage_woocommerce_orders",
      "manage_tiktok_orders",
      "manage_etsy_orders",
      "manage_amazon_orders",
    ],
  },
  // Organization settings stays available to partners (Stripe/SMTP) — no gate.
  { path: "/admin/dashboard", feature: "admin_dashboard", exact: true },
];

export type AdminPathFeatureRequirement = {
  feature: UserFeature;
  anyOf?: readonly UserFeature[];
};

/** Required admin feature(s) for a path, or null if ungated. */
export function getRequiredFeatureForAdminPath(
  pathname: string | null
): AdminPathFeatureRequirement | null {
  if (!pathname) return null;
  const path = pathname.replace(/\/$/, "") || "/";

  // Partner org settings / platform-only routes: no pack overlay.
  if (
    path === "/admin/dashboard/organization-settings" ||
    path.startsWith("/admin/dashboard/organization-settings/")
  ) {
    return null;
  }

  const exact = ADMIN_PATH_FEATURE_MAP.find((e) => e.exact !== false && e.path === path);
  if (exact) {
    return { feature: exact.feature, anyOf: exact.anyOf };
  }

  const prefixes = ADMIN_PATH_FEATURE_MAP.filter((e) => e.exact === false).sort(
    (a, b) => b.path.length - a.path.length
  );
  const prefix = prefixes.find((e) => path === e.path || path.startsWith(`${e.path}/`));
  if (prefix) {
    return { feature: prefix.feature, anyOf: prefix.anyOf };
  }

  return null;
}
