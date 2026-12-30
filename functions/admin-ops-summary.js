/**
 * Admin work summary at 6:00, 12:00, and 16:00 America/New_York.
 * Reads Notifications Pending-tab rows and marketplace orders created in that window.
 * Do not change this to hourly / every-minute, and do not scan full request or order history.
 */

const TZ = "America/New_York";
const COLLECTION = "adminOpsSummaries";
const DEFAULT_TO = "info@prepservicesfba.com";

const TYPE_ORDER = [
  { key: "inbound", label: "Inbound requests" },
  { key: "outbound", label: "Outbound requests" },
  { key: "return", label: "Return requests" },
  { key: "dispose", label: "Dispose requests" },
  { key: "delete", label: "Delete requests" },
  { key: "quarantine", label: "Quarantine requests" },
  { key: "label_refund", label: "Label refund requests" },
  { key: "label_wallet", label: "Label wallet top-ups" },
  { key: "label_api_fee", label: "Label API fee payments" },
  { key: "document", label: "Document requests" },
  { key: "shopify", label: "Shopify orders" },
  { key: "ebay", label: "eBay orders" },
  { key: "amazon", label: "Amazon orders" },
  { key: "shipstation", label: "ShipStation orders" },
  { key: "veeqo", label: "Veeqo orders" },
  { key: "woocommerce", label: "WooCommerce orders" },
  { key: "etsy", label: "Etsy orders" },
];

const MARKETPLACES = [
  {
    key: "shopify",
    badge: "Shopify",
    orders: "shopifyOrders",
    connections: "shopifyConnections",
    dateFields: ["created_at", "createdAt"],
    accountFields: ["shopName", "shop"],
  },
  {
    key: "ebay",
    badge: "eBay",
    orders: "ebayOrders",
    connections: "ebayConnections",
    dateFields: ["creationDate", "createdAt"],
    accountFields: ["username", "storeName", "ebayUsername"],
  },
  {
    key: "amazon",
    badge: "Amazon",
    orders: "amazonOrders",
    connections: "amazonConnections",
    dateFields: ["createdAt", "created_at"],
    accountFields: ["storeName"],
  },
  {
    key: "shipstation",
    badge: "ShipStation",
    orders: "shipstationOrders",
    connections: "shipstationConnections",
    dateFields: ["orderDate", "createDate"],
    accountFields: ["storeName", "storeId"],
  },
  {
    key: "veeqo",
    badge: "Veeqo",
    orders: "veeqoOrders",
    connections: "veeqoConnections",
    dateFields: ["orderDate", "createDate"],
    accountFields: ["storeName", "companyName"],
  },
  {
    key: "woocommerce",
    badge: "WooCommerce",
    orders: "woocommerceOrders",
    connections: "woocommerceConnections",
    dateFields: ["dateCreated", "createdAt"],
    accountFields: ["storeUrl", "storeName"],
  },
  {
    key: "etsy",
    badge: "Etsy",
    orders: "etsyOrders",
    connections: "etsyConnections",
    dateFields: ["createdAt", "created_timestamp", "createTimestamp"],
    accountFields: ["shopName", "shopId"],
  },
];

const { fetchHostingerEmailsInWindow } = require("./hostinger-inbox");
const { collectSummaryInvoices, markSummaryInvoicesCounted } = require("./admin-ops-summary-invoices");

const PENDING_STATUSES = ["pending", "Pending"];
const OUTBOUND_PENDING_STATUSES = ["pending", "Pending", "awaiting_label_upload", "Awaiting Label Upload"];
const INVENTORY_PENDING_STATUSES = [
  "pending",
  "Pending",
  "pending_approval",
  "Pending Approval",
  "pending approval",
];
const BATCH_PENDING_STATUSES = ["pending", "Pending", "partial", "Partial"];

function pad2(n) {
  return String(n).padStart(2, "0");
}

function njParts(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") % 24,
  };
}

function addCalendarDays(year, month, day, delta) {
  const utc = new Date(Date.UTC(year, month - 1, day + delta));
  return {
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth() + 1,
    day: utc.getUTCDate(),
  };
}

