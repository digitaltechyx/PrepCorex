import type { UserRole, UserFeature } from "@/types";

export const ROLE_DEFINITIONS: {
  value: UserRole;
  label: string;
  description: string;
  dashboardAccess: string;
}[] = [
  {
    value: "admin",
    label: "Super Admin",
    description: "Full system access. Manages roles, permissions, and all modules.",
    dashboardAccess: "Full access to all admin and client modules.",
  },
  {
    value: "user",
    label: "Client / User",
    description: "Standard client with access to their own dashboard and data.",
    dashboardAccess: "Client dashboard: inventory, shipments, invoices, and granted features.",
  },
  {
    value: "commission_agent",
    label: "Commission Agent",
    description: "Affiliate with referral code, clients, and commissions.",
    dashboardAccess: "Affiliate dashboard with referral code, clients, and commissions.",
  },
  {
    value: "sub_admin",
    label: "Sub Admin",
    description: "Limited admin with only explicitly granted admin features.",
    dashboardAccess: "Admin dashboard with only the features granted below.",
  },
  {
    value: "warehouse_operator",
    label: "Warehouse Operator",
    description: "Floor staff — receiving, putaway, and scans via Warehouse Ops app.",
    dashboardAccess: "/warehouse-ops (features and assigned warehouses set by admin).",
  },
];

export { OPS_FEATURES_CONFIG, OPS_FEATURE_PRESETS } from "@/lib/warehouse-ops-permissions";
export { CSV_IMPORT_FEATURES_CONFIG } from "@/lib/csv-import-permissions";
export { INTEGRATION_FEATURES_CONFIG } from "@/lib/integration-permissions";

export const CLIENT_FEATURES_CONFIG: { value: UserFeature; label: string; description: string }[] = [
  { value: "view_dashboard", label: "Dashboard", description: "Access to client dashboard overview" },
  { value: "view_inventory", label: "Inventory", description: "View and manage inventory" },
  { value: "shipped_orders", label: "Shipped Orders", description: "View shipped orders" },
  { value: "create_shipment", label: "Outbound Shipment", description: "Create outbound shipments with labels" },
  { value: "buy_labels", label: "Buy Labels", description: "Access to purchase labels" },
  { value: "upload_labels", label: "Upload Labels", description: "Upload shipping labels" },
  { value: "request_product_returns", label: "Product Returns", description: "Request and view product returns" },
  { value: "track_shipment", label: "Track Shipment", description: "Track shipment status" },
  { value: "view_invoices", label: "View Invoices", description: "View and manage invoices" },
  { value: "view_reports", label: "Reports", description: "View account reports, inventory snapshot, invoices, and label savings" },
  { value: "my_pricing", label: "My Pricing", description: "View my pricing" },
  { value: "restock_summary", label: "Restock Summary", description: "View restock history" },
  { value: "modification_logs", label: "Modification Logs", description: "View edit history" },
  { value: "delete_logs", label: "Delete Logs", description: "View deletion history" },
  { value: "disposed_inventory", label: "Disposed Inventory", description: "View disposed items and recycle bin" },
  { value: "quarantine_inventory", label: "Quarantine", description: "Request quarantine, release, or dispose of stock and view quarantined qty" },
  { value: "client_documents", label: "Documents", description: "Access to document requests" },
  { value: "team_access", label: "Team access", description: "Create limited team logins. Off by default — enable only for selected clients." },
  { value: "affiliate_dashboard", label: "Affiliate Dashboard", description: "Access affiliate/commission dashboard" },
  { value: "integrations", label: "Integrations", description: "Client Integrations hub (connect stores)" },
  { value: "view_shopify_orders", label: "Shopify Orders", description: "Client Shopify orders page" },
  { value: "view_ebay_orders", label: "eBay Orders", description: "Client eBay orders page" },
  { value: "view_tiktok_orders", label: "TikTok Shop Orders", description: "Client TikTok Shop orders page" },
  { value: "view_etsy_orders", label: "Etsy Orders", description: "Client Etsy orders page" },
  { value: "view_amazon_orders", label: "Amazon Orders", description: "Client Amazon orders page" },
  { value: "view_shipstation_orders", label: "ShipStation Orders", description: "Client ShipStation orders page" },
  { value: "view_veeqo_orders", label: "Veeqo Orders", description: "Client Veeqo orders page" },
  { value: "view_woocommerce_orders", label: "WooCommerce Orders", description: "Client WooCommerce orders page" },
];

