/**
 * Re-apply partner operator features from org pack (Admin SDK).
 * Usage: node scripts/provision-partner-operators.mjs [orgId]
 */
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { createRequire as _ } from "module";

const require = createRequire(
  path.resolve(
    "c:/Users/zains/Desktop/Sir Arhsad Iqbal/PSF StockFlow/PSF-StockFlow-main/package.json"
  )
);
const admin = require("firebase-admin");

function loadEnv() {
  const p =
    "c:/Users/zains/Desktop/Sir Arhsad Iqbal/PSF StockFlow/PSF-StockFlow-main/.env.local";
  const text = fs.readFileSync(p, "utf8");
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i < 0) continue;
    let v = line.slice(i + 1).trim();
    if (
      (v.startsWith('"') && v.endsWith('"')) ||
      (v.startsWith("'") && v.endsWith("'"))
    )
      v = v.slice(1, -1);
    out[line.slice(0, i).trim()] = v;
  }
  return out;
}

const env = loadEnv();
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "psf-stockflow",
      clientEmail: env.FIREBASE_ADMIN_CLIENT_EMAIL,
      privateKey: String(env.FIREBASE_ADMIN_PRIVATE_KEY || "").replace(/\\n/g, "\n"),
    }),
  });
}
const db = admin.firestore();

// Only seed Users when pack is empty — never force Dashboard/Notifications.
const CORE = ["manage_users"];

const OPS = [
  "ops_dashboard",
  "ops_receive",
  "ops_putaway",
  "ops_move",
  "ops_pick",
  "ops_pack",
  "ops_count",
  "ops_returns",
  "ops_supervisor",
  "ops_view_expected_inbound",
];

const ADMIN = [
  "admin_dashboard",
  "manage_users",
  "manage_notifications",
  "manage_inventory_admin",
  "manage_product_returns",
  "manage_dispose_requests",
  "manage_invoices",
  "manage_pricing",
  "manage_documents",
  "manage_labels",
  "manage_quotes",
  "manage_shopify_orders",
  "manage_ebay_orders",
  "manage_tiktok_orders",
  "manage_etsy_orders",
  "manage_amazon_orders",
  "manage_woocommerce_orders",
  "manage_shipstation_orders",
  "manage_veeqo_orders",
];

function unique(a) {
  return [...new Set(a)];
}

function expandImplied(features) {
  const out = new Set(features || []);
  const platforms = [
    ["integration_shopify", "view_shopify_orders", "manage_shopify_orders"],
    ["integration_ebay", "view_ebay_orders", "manage_ebay_orders"],
    ["integration_amazon", "view_amazon_orders", "manage_amazon_orders"],
    ["integration_tiktok", "view_tiktok_orders", "manage_tiktok_orders"],
    ["integration_etsy", "view_etsy_orders", "manage_etsy_orders"],
    ["integration_woocommerce", "view_woocommerce_orders", "manage_woocommerce_orders"],
    ["integration_shipstation", "view_shipstation_orders", "manage_shipstation_orders"],
    ["integration_veeqo", "view_veeqo_orders", "manage_veeqo_orders"],
  ];
  let anyInt = false;
  for (const [a, b, c] of platforms) {
    if (out.has(a) || out.has(b) || out.has(c)) {
      anyInt = true;
      out.add(a);
      out.add(b);
      out.add(c);
    }
  }
  if (anyInt || out.has("integrations")) out.add("integrations");
  if (out.has("buy_labels") || out.has("upload_labels") || out.has("track_shipment")) {
    out.add("manage_labels");
  }
  if (out.has("view_inventory") || out.has("create_shipment") || out.has("shipped_orders")) {
    out.add("manage_inventory_admin");
  }
  if (out.has("view_invoices") || out.has("my_pricing")) {
    out.add("manage_invoices");
    out.add("manage_pricing");
  }
  if (out.has("client_documents")) out.add("manage_documents");
  if (out.has("request_product_returns")) out.add("manage_product_returns");
  if (out.has("disposed_inventory")) out.add("manage_dispose_requests");
  return unique([...out]);
}