function njWallTimeToUtcMs(year, month, day, hour) {
  let utc = Date.UTC(year, month - 1, day, hour, 0, 0, 0);
  for (let i = 0; i < 3; i += 1) {
    const parts = njParts(new Date(utc));
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, 0, 0, 0);
    const desired = Date.UTC(year, month - 1, day, hour, 0, 0, 0);
    utc += desired - asUtc;
  }
  return utc;
}

function formatDayLabel(year, month, day) {
  const ms = njWallTimeToUtcMs(year, month, day, 12);
  return new Date(ms).toLocaleDateString("en-US", {
    timeZone: TZ,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function formatClock(hour) {
  if (hour === 12) return "12:00 PM";
  if (hour > 12) return `${hour - 12}:00 PM`;
  return `${hour}:00 AM`;
}

function currentSlot(now = new Date()) {
  const parts = njParts(now);
  let year = parts.year;
  let month = parts.month;
  let day = parts.day;
  let hour = 16;
  if (parts.hour >= 16) hour = 16;
  else if (parts.hour >= 12) hour = 12;
  else if (parts.hour >= 6) hour = 6;
  else {
    const prev = addCalendarDays(year, month, day, -1);
    year = prev.year;
    month = prev.month;
    day = prev.day;
    hour = 16;
  }
  const dayKey = `${year}-${pad2(month)}-${pad2(day)}`;
  return {
    slotId: `${dayKey}_${pad2(hour)}`,
    dayKey,
    hour,
    year,
    month,
    day,
  };
}

function windowForSlot(slot) {
  if (slot.hour === 6) {
    const prev = addCalendarDays(slot.year, slot.month, slot.day, -1);
    return {
      startMs: njWallTimeToUtcMs(prev.year, prev.month, prev.day, 16),
      endMs: njWallTimeToUtcMs(slot.year, slot.month, slot.day, 6),
      windowLabel: "4:00 PM previous day – 6:00 AM",
    };
  }
  if (slot.hour === 12) {
    return {
      startMs: njWallTimeToUtcMs(slot.year, slot.month, slot.day, 6),
      endMs: njWallTimeToUtcMs(slot.year, slot.month, slot.day, 12),
      windowLabel: "6:00 AM – 12:00 PM",
    };
  }
  return {
    startMs: njWallTimeToUtcMs(slot.year, slot.month, slot.day, 12),
    endMs: njWallTimeToUtcMs(slot.year, slot.month, slot.day, 16),
    windowLabel: "12:00 PM – 4:00 PM",
  };
}

function toMs(value) {
  if (!value) return 0;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const t = new Date(value).getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  if (value instanceof Date) return value.getTime();
  if (typeof value === "object") {
    if (typeof value.toMillis === "function") return value.toMillis();
    if (typeof value.seconds === "number") return value.seconds * 1000;
  }
  return 0;
}

function requestTime(data, fields) {
  for (const field of fields) {
    const value = data[field];
    if (typeof value === "number" && value > 0 && value < 1e12) {
      return value * 1000;
    }
    const ms = toMs(value);
    if (ms > 0) return ms;
  }
  return 0;
}

function firstString(data, fields) {
  for (const field of fields) {
    const value = String(data[field] ?? "").trim();
    if (value) return value;
  }
  return "";
}

function ymdFromMs(ms) {
  const parts = njParts(new Date(ms));
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

function shiftYmd(ymd, deltaDays) {
  const [year, month, day] = ymd.split("-").map(Number);
  const next = addCalendarDays(year, month, day, deltaDays);
  return `${next.year}-${pad2(next.month)}-${pad2(next.day)}`;
}

function dateQueryBounds(startMs, endMs) {
  return {
    lower: shiftYmd(ymdFromMs(startMs), -1),
    upper: shiftYmd(ymdFromMs(Math.max(endMs - 1, startMs)), 1),
  };
}

function isCancelledMarketplaceOrder(key, data) {
  if (data.cancelledAt || data.cancelled_at) return true;
  const financial = String(data.financialStatus || data.financial_status || "")
    .trim()
    .toLowerCase();
  if (financial === "refunded" || financial === "voided" || financial === "cancelled" || financial === "canceled") {
    return true;
  }
  const status = String(data.orderStatus || data.status || "")
    .trim()
    .toLowerCase();
  return status === "cancelled" || status === "canceled" || status === "refunded";
}

async function loadUserOrdersInDateSlice(db, uid, spec, bounds) {
  const col = db.collection("users").doc(uid).collection(spec.orders);
  for (const field of spec.dateFields) {
    try {
      const snap = await col.where(field, ">=", bounds.lower).where(field, "<", bounds.upper).get();
      if (!snap.empty || field === spec.dateFields[spec.dateFields.length - 1]) {
        return snap.docs;
      }
    } catch (err) {
      console.error(
        `[admin-ops-summary] marketplace date query failed for ${spec.orders}.${field}:`,
        err?.message || err
      );
    }
  }
  return [];
}

async function collectMarketplaceHits(db, startMs, endMs) {
  const hits = [];
  const bounds = dateQueryBounds(startMs, endMs);

  for (const spec of MARKETPLACES) {
    let connSnap;
    try {
      connSnap = await db.collectionGroup(spec.connections).get();
    } catch (err) {
      console.error(`[admin-ops-summary] connection query failed for ${spec.connections}:`, err?.message || err);
      continue;
    }

    const owners = new Map();
    for (const doc of connSnap.docs) {
      const uid = uidFromPath(doc.ref.path);
      if (!uid) continue;
      const data = doc.data() || {};
      const account = firstString(data, spec.accountFields) || spec.badge;
      if (!owners.has(uid)) owners.set(uid, new Map());
      owners.get(uid).set(doc.id, account);
    }

    for (const [uid, accounts] of owners.entries()) {
      const docs = await loadUserOrdersInDateSlice(db, uid, spec, bounds);
      for (const doc of docs) {
        const data = doc.data() || {};
        if (isCancelledMarketplaceOrder(spec.key, data)) continue;
        const atMs = requestTime(data, spec.dateFields);
        if (!atMs || atMs < startMs || atMs >= endMs) continue;
        hits.push({
          typeKey: spec.key,
          userId: uid,
          atMs,
          accountName:
            firstString(data, spec.accountFields) ||
            accounts.get(String(data.connectionId || "").trim()) ||
            spec.badge,
          marketplace: spec.badge,
        });
      }
    }
  }

  return hits;
}

function uidFromPath(path) {
  const parts = String(path || "").split("/");
  return parts[0] === "users" ? parts[1] || "" : "";
}

function normStatus(status) {
  return String(status || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function isClientUser(data) {
  if (!data) return false;
  if (String(data.status || "").toLowerCase() === "deleted") return false;
  const role = String(data.role || "").toLowerCase();
  return role !== "admin" && role !== "sub_admin";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function summaryEmailTo() {
  return String(process.env.ADMIN_OPS_SUMMARY_EMAIL || process.env.ADMIN_REQUEST_NOTIFY_EMAIL || "")
    .trim() || DEFAULT_TO;
}

async function pendingGroup(db, name, statuses) {
  try {
    const snap = await db.collectionGroup(name).where("status", "in", statuses).get();
    return snap.docs.map((d) => ({
      path: d.ref.path,
      data: d.data() || {},
    }));
  } catch (err) {
    console.error(`[admin-ops-summary] pending query failed for ${name}:`, err?.message || err);
    return [];
  }
}

async function pendingTopLevel(db, name, statuses) {
  try {
    const snap = await db.collection(name).where("status", "in", statuses).get();
    return snap.docs.map((d) => ({
      path: d.ref.path,
      data: d.data() || {},
    }));
  } catch (err) {
    console.error(`[admin-ops-summary] pending query failed for ${name}:`, err?.message || err);
    return [];
  }
}

async function collectPendingHits(db, startMs, endMs) {
  const [
    inventoryRequests,
    inboundBatches,
    shipmentRequests,
    productReturns,
    disposeBatches,
    disposeRequests,
    deleteRequests,
    quarantineRequests,
    labelRefunds,
    labelWallets,
    labelApiFees,
    documentRequests,
  ] = await Promise.all([
    pendingGroup(db, "inventoryRequests", INVENTORY_PENDING_STATUSES),
    pendingGroup(db, "inboundBatches", ["pending", "Pending", "partial", "Partial"]),
    pendingGroup(db, "shipmentRequests", OUTBOUND_PENDING_STATUSES),
    pendingGroup(db, "productReturns", PENDING_STATUSES),
    pendingGroup(db, "disposeBatches", BATCH_PENDING_STATUSES),
    pendingGroup(db, "disposeRequests", PENDING_STATUSES),
    pendingGroup(db, "deleteRequests", PENDING_STATUSES),
    pendingTopLevel(db, "quarantineRequests", PENDING_STATUSES),
    pendingGroup(db, "labelRefundRequests", PENDING_STATUSES),
    pendingGroup(db, "labelWalletTopupRequests", PENDING_STATUSES),
    pendingGroup(db, "labelApiFeePaymentRequests", PENDING_STATUSES),
    pendingGroup(db, "documentRequests", PENDING_STATUSES),
  ]);

  const hits = [];
  const push = (typeKey, userId, atMs) => {
    if (!userId || atMs < startMs || atMs >= endMs) return;
    hits.push({ typeKey, userId, atMs });
  };

  const countedInboundBatchIds = new Set();
  for (const row of inboundBatches) {
    const status = normStatus(row.data.status);
    if (status !== "pending" && status !== "partial") continue;
    const batchId = String(row.path.split("/").pop() || "").trim();
    const before = hits.length;
    push("inbound", uidFromPath(row.path), requestTime(row.data, ["requestedAt", "createdAt", "addDate"]));
    if (batchId && hits.length > before) countedInboundBatchIds.add(batchId);
  }
  for (const row of inventoryRequests) {
    if (!["pending", "pending_approval"].includes(normStatus(row.data.status))) continue;
    const batchId = String(row.data.batchId || "").trim();
    if (batchId && countedInboundBatchIds.has(batchId)) continue;
    push("inbound", uidFromPath(row.path), requestTime(row.data, ["requestedAt", "addDate", "createdAt"]));
  }
  for (const row of shipmentRequests) {
    const status = normStatus(row.data.status);
    if (status !== "pending" && status !== "awaiting_label_upload") continue;
    push("outbound", uidFromPath(row.path), requestTime(row.data, ["requestedAt", "date", "createdAt"]));
  }
  for (const row of productReturns) {
    if (normStatus(row.data.status) !== "pending") continue;
    push("return", uidFromPath(row.path), requestTime(row.data, ["createdAt", "requestedAt", "updatedAt"]));
  }
  for (const row of disposeBatches) {
    const status = normStatus(row.data.status);
    if (status !== "pending" && status !== "partial") continue;
    push("dispose", uidFromPath(row.path), requestTime(row.data, ["requestedAt", "createdAt"]));
  }
  for (const row of disposeRequests) {
    if (String(row.data.batchId || "").trim()) continue;
    if (normStatus(row.data.status) !== "pending") continue;
    push("dispose", uidFromPath(row.path), requestTime(row.data, ["requestedAt", "createdAt"]));
  }
  for (const row of deleteRequests) {
    if (normStatus(row.data.status) !== "pending") continue;
    push("delete", uidFromPath(row.path), requestTime(row.data, ["requestedAt", "createdAt"]));
  }
  for (const row of quarantineRequests) {
    if (normStatus(row.data.status) !== "pending") continue;
    push(
      "quarantine",
      String(row.data.userId || "").trim(),
      requestTime(row.data, ["requestedAt", "createdAt"])
    );
  }
  for (const row of labelRefunds) {
    if (normStatus(row.data.status) !== "pending") continue;
    push(
      "label_refund",
      uidFromPath(row.path) || String(row.data.userId || "").trim(),
      requestTime(row.data, ["requestedAt", "createdAt"]) || Number(row.data.labelGeneratedAtMs) || 0
    );
  }
  for (const row of labelWallets) {
    if (normStatus(row.data.status) !== "pending") continue;
    push(
      "label_wallet",
      uidFromPath(row.path) || String(row.data.userId || "").trim(),
      requestTime(row.data, ["requestedAt", "createdAt"])
    );
  }
  for (const row of labelApiFees) {
    if (normStatus(row.data.status) !== "pending") continue;
    push(
      "label_api_fee",
      uidFromPath(row.path) || String(row.data.userId || "").trim(),
      requestTime(row.data, ["requestedAt", "createdAt"])
    );
  }
  for (const row of documentRequests) {
    if (normStatus(row.data.status) !== "pending") continue;
    push(
      "document",
      uidFromPath(row.path) || String(row.data.userId || "").trim(),
      requestTime(row.data, ["requestedAt", "createdAt"])
    );
  }

  return hits;
}

async function clientDirectory(db, userIds) {
  const unique = Array.from(new Set(userIds.filter(Boolean)));
  const names = new Map();
  const allowed = new Set();
  await Promise.all(
    unique.map(async (uid) => {
      try {
        const snap = await db.collection("users").doc(uid).get();
        const data = snap.data() || {};
        if (!snap.exists || !isClientUser(data)) return;
        allowed.add(uid);
        const name = String(data.name || data.email || uid).trim() || uid;
        const clientId = data.clientId != null ? String(data.clientId).trim() : "";
        names.set(uid, clientId ? `${clientId} ${name}` : name);
      } catch {
        /* skip unknown users */
      }
    })
  );
  return { names, allowed };
}

function clientLineLabel(client) {
  if (client.accountName) {
    return `${client.marketplace ? `${client.marketplace} · ` : ""}${client.name} · ${client.accountName}`;
  }
  return client.name;
}

function completeSummaryTypes(types) {
  const byKey = new Map((Array.isArray(types) ? types : []).map((type) => [type.key, type]));
  return TYPE_ORDER.map((meta) => {
    const existing = byKey.get(meta.key);
    if (!existing) return { key: meta.key, label: meta.label, count: 0, clients: [] };
    return {
      key: meta.key,
      label: existing.label || meta.label,
      count: Number(existing.count) || 0,
      clients: Array.isArray(existing.clients) ? existing.clients : [],
    };
  });
}

function groupHits(hits, names) {
  const byType = new Map();
  for (const hit of hits) {
    const clients = byType.get(hit.typeKey) || new Map();
    const rowKey = hit.accountName ? `${hit.userId}::${hit.accountName}` : hit.userId;
    const prev = clients.get(rowKey) || {
      userId: hit.userId,
      accountName: hit.accountName || "",
      marketplace: hit.marketplace || "",
      count: 0,
    };
    prev.count += 1;
    clients.set(rowKey, prev);
    byType.set(hit.typeKey, clients);
  }
  const types = [];
  let totalRequests = 0;
  for (const meta of TYPE_ORDER) {
    const clientsMap = byType.get(meta.key);
    const clients = clientsMap
      ? Array.from(clientsMap.values())
          .map((row) => ({
            userId: row.userId,
            name: names.get(row.userId) || row.userId,
            accountName: row.accountName || null,
            marketplace: row.marketplace || null,
            count: row.count,
          }))
          .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      : [];
    const count = clients.reduce((sum, row) => sum + row.count, 0);
    totalRequests += count;
    types.push({ key: meta.key, label: meta.label, count, clients });
  }
  return { totalRequests, types };
}

function invoiceReasonLabel(reason) {
  if (reason === "due") return "Due in this window";
  if (reason === "unpaid_2_months") return "Unpaid for 2 months";
  return "Unpaid";
}

function formatMoney(amount) {
  return `$${(Number(amount) || 0).toFixed(2)}`;
}

function buildEmail(summary) {
  const invoices = Array.isArray(summary.invoices) ? summary.invoices : [];
  const emails = Array.isArray(summary.emails) ? summary.emails : [];
  const subject = `PrepCorex work summary · ${summary.dayLabel} · ${summary.slotLabel}`;
  const textLines = [
    "PrepCorex work summary",
    summary.dayLabel,
    `${summary.slotLabel} · ${summary.windowLabel}`,
    "",
    summary.totalRequests === 0
      ? "No new requests or marketplace orders in this window."
      : `${summary.totalRequests} new request${summary.totalRequests === 1 ? "" : "s"} and marketplace order${summary.totalRequests === 1 ? "" : "s"}.`,
    "",
  ];
  const types = completeSummaryTypes(summary.types);
  for (const type of types) {
    textLines.push(`${type.label}: ${type.count}`);
    if (type.count === 0) {
      textLines.push(`  No ${String(type.label || "").toLowerCase()} in this window.`);
    }
    for (const client of type.clients || []) {
      textLines.push(`  ${clientLineLabel(client)}: ${client.count}`);
    }
    textLines.push("");
  }
  textLines.push(invoices.length === 0 ? "Invoices: none in this window." : `Invoices: ${invoices.length}`);
  for (const invoice of invoices) {
    textLines.push(
      `  ${invoice.clientName} · ${invoice.invoiceNumber} · ${invoiceReasonLabel(invoice.reason)} · ${formatMoney(invoice.amount)}${invoice.dueDate ? ` · due ${invoice.dueDate}` : ""}`
    );
  }
  textLines.push("");
  if (summary.emailFetchError) {
    textLines.push(`Emails: ${summary.emailFetchError}`);
  } else {
    textLines.push(emails.length === 0 ? "Emails: none in this window." : `Emails: ${emails.length}`);
    for (const email of emails) {
      textLines.push(`  ${email.name} · ${email.subject}`);
    }
  }
  textLines.push("", "Open the admin dashboard to review the full summary log.", "", "— PrepCorex");

  const typeHtml = types
    .map((type) => {
      const clients = (type.clients || [])
        .map(
          (client) => `
                <tr>
                  <td style="padding:8px 0;border-top:1px solid #e2e8f0;font-size:14px;color:#0f172a;">${escapeHtml(clientLineLabel(client))}</td>
                  <td style="padding:8px 0;border-top:1px solid #e2e8f0;font-size:14px;font-weight:600;color:#0f172a;text-align:right;">${client.count}</td>
                </tr>`
        )
        .join("");
      return `
              <div style="margin:0 0 16px;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
                <div style="padding:12px 16px;background:#f8fafc;">
                  <strong style="font-size:14px;color:#0f172a;">${escapeHtml(type.label)}</strong>
                  <strong style="float:right;font-size:14px;color:#0f172a;">${type.count}</strong>
                </div>
                ${
                  type.count === 0
                    ? `<p style="margin:0;padding:12px 16px;font-size:14px;color:#475569;">No ${escapeHtml(String(type.label || "").toLowerCase())} in this window.</p>`
                    : `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:0 16px 8px;">
                  ${clients}
                </table>`
                }
              </div>`;
    })
    .join("");

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5f9;padding:28px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border-radius:16px;padding:28px 24px;">
        <tr><td>
          <p style="margin:0 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#64748b;">PrepCorex work summary</p>
          <h1 style="margin:0 0 4px;font-size:22px;line-height:1.3;">${escapeHtml(summary.dayLabel)}</h1>
          <p style="margin:0 0 18px;font-size:14px;color:#475569;">${escapeHtml(summary.slotLabel)} · ${escapeHtml(summary.windowLabel)}</p>
          <p style="margin:0 0 18px;font-size:15px;"><strong>${summary.totalRequests}</strong> new request${summary.totalRequests === 1 ? "" : "s"} and marketplace order${summary.totalRequests === 1 ? "" : "s"} in this window.</p>
          ${typeHtml}
          <div style="margin:0 0 16px;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
            <div style="padding:12px 16px;background:#f8fafc;">
              <strong style="font-size:14px;color:#0f172a;">Invoices</strong>
              <strong style="float:right;font-size:14px;color:#0f172a;">${invoices.length}</strong>
            </div>
            ${
              invoices.length === 0
                ? `<p style="margin:0;padding:12px 16px;font-size:14px;color:#475569;">No invoices to report in this window.</p>`
                : `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:0 16px 8px;">${invoices
                    .map(
                      (invoice) => `
                <tr>
                  <td style="padding:8px 0;border-top:1px solid #e2e8f0;font-size:14px;color:#0f172a;">${escapeHtml(invoice.clientName)} · ${escapeHtml(invoice.invoiceNumber)}<br /><span style="font-size:12px;color:#64748b;">${escapeHtml(invoiceReasonLabel(invoice.reason))}${invoice.dueDate ? ` · due ${escapeHtml(invoice.dueDate)}` : ""}</span></td>
                  <td style="padding:8px 0;border-top:1px solid #e2e8f0;font-size:14px;font-weight:600;color:#0f172a;text-align:right;">${escapeHtml(formatMoney(invoice.amount))}</td>
                </tr>`
                    )
                    .join("")}</table>`
            }
          </div>
          <div style="margin:0 0 16px;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
            <div style="padding:12px 16px;background:#f8fafc;">
              <strong style="font-size:14px;color:#0f172a;">Emails</strong>
              <strong style="float:right;font-size:14px;color:#0f172a;">${emails.length}</strong>
            </div>
            ${
              summary.emailFetchError
                ? `<p style="margin:0;padding:12px 16px;font-size:14px;color:#475569;">${escapeHtml(summary.emailFetchError)}</p>`
                : emails.length === 0
                  ? `<p style="margin:0;padding:12px 16px;font-size:14px;color:#475569;">No emails in this window.</p>`
                  : `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:0 16px 8px;">${emails
                      .map(
                        (email) => `
                <tr>
                  <td style="padding:8px 0;border-top:1px solid #e2e8f0;font-size:14px;color:#0f172a;">${escapeHtml(email.name)}<br /><span style="font-size:12px;color:#64748b;">${escapeHtml(email.subject)}</span></td>
                </tr>`
                      )
                      .join("")}</table>`
            }
          </div>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  return { subject, text: textLines.join("\n"), html };
}

async function runAdminOpsSummary(admin, smtp) {
  const db = admin.firestore();
  const slot = currentSlot(new Date());
  const ref = db.collection(COLLECTION).doc(slot.slotId);
  const existing = await ref.get();
  if (existing.exists) {
    console.log("[admin-ops-summary] already exists", slot.slotId);
    return { slotId: slot.slotId, created: false };
  }

  const window = windowForSlot(slot);
  const [pendingHits, marketplaceHits, invoiceRows, inbox] = await Promise.all([
    collectPendingHits(db, window.startMs, window.endMs),
    collectMarketplaceHits(db, window.startMs, window.endMs),
    collectSummaryInvoices(db, window.startMs, window.endMs, new Map()),
    fetchHostingerEmailsInWindow(window.startMs, window.endMs),
  ]);
  const hits = pendingHits.concat(marketplaceHits);
  const directory = await clientDirectory(
    db,
    hits.map((h) => h.userId).concat(invoiceRows.map((row) => row.userId))
  );
  const grouped = groupHits(
    hits.filter((hit) => directory.allowed.has(hit.userId)),
    directory.names
  );
  const invoices = invoiceRows.map((row) => ({
    id: row.id,
    userId: row.userId,
    clientName: directory.names.get(row.userId) || row.clientName,
    invoiceNumber: row.invoiceNumber,
    dueDate: row.dueDate,
    amount: row.amount,
    reason: row.reason,
  }));
  const emailTo = summaryEmailTo();
  const summary = {
    slotId: slot.slotId,
    slotHour: slot.hour,
    dayKey: slot.dayKey,
    dayLabel: formatDayLabel(slot.year, slot.month, slot.day),
    slotLabel: formatClock(slot.hour),
    windowStartMs: window.startMs,
    windowEndMs: window.endMs,
    windowLabel: window.windowLabel,
    generatedAtMs: Date.now(),
    totalRequests: grouped.totalRequests,
    types: grouped.types,
    invoices,
    emails: inbox.emails,
    emailFetchError: inbox.error,
    emailTo,
    emailSentAtMs: null,
    emailError: null,
  };

  await ref.create({
    ...summary,
    generatedAt: admin.firestore.FieldValue.serverTimestamp(),
  });
  try {
    await markSummaryInvoicesCounted(db, admin, slot.slotId, invoiceRows);
  } catch (err) {
    console.error("[admin-ops-summary] invoice count mark failed", slot.slotId, err?.message || err);
  }

  if (!smtp) {
    await ref.set({ emailError: "SMTP not configured" }, { merge: true });
    console.warn("[admin-ops-summary] SMTP not configured", slot.slotId);
    return { slotId: slot.slotId, created: true, emailed: false };
  }

  try {
    const email = buildEmail(summary);
    await smtp.transporter.sendMail({
      from: `"${smtp.config.fromName}" <${smtp.config.from}>`,
      to: emailTo,
      subject: email.subject,
      text: email.text,
      html: email.html,
    });
    await ref.set(
      {
        emailSentAt: admin.firestore.FieldValue.serverTimestamp(),
        emailSentAtMs: Date.now(),
        emailError: null,
      },
      { merge: true }
    );
    console.log("[admin-ops-summary] created and emailed", slot.slotId, summary.totalRequests);
    return { slotId: slot.slotId, created: true, emailed: true };
  } catch (err) {
    const message = err?.message || "Email failed";
    await ref.set({ emailError: message }, { merge: true });
    console.error("[admin-ops-summary] email failed", slot.slotId, message);
    return { slotId: slot.slotId, created: true, emailed: false };
  }
}

module.exports = {
  runAdminOpsSummary,
  currentSlot,
};
