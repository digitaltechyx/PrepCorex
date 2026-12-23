/**
 * Admin work briefing: new warehouse requests and marketplace orders in each
 * 6 AM / 12 PM / 4 PM window. Runs three times a day (America/New_York).
 * Do not schedule this more often, and do not scan full order history.
 */

import type { Firestore } from "firebase-admin/firestore";
import { FieldValue } from "firebase-admin/firestore";
import {
  TZ_NEW_JERSEY,
  getCalendarPartsInNJ,
  njWallTimeToUtcMs,
} from "@/lib/nj-date";
import { formatUserDisplayName } from "@/lib/format-user-display";
import { sendTransactionalEmail } from "@/lib/smtp-send";
import { LABEL_REFUND_REQUESTS_COLLECTION } from "@/lib/label-refund";
import {
  LABEL_API_FEE_PAYMENT_COLLECTION,
  LABEL_WALLET_TOPUP_COLLECTION,
} from "@/lib/label-billing";
import { collectSummaryInvoices, markSummaryInvoicesCounted } from "@/lib/admin-ops-summary-invoices";
import { fetchHostingerEmailsInWindow } from "@/lib/hostinger-inbox";
import type {
  AdminOpsSummaryClientRow,
  AdminOpsSummaryDoc,
  AdminOpsSummaryEmailRow,
  AdminOpsSummaryInvoiceRow,
  AdminOpsSummarySlotHour,
  AdminOpsSummaryState,
  AdminOpsSummaryTypeRow,
} from "@/lib/admin-ops-summary-types";

export type {
  AdminOpsSummaryClientRow,
  AdminOpsSummaryDoc,
  AdminOpsSummarySlotHour,
  AdminOpsSummaryState,
  AdminOpsSummaryTypeRow,
};

export const ADMIN_OPS_SUMMARIES_COLLECTION = "adminOpsSummaries";
export const ADMIN_OPS_SUMMARY_STATE_COLLECTION = "adminOpsSummaryState";

type RequestHit = {
  typeKey: string;
  userId: string;
  atMs: number;
  accountName?: string;
  marketplace?: string;
};

const TYPE_ORDER: Array<{ key: string; label: string }> = [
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
] as const;