export const ADMIN_FEATURES_CONFIG: { value: UserFeature; label: string; description: string }[] = [
  {
    value: "admin_dashboard",
    label: "Admin Dashboard + Reports",
    description: "Admin home, Reports, and related overview menus",
  },
  {
    value: "manage_users",
    label: "Users",
    description: "Users list, approve/edit clients",
  },
  {
    value: "manage_affiliate",
    label: "Affiliate Management",
    description: "Affiliate agents, onboarding, referrals, and commission tabs",
  },
  {
    value: "manage_inbound_tracker",
    label: "Inbound Tracker",
    description: "Partner inbound parcel tracker",
  },
  {
    value: "manage_outbound_tracker",
    label: "Outbound Tracker",
    description: "Partner outbound parcel tracker",
  },
  {
    value: "manage_notifications",
    label: "Notifications",
    description: "Admin notifications and pending requests",
  },
  {
    value: "manage_inventory_admin",
    label: "Inventory + Warehouses / Move / Cycle Count / Allocate",
    description:
      "Inventory Management, Warehouses, Internal Move, Cycle Count Reports, Allocate & Search",
  },
  {
    value: "manage_product_returns",
    label: "Product Returns (admin)",
    description: "Admin product returns workflow",
  },
  {
    value: "manage_dispose_requests",
    label: "Dispose Inventory (admin)",
    description: "Admin dispose requests",
  },
  {
    value: "manage_invoices",
    label: "Invoices (admin)",
    description: "Admin invoice management",
  },
  {
    value: "manage_pricing",
    label: "Pricing Tariff",
    description: "Admin pricing / tariff management",
  },
  {
    value: "manage_documents",
    label: "Documents (admin)",
    description: "Admin document requests",
  },
  {
    value: "manage_labels",
    label: "Buy Labels (admin)",
    description: "Admin Buy Labels / label management",
  },
  {
    value: "manage_quotes",
    label: "Quote Management",
    description: "Access to quote management",
  },
  {
    value: "manage_shopify_orders",
    label: "Shopify Orders (admin / Integration)",
    description: "Admin Shopify orders + Integration hub",
  },
  {
    value: "manage_ebay_orders",
    label: "eBay Orders (admin / Integration)",
    description: "Admin eBay orders + Integration hub",
  },
  {
    value: "manage_tiktok_orders",
    label: "TikTok Shop Orders (admin / Integration)",
    description: "Admin TikTok Shop orders + Integration hub",
  },
  {
    value: "manage_etsy_orders",
    label: "Etsy Orders (admin / Integration)",
    description: "Admin Etsy orders + Integration hub",
  },
  {
    value: "manage_amazon_orders",
    label: "Amazon Orders (admin / Integration)",
    description: "Admin Amazon orders + Integration hub",
  },
  {
    value: "manage_shipstation_orders",
    label: "ShipStation Orders (admin / Integration)",
    description: "Admin ShipStation orders + Integration hub",
  },
  {
    value: "manage_veeqo_orders",
    label: "Veeqo Orders (admin / Integration)",
    description: "Admin Veeqo orders + Integration hub",
  },
  {
    value: "manage_woocommerce_orders",
    label: "WooCommerce Orders (admin / Integration)",
    description: "Admin WooCommerce orders + Integration hub",
  },
];