/** Match getPartnerOperatorFeaturesForPack + ensure ops/integrations/affiliate from pack. */
function operatorFeatures(pack) {
  const allowed = new Set(expandImplied(pack?.allowedFeatures || []));
  const out = new Set();
  if (allowed.size === 0) for (const f of CORE) out.add(f);
  for (const f of ADMIN) if (allowed.has(f)) out.add(f);
  if (allowed.has("view_inventory") || allowed.has("create_shipment") || allowed.has("shipped_orders")) {
    out.add("manage_inventory_admin");
  }
  if (allowed.has("view_invoices") || allowed.has("my_pricing")) {
    out.add("manage_invoices");
    out.add("manage_pricing");
  }
  if (allowed.has("client_documents")) out.add("manage_documents");
  if (allowed.has("request_product_returns")) out.add("manage_product_returns");
  if (allowed.has("disposed_inventory")) out.add("manage_dispose_requests");
  if (allowed.has("buy_labels") || allowed.has("upload_labels") || allowed.has("track_shipment")) {
    out.add("manage_labels");
    if (allowed.has("buy_labels")) out.add("buy_labels");
    if (allowed.has("upload_labels")) out.add("upload_labels");
  }
  if (allowed.has("manage_quotes")) out.add("manage_quotes");
  if (allowed.has("integrations")) out.add("integrations");
  if (allowed.has("lexi_assistant")) out.add("lexi_assistant");
  if (allowed.has("affiliate_dashboard")) out.add("affiliate_dashboard");
  for (const f of [
    "integration_shopify",
    "integration_ebay",
    "integration_amazon",
    "integration_tiktok",
    "integration_etsy",
    "integration_woocommerce",
    "integration_shipstation",
    "integration_veeqo",
    "view_shopify_orders",
    "view_ebay_orders",
    "view_amazon_orders",
    "view_tiktok_orders",
    "view_etsy_orders",
    "view_woocommerce_orders",
    "view_shipstation_orders",
    "view_veeqo_orders",
    "manage_shopify_orders",
    "manage_ebay_orders",
    "manage_amazon_orders",
    "manage_tiktok_orders",
    "manage_etsy_orders",
    "manage_woocommerce_orders",
    "manage_shipstation_orders",
    "manage_veeqo_orders",
  ]) {
    if (allowed.has(f)) out.add(f);
  }
  if (pack?.warehouseOpsEnabled !== false) {
    for (const f of OPS) if (allowed.has(f)) out.add(f);
  }
  for (const f of [
    "csv_import_product_returns",
    "csv_import_dispose",
    "csv_import_buy_labels",
    "csv_import_inbound",
    "csv_import_outbound",
  ]) {
    if (allowed.has(f)) out.add(f);
  }
  return unique([...out]);
}

async function main() {
  const orgId = process.argv[2] || "transportpro";
  const orgSnap = await db.collection("organizations").doc(orgId).get();
  if (!orgSnap.exists) throw new Error("org not found: " + orgId);
  const org = orgSnap.data();
  const pack = org.featurePack || { allowedFeatures: [], warehouseOpsEnabled: true };
  const allowedExpanded = expandImplied(pack.allowedFeatures || []);
  const features = operatorFeatures(pack);
  const ceiling = unique([...allowedExpanded, ...features]);

  console.log(
    JSON.stringify(
      {
        orgId,
        warehouseOpsEnabled: pack.warehouseOpsEnabled,
        packCount: (pack.allowedFeatures || []).length,
        operatorFeatureCount: features.length,
        features,
      },
      null,
      2
    )
  );

  const snap = await db.collection("users").where("organizationId", "==", orgId).limit(500).get();
  let updated = 0;
  const before = [];
  for (const doc of snap.docs) {
    const data = doc.data() || {};
    const role = String(data.organizationRole || "");
    if (!["org_owner", "org_admin", "org_staff"].includes(role)) continue;
    before.push({
      uid: doc.id,
      email: data.email,
      beforeCount: Array.isArray(data.features) ? data.features.length : 0,
    });
    await doc.ref.set(
      {
        features,
        organizationAllowedFeatures: ceiling,
        organizationWarehouseOpsEnabled:
          pack.warehouseOpsEnabled === false ? false : true,
        accountActivatedAt: data.accountActivatedAt || admin.firestore.FieldValue.serverTimestamp(),
        onboardingProfileCompletedAt:
          data.onboardingProfileCompletedAt || admin.firestore.FieldValue.serverTimestamp(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    updated += 1;
  }
  console.log(JSON.stringify({ updated, before, afterCount: features.length }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