const SLOT_HOURS: AdminOpsSummarySlotHour[] = [6, 12, 16];
const CATCH_UP_DAYS = 3;
const LIST_LIMIT = 90;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function dayKeyFromParts(year: number, month: number, day: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function addCalendarDays(
  year: number,
  month: number,
  day: number,
  delta: number
): { year: number; month: number; day: number } {
  const utc = new Date(Date.UTC(year, month - 1, day + delta));
  return {
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth() + 1,
    day: utc.getUTCDate(),
  };
}

function njHour(date: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ_NEW_JERSEY,
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
}

function formatDayLabel(year: number, month: number, day: number): string {
  const ms = njWallTimeToUtcMs(year, month, day, 12, 0, 0, 0);
  return new Date(ms).toLocaleDateString("en-US", {
    timeZone: TZ_NEW_JERSEY,
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function formatClock(hour: number): string {
  if (hour === 0) return "12:00 AM";
  if (hour === 12) return "12:00 PM";
  if (hour > 12) return `${hour - 12}:00 PM`;
  return `${hour}:00 AM`;
}

function toMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const t = new Date(value).getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  if (value instanceof Date) return value.getTime();
  if (typeof value === "object" && value !== null) {
    const rec = value as { toMillis?: () => number; seconds?: number };
    if (typeof rec.toMillis === "function") return rec.toMillis();
    if (typeof rec.seconds === "number") return rec.seconds * 1000;
  }
  return 0;
}

function uidFromPath(path: string): string {
  const parts = path.split("/");
  return parts[0] === "users" ? parts[1] || "" : "";
}

function inWindow(atMs: number, startMs: number, endMs: number): boolean {
  return atMs >= startMs && atMs < endMs;
}

export function slotIdFor(dayKey: string, hour: AdminOpsSummarySlotHour): string {
  return `${dayKey}_${pad2(hour)}`;
}

export function windowForSlot(
  year: number,
  month: number,
  day: number,
  hour: AdminOpsSummarySlotHour
): { startMs: number; endMs: number; windowLabel: string } {
  if (hour === 6) {
    const prev = addCalendarDays(year, month, day, -1);
    return {
      startMs: njWallTimeToUtcMs(prev.year, prev.month, prev.day, 16, 0, 0, 0),
      endMs: njWallTimeToUtcMs(year, month, day, 6, 0, 0, 0),
      windowLabel: "4:00 PM previous day – 6:00 AM",
    };
  }
  if (hour === 12) {
    return {
      startMs: njWallTimeToUtcMs(year, month, day, 6, 0, 0, 0),
      endMs: njWallTimeToUtcMs(year, month, day, 12, 0, 0, 0),
      windowLabel: "6:00 AM – 12:00 PM",
    };
  }
  return {
    startMs: njWallTimeToUtcMs(year, month, day, 12, 0, 0, 0),
    endMs: njWallTimeToUtcMs(year, month, day, 16, 0, 0, 0),
    windowLabel: "12:00 PM – 4:00 PM",
  };
}

/** Slots whose end time has already passed, oldest first, limited to recent days. */
export function dueSlots(now: Date = new Date()): Array<{
  slotId: string;
  dayKey: string;
  hour: AdminOpsSummarySlotHour;
  year: number;
  month: number;
  day: number;
}> {
  const today = getCalendarPartsInNJ(now);
  const hourNow = njHour(now);
  const out: Array<{
    slotId: string;
    dayKey: string;
    hour: AdminOpsSummarySlotHour;
    year: number;
    month: number;
    day: number;
  }> = [];

  for (let offset = CATCH_UP_DAYS - 1; offset >= 0; offset -= 1) {
    const parts = addCalendarDays(today.year, today.month, today.day, -offset);
    const key = dayKeyFromParts(parts.year, parts.month, parts.day);
    for (const hour of SLOT_HOURS) {
      const isToday =
        parts.year === today.year && parts.month === today.month && parts.day === today.day;
      if (isToday && hourNow < hour) continue;
      out.push({
        slotId: slotIdFor(key, hour),
        dayKey: key,
        hour,
        year: parts.year,
        month: parts.month,
        day: parts.day,
      });
    }
  }
  return out;
}

function summaryEmailTo(): string {
  return (
    String(process.env.ADMIN_OPS_SUMMARY_EMAIL || process.env.ADMIN_REQUEST_NOTIFY_EMAIL || "")
      .trim() || "info@prepservicesfba.com"
  );
}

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

async function loadPendingTopLevel(
  db: Firestore,
  name: string,
  statuses: string[]
): Promise<Array<{ id: string; path: string; data: Record<string, unknown> }>> {
  try {
    const snap = await db.collection(name).where("status", "in", statuses).get();
    return snap.docs.map((d) => ({
      id: d.id,
      path: d.ref.path,
      data: (d.data() || {}) as Record<string, unknown>,
    }));
  } catch (err) {
    console.error(`[admin-ops-summary] pending query failed for ${name}`, err);
    return [];
  }
}

async function loadPendingGroup(
  db: Firestore,
  name: string,
  statuses: string[]
): Promise<Array<{ id: string; path: string; data: Record<string, unknown> }>> {
  try {
    const snap = await db.collectionGroup(name).where("status", "in", statuses).get();
    return snap.docs.map((d) => ({
      id: d.id,
      path: d.ref.path,
      data: (d.data() || {}) as Record<string, unknown>,
    }));
  } catch (err) {
    console.error(`[admin-ops-summary] pending query failed for ${name}`, err);
    return [];
  }
}

function requestTime(data: Record<string, unknown>, fields: string[]): number {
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

function firstString(data: Record<string, unknown>, fields: readonly string[]): string {
  for (const field of fields) {
    const value = String(data[field] ?? "").trim();
    if (value) return value;
  }
  return "";
}

function ymdFromMs(ms: number): string {
  const parts = getCalendarPartsInNJ(new Date(ms));
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

function shiftYmd(ymd: string, deltaDays: number): string {
  const [year, month, day] = ymd.split("-").map(Number);
  const next = addCalendarDays(year, month, day, deltaDays);
  return `${next.year}-${pad2(next.month)}-${pad2(next.day)}`;
}

function dateQueryBounds(startMs: number, endMs: number): { lower: string; upper: string } {
  return {
    lower: shiftYmd(ymdFromMs(startMs), -1),
    upper: shiftYmd(ymdFromMs(Math.max(endMs - 1, startMs)), 1),
  };
}

function isCancelledMarketplaceOrder(data: Record<string, unknown>): boolean {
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

async function loadUserOrdersInDateSlice(
  db: Firestore,
  uid: string,
  orders: string,
  dateFields: readonly string[],
  bounds: { lower: string; upper: string }
): Promise<Array<{ data: Record<string, unknown> }>> {
  const col = db.collection("users").doc(uid).collection(orders);
  for (const field of dateFields) {
    try {
      const snap = await col.where(field, ">=", bounds.lower).where(field, "<", bounds.upper).get();
      if (!snap.empty || field === dateFields[dateFields.length - 1]) {
        return snap.docs.map((d) => ({ data: (d.data() || {}) as Record<string, unknown> }));
      }
    } catch (err) {
      console.error(`[admin-ops-summary] marketplace date query failed for ${orders}.${field}`, err);
    }
  }
  return [];
}

async function collectMarketplaceHits(
  db: Firestore,
  startMs: number,
  endMs: number
): Promise<RequestHit[]> {
  const hits: RequestHit[] = [];
  const bounds = dateQueryBounds(startMs, endMs);

  for (const spec of MARKETPLACES) {
    let connSnap;
    try {
      connSnap = await db.collectionGroup(spec.connections).get();
    } catch (err) {
      console.error(`[admin-ops-summary] connection query failed for ${spec.connections}`, err);
      continue;
    }

    const owners = new Map<string, Map<string, string>>();
    for (const doc of connSnap.docs) {
      const uid = uidFromPath(doc.ref.path);
      if (!uid) continue;
      const data = (doc.data() || {}) as Record<string, unknown>;
      const account = firstString(data, spec.accountFields) || spec.badge;
      const accounts = owners.get(uid) || new Map<string, string>();
      accounts.set(doc.id, account);
      owners.set(uid, accounts);
    }

    for (const [uid, accounts] of owners.entries()) {
      const docs = await loadUserOrdersInDateSlice(db, uid, spec.orders, spec.dateFields, bounds);
      for (const row of docs) {
        if (isCancelledMarketplaceOrder(row.data)) continue;
        const atMs = requestTime(row.data, [...spec.dateFields]);
        if (!atMs || !inWindow(atMs, startMs, endMs)) continue;
        hits.push({
          typeKey: spec.key,
          userId: uid,
          atMs,
          accountName:
            firstString(row.data, spec.accountFields) ||
            accounts.get(String(row.data.connectionId || "").trim()) ||
            spec.badge,
          marketplace: spec.badge,
        });
      }
    }
  }

  return hits;
}

async function collectHits(
  db: Firestore,
  startMs: number,
  endMs: number
): Promise<RequestHit[]> {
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
    loadPendingGroup(db, "inventoryRequests", INVENTORY_PENDING_STATUSES),
    loadPendingGroup(db, "inboundBatches", BATCH_PENDING_STATUSES),
    loadPendingGroup(db, "shipmentRequests", OUTBOUND_PENDING_STATUSES),
    loadPendingGroup(db, "productReturns", PENDING_STATUSES),
    loadPendingGroup(db, "disposeBatches", BATCH_PENDING_STATUSES),
    loadPendingGroup(db, "disposeRequests", PENDING_STATUSES),
    loadPendingGroup(db, "deleteRequests", PENDING_STATUSES),
    loadPendingTopLevel(db, "quarantineRequests", PENDING_STATUSES),
    loadPendingGroup(db, LABEL_REFUND_REQUESTS_COLLECTION, PENDING_STATUSES),
    loadPendingGroup(db, LABEL_WALLET_TOPUP_COLLECTION, PENDING_STATUSES),
    loadPendingGroup(db, LABEL_API_FEE_PAYMENT_COLLECTION, PENDING_STATUSES),
    loadPendingGroup(db, "documentRequests", PENDING_STATUSES),
  ]);

  const hits: RequestHit[] = [];
  const push = (typeKey: string, userId: string, atMs: number) => {
    if (!userId || !inWindow(atMs, startMs, endMs)) return;
    hits.push({ typeKey, userId, atMs });
  };

  const countedInboundBatchIds = new Set<string>();
  for (const row of inboundBatches) {
    const before = hits.length;
    push(
      "inbound",
      uidFromPath(row.path),
      requestTime(row.data, ["requestedAt", "createdAt", "addDate"])
    );
    if (hits.length > before) countedInboundBatchIds.add(row.id);
  }
  for (const row of inventoryRequests) {
    const batchId = String(row.data.batchId || "").trim();
    if (batchId && countedInboundBatchIds.has(batchId)) continue;
    push(
      "inbound",
      uidFromPath(row.path),
      requestTime(row.data, ["requestedAt", "addDate", "createdAt"])
    );
  }
  for (const row of shipmentRequests) {
    push(
      "outbound",
      uidFromPath(row.path),
      requestTime(row.data, ["requestedAt", "date", "createdAt"])
    );
  }
  for (const row of productReturns) {
    push(
      "return",
      uidFromPath(row.path),
      requestTime(row.data, ["createdAt", "requestedAt", "updatedAt"])
    );
  }
  for (const row of disposeBatches) {
    push(
      "dispose",
      uidFromPath(row.path),
      requestTime(row.data, ["requestedAt", "createdAt"])
    );
  }
  for (const row of disposeRequests) {
    if (String(row.data.batchId || "").trim()) continue;
    push(
      "dispose",
      uidFromPath(row.path),
      requestTime(row.data, ["requestedAt", "createdAt"])
    );
  }
  for (const row of deleteRequests) {
    push("delete", uidFromPath(row.path), requestTime(row.data, ["requestedAt", "createdAt"]));
  }
  for (const row of quarantineRequests) {
    push(
      "quarantine",
      String(row.data.userId || "").trim(),
      requestTime(row.data, ["requestedAt", "createdAt"])
    );
  }
  for (const row of labelRefunds) {
    push(
      "label_refund",
      uidFromPath(row.path) || String(row.data.userId || "").trim(),
      requestTime(row.data, ["requestedAt", "createdAt"]) || Number(row.data.labelGeneratedAtMs) || 0
    );
  }
  for (const row of labelWallets) {
    push(
      "label_wallet",
      uidFromPath(row.path) || String(row.data.userId || "").trim(),
      requestTime(row.data, ["requestedAt", "createdAt"])
    );
  }
  for (const row of labelApiFees) {
    push(
      "label_api_fee",
      uidFromPath(row.path) || String(row.data.userId || "").trim(),
      requestTime(row.data, ["requestedAt", "createdAt"])
    );
  }
  for (const row of documentRequests) {
    push(
      "document",
      uidFromPath(row.path) || String(row.data.userId || "").trim(),
      requestTime(row.data, ["requestedAt", "createdAt"])
    );
  }

  hits.push(...(await collectMarketplaceHits(db, startMs, endMs)));
  return hits;
}

async function clientNames(
  db: Firestore,
  userIds: string[]
): Promise<Map<string, string>> {
  const unique = Array.from(new Set(userIds.filter(Boolean)));
  const names = new Map<string, string>();
  await Promise.all(
    unique.map(async (uid) => {
      try {
        const snap = await db.collection("users").doc(uid).get();
        const data = snap.data() || {};
        names.set(
          uid,
          formatUserDisplayName(
            {
              uid,
              clientId: data.clientId != null ? String(data.clientId) : null,
              name: data.name != null ? String(data.name) : null,
              email: data.email != null ? String(data.email) : null,
            },
            { showEmail: false }
          )
        );
      } catch {
        names.set(uid, uid);
      }
    })
  );
  return names;
}

function clientLineLabel(client: AdminOpsSummaryClientRow): string {
  if (client.accountName) {
    return `${client.marketplace ? `${client.marketplace} · ` : ""}${client.name} · ${client.accountName}`;
  }
  return client.name;
}

function groupHits(
  hits: RequestHit[],
  names: Map<string, string>
): { totalRequests: number; types: AdminOpsSummaryTypeRow[] } {
  const byType = new Map<
    string,
    Map<string, { userId: string; accountName: string; marketplace: string; count: number }>
  >();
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

  const types: AdminOpsSummaryTypeRow[] = [];
  let totalRequests = 0;
  for (const meta of TYPE_ORDER) {
    const clientsMap = byType.get(meta.key);
    if (!clientsMap || clientsMap.size === 0) continue;
    const clients = Array.from(clientsMap.values())
      .map((row) => ({
        userId: row.userId,
        name: names.get(row.userId) || row.userId,
        accountName: row.accountName || null,
        marketplace: row.marketplace || null,
        count: row.count,
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    const count = clients.reduce((sum, row) => sum + row.count, 0);
    totalRequests += count;
    types.push({ key: meta.key, label: meta.label, count, clients });
  }
  return { totalRequests, types };
}

function invoiceReasonLabel(reason: AdminOpsSummaryInvoiceRow["reason"]): string {
  if (reason === "due") return "Due in this window";
  if (reason === "unpaid_2_months") return "Unpaid for 2 months";
  return "Unpaid";
}

function formatMoney(amount: number): string {
  return `$${(Number(amount) || 0).toFixed(2)}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function buildAdminOpsSummaryEmail(summary: AdminOpsSummaryDoc): {
  subject: string;
  text: string;
  html: string;
} {
  const invoices = summary.invoices || [];
  const emails = summary.emails || [];
  const subject = `PrepCorex work summary · ${summary.dayLabel} · ${summary.slotLabel}`;
  const textLines = [
    `PrepCorex work summary`,
    summary.dayLabel,
    `${summary.slotLabel} · ${summary.windowLabel}`,
    "",
    summary.totalRequests === 0
      ? "No new requests in this window."
      : `${summary.totalRequests} new request${summary.totalRequests === 1 ? "" : "s"}.`,
    "",
  ];
  for (const type of summary.types) {
    textLines.push(`${type.label}: ${type.count}`);
    for (const client of type.clients) {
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

  const typeHtml =
    summary.types.length === 0
      ? `<p style="margin:0;font-size:14px;color:#475569;">No new requests in this window.</p>`
      : summary.types
          .map((type) => {
            const clients = type.clients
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
                <div style="padding:12px 16px;background:#f8fafc;display:flex;justify-content:space-between;">
                  <strong style="font-size:14px;color:#0f172a;">${escapeHtml(type.label)}</strong>
                  <strong style="font-size:14px;color:#0f172a;">${type.count}</strong>
                </div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:0 16px 8px;">
                  ${clients}
                </table>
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
          <p style="margin:0 0 18px;font-size:15px;"><strong>${summary.totalRequests}</strong> new request${summary.totalRequests === 1 ? "" : "s"} in this window.</p>
          ${typeHtml}
          <div style="margin:0 0 16px;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
            <div style="padding:12px 16px;background:#f8fafc;display:flex;justify-content:space-between;">
              <strong style="font-size:14px;color:#0f172a;">Invoices</strong>
              <strong style="font-size:14px;color:#0f172a;">${invoices.length}</strong>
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
            <div style="padding:12px 16px;background:#f8fafc;display:flex;justify-content:space-between;">
              <strong style="font-size:14px;color:#0f172a;">Emails</strong>
              <strong style="font-size:14px;color:#0f172a;">${emails.length}</strong>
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
          <p style="margin:20px 0 0;font-size:12px;color:#64748b;">This briefing covers only the work that arrived in this window.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  return { subject, text: textLines.join("\n"), html };
}

function docToSummary(id: string, data: Record<string, unknown>): AdminOpsSummaryDoc {
  return {
    slotId: String(data.slotId || id),
    slotHour: (Number(data.slotHour) as AdminOpsSummarySlotHour) || 6,
    dayKey: String(data.dayKey || ""),
    dayLabel: String(data.dayLabel || ""),
    slotLabel: String(data.slotLabel || ""),
    windowStartMs: Number(data.windowStartMs) || 0,
    windowEndMs: Number(data.windowEndMs) || 0,
    windowLabel: String(data.windowLabel || ""),
    generatedAtMs: toMs(data.generatedAt) || Number(data.generatedAtMs) || 0,
    totalRequests: Number(data.totalRequests) || 0,
    types: Array.isArray(data.types) ? (data.types as AdminOpsSummaryTypeRow[]) : [],
    invoices: Array.isArray(data.invoices) ? (data.invoices as AdminOpsSummaryInvoiceRow[]) : [],
    emails: Array.isArray(data.emails) ? (data.emails as AdminOpsSummaryEmailRow[]) : [],
    emailFetchError: data.emailFetchError != null ? String(data.emailFetchError) : null,
    emailTo: String(data.emailTo || ""),
    emailSentAtMs: data.emailSentAtMs != null ? Number(data.emailSentAtMs) : toMs(data.emailSentAt) || null,
    emailError: data.emailError != null ? String(data.emailError) : null,
  };
}

export async function generateAdminOpsSummarySlot(
  db: Firestore,
  slot: {
    slotId: string;
    dayKey: string;
    hour: AdminOpsSummarySlotHour;
    year: number;
    month: number;
    day: number;
  }
): Promise<AdminOpsSummaryDoc> {
  const ref = db.collection(ADMIN_OPS_SUMMARIES_COLLECTION).doc(slot.slotId);
  const existing = await ref.get();
  if (existing.exists) {
    return docToSummary(existing.id, (existing.data() || {}) as Record<string, unknown>);
  }

  const window = windowForSlot(slot.year, slot.month, slot.day, slot.hour);
  const [hits, invoiceRows, inbox] = await Promise.all([
    collectHits(db, window.startMs, window.endMs),
    collectSummaryInvoices(db, window.startMs, window.endMs, new Map()),
    fetchHostingerEmailsInWindow(window.startMs, window.endMs),
  ]);
  const names = await clientNames(
    db,
    hits.map((h) => h.userId).concat(invoiceRows.map((row) => row.userId))
  );
  const grouped = groupHits(hits, names);
  const emailTo = summaryEmailTo();
  const summary: AdminOpsSummaryDoc = {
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
    invoices: invoiceRows.map((row) => ({
      id: row.id,
      userId: row.userId,
      clientName: names.get(row.userId) || row.clientName,
      invoiceNumber: row.invoiceNumber,
      dueDate: row.dueDate,
      amount: row.amount,
      reason: row.reason,
    })),
    emails: inbox.emails,
    emailFetchError: inbox.error,
    emailTo,
    emailSentAtMs: null,
    emailError: null,
  };

  try {
    await ref.create({
      ...summary,
      generatedAt: FieldValue.serverTimestamp(),
    });
  } catch {
    const raced = await ref.get();
    if (raced.exists) {
      return docToSummary(raced.id, (raced.data() || {}) as Record<string, unknown>);
    }
    throw new Error("Could not save work summary");
  }

  try {
    await markSummaryInvoicesCounted(db, slot.slotId, invoiceRows);
  } catch (err) {
    console.error("[admin-ops-summary] invoice count mark failed", slot.slotId, err);
  }

  try {
    const email = buildAdminOpsSummaryEmail(summary);
    await sendTransactionalEmail({
      to: emailTo,
      subject: email.subject,
      text: email.text,
      html: email.html,
      skipVerify: true,
    });
    summary.emailSentAtMs = Date.now();
    await ref.set(
      { emailSentAt: FieldValue.serverTimestamp(), emailSentAtMs: summary.emailSentAtMs, emailError: null },
      { merge: true }
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Email failed";
    summary.emailError = message;
    await ref.set({ emailError: message }, { merge: true });
    console.warn("[admin-ops-summary] email failed", slot.slotId, message);
  }

  return summary;
}

export async function ensureDueAdminOpsSummaries(db: Firestore): Promise<AdminOpsSummaryDoc[]> {
  const created: AdminOpsSummaryDoc[] = [];
  for (const slot of dueSlots()) {
    const ref = db.collection(ADMIN_OPS_SUMMARIES_COLLECTION).doc(slot.slotId);
    const existing = await ref.get();
    if (existing.exists) continue;
    created.push(await generateAdminOpsSummarySlot(db, slot));
  }
  return created;
}

export async function listAdminOpsSummaries(db: Firestore): Promise<AdminOpsSummaryDoc[]> {
  const snap = await db
    .collection(ADMIN_OPS_SUMMARIES_COLLECTION)
    .orderBy("windowEndMs", "desc")
    .limit(LIST_LIMIT)
    .get();
  return snap.docs.map((d) => docToSummary(d.id, (d.data() || {}) as Record<string, unknown>));
}

export async function clearAdminOpsSummaries(db: Firestore): Promise<number> {
  const snap = await db.collection(ADMIN_OPS_SUMMARIES_COLLECTION).get();
  let deleted = 0;
  const docs = snap.docs;
  for (let i = 0; i < docs.length; i += 400) {
    const batch = db.batch();
    for (const doc of docs.slice(i, i + 400)) {
      batch.delete(doc.ref);
      deleted += 1;
    }
    await batch.commit();
  }
  return deleted;
}

export async function readAdminOpsSummaryState(
  db: Firestore,
  adminUid: string
): Promise<AdminOpsSummaryState> {
  const snap = await db.collection(ADMIN_OPS_SUMMARY_STATE_COLLECTION).doc(adminUid).get();
  const data = snap.data() || {};
  return {
    lastSeenSlotId: data.lastSeenSlotId ? String(data.lastSeenSlotId) : null,
    firstOpenedAtMs: toMs(data.firstOpenedAt) || Number(data.firstOpenedAtMs) || null,
  };
}

export async function writeAdminOpsSummaryState(
  db: Firestore,
  adminUid: string,
  patch: { lastSeenSlotId?: string | null; markOpened?: boolean }
): Promise<AdminOpsSummaryState> {
  const ref = db.collection(ADMIN_OPS_SUMMARY_STATE_COLLECTION).doc(adminUid);
  const update: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
  if (patch.lastSeenSlotId !== undefined) update.lastSeenSlotId = patch.lastSeenSlotId;
  if (patch.markOpened) {
    update.firstOpenedAt = FieldValue.serverTimestamp();
    update.firstOpenedAtMs = Date.now();
  }
  await ref.set(update, { merge: true });
  return readAdminOpsSummaryState(db, adminUid);
}
