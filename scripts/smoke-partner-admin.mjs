/**
 * Smoke-check white-label partner admin readiness (Admin SDK, no browser login).
 * Usage: node scripts/smoke-partner-admin.mjs
 */
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const require = createRequire(
  path.resolve(
    "c:/Users/zains/Desktop/Sir Arhsad Iqbal/PSF StockFlow/PSF-StockFlow-main/package.json"
  )
);
const admin = require("firebase-admin");

const ENV_CANDIDATES = [
  path.resolve("c:/Users/zains/Desktop/Sir Arhsad Iqbal/PSF StockFlow/PSF-StockFlow-main/.env.local"),
  path.resolve(".env.local"),
];

function loadEnv() {
  for (const p of ENV_CANDIDATES) {
    if (!fs.existsSync(p)) continue;
    const text = fs.readFileSync(p, "utf8");
    const out = {};
    for (const line of text.split(/\r?\n/)) {
      if (!line || line.startsWith("#")) continue;
      const i = line.indexOf("=");
      if (i < 0) continue;
      const k = line.slice(0, i).trim();
      let v = line.slice(i + 1).trim();
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1);
      }
      out[k] = v;
    }
    return out;
  }
  throw new Error("No .env.local found");
}

const env = loadEnv();
const pk = String(env.FIREBASE_ADMIN_PRIVATE_KEY || "").replace(/\\n/g, "\n");
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "psf-stockflow",
      clientEmail: env.FIREBASE_ADMIN_CLIENT_EMAIL,
      privateKey: pk,
    }),
  });
}
const db = admin.firestore();

const CORE = [
  "admin_dashboard",
  "manage_users",
  "manage_notifications",
  "manage_inventory_admin",
];

function unique(arr) {
  return [...new Set(arr)];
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

function partnerOperatorFeatures(pack) {
  const allowed = new Set(expandImplied(pack?.allowedFeatures || []));
  const out = new Set(CORE);
  for (const f of allowed) out.add(f);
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
  }
  if (allowed.has("manage_quotes")) out.add("manage_quotes");
  if (allowed.has("integrations")) out.add("integrations");
  return unique([...out]);
}

async function main() {
  const orgsSnap = await db.collection("organizations").get();
  const orgs = [];
  for (const d of orgsSnap.docs) {
    const data = d.data();
    const hosts = [
      data.primaryHost,
      data.hostname,
      data.customDomain,
      data.domain,
      ...(Array.isArray(data.hosts) ? data.hosts : []),
      ...(Array.isArray(data.customDomains) ? data.customDomains : []),
    ]
      .filter(Boolean)
      .map(String);
    orgs.push({
      id: d.id,
      name: String(data.name || data.displayName || ""),
      slug: String(data.slug || ""),
      isMaster: data.isMaster === true || d.id === "prepcorex",
      hosts,
      pack: data.featurePack || null,
      allowed: data.featurePack?.allowedFeatures || [],
    });
  }

  const nonMaster = orgs.filter((o) => !o.isMaster);
  const transport = nonMaster.filter(
    (o) =>
      /transport|white|lable|label/i.test(o.name + o.slug + o.id) ||
      o.hosts.some((h) => /test\.prepservicesfba|transport/i.test(h))
  );
  const focus = transport.length ? transport : nonMaster;

  const report = { checkedAt: new Date().toISOString(), orgCount: orgs.length, focus: [] };

  for (const org of focus) {
    const expected = partnerOperatorFeatures(org.pack);
    const usersSnap = await db
      .collection("users")
      .where("organizationId", "==", org.id)
      .limit(500)
      .get();

    const members = usersSnap.docs.map((d) => {
      const u = d.data();
      return {
        uid: d.id,
        email: String(u.email || ""),
        name: String(u.name || ""),
        role: String(u.role || ""),
        organizationRole: String(u.organizationRole || ""),
        features: Array.isArray(u.features) ? u.features.map(String) : [],
        organizationAllowedFeatures: Array.isArray(u.organizationAllowedFeatures)
          ? u.organizationAllowedFeatures.map(String)
          : null,
      };
    });

    const operators = members.filter((m) =>
      ["org_owner", "org_admin", "org_staff"].includes(m.organizationRole)
    );
    const clients = members.filter((m) => !["org_owner", "org_admin", "org_staff"].includes(m.organizationRole));

    const operatorChecks = [];
    for (const op of operators) {
      const missingOnUser = expected.filter((f) => !op.features.includes(f));
      const ceiling = op.organizationAllowedFeatures;
      const missingOnCeiling = ceiling
        ? expected.filter((f) => !ceiling.includes(f))
        : ["(no organizationAllowedFeatures on user)"];

      // Count pending-ish requests across org users (sample)
      let invPending = 0;
      let shipPending = 0;
      let retPending = 0;
      const sampleUsers = [op.uid, ...clients.slice(0, 20).map((c) => c.uid)];
      for (const uid of unique(sampleUsers)) {
        const [inv, ship, ret] = await Promise.all([
          db.collection("users").doc(uid).collection("inventoryRequests").limit(50).get(),
          db.collection("users").doc(uid).collection("shipmentRequests").limit(50).get(),
          db.collection("users").doc(uid).collection("productReturns").limit(50).get(),
        ]);
        invPending += inv.docs.filter((x) =>
          /pending|pending_receive|approved/i.test(String(x.data().status || ""))
        ).length;
        shipPending += ship.docs.filter((x) =>
          /pending|partial|in_progress|approved/i.test(String(x.data().status || ""))
        ).length;
        retPending += ret.docs.filter((x) =>
          /pending|partial|approved/i.test(String(x.data().status || ""))
        ).length;
      }

      operatorChecks.push({
        uid: op.uid,
        email: op.email,
        name: op.name,
        organizationRole: op.organizationRole,
        role: op.role,
        featureCount: op.features.length,
        expectedCount: expected.length,
        missingOnUserFeatures: missingOnUser,
        missingOnCeiling,
        requestSample: { invPending, shipPending, retPending, sampledUserCount: sampleUsers.length },
        smoke: {
          hasAdminDashboard: op.features.includes("admin_dashboard"),
          hasManageUsers: op.features.includes("manage_users"),
          hasManageNotifications: op.features.includes("manage_notifications"),
          hasManageInventory: op.features.includes("manage_inventory_admin"),
          featuresSynced: missingOnUser.length === 0,
        },
      });
    }

    report.focus.push({
      orgId: org.id,
      name: org.name,
      slug: org.slug,
      hosts: org.hosts,
      packAllowedCount: org.allowed.length,
      packAllowed: org.allowed,
      expectedOperatorFeatures: expected,
      memberCount: members.length,
      operatorCount: operators.length,
      clientCount: clients.length,
      clients: clients.slice(0, 30).map((c) => ({
        uid: c.uid,
        email: c.email,
        name: c.name,
        organizationRole: c.organizationRole || "(none)",
      })),
      operators: operatorChecks,
    });
  }

  const outPath = path.resolve("scripts/smoke-partner-admin-report.json");
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  console.error(`Wrote ${outPath}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
