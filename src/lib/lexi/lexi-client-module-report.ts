import { format } from "date-fns";
import { adminDb } from "@/lib/firebase-admin";
import {
  csvEscape,
  inboundReceivedQuantity,
  isInReportRange,
  pickReportDateMs,
  reportEndOfDay,
  reportStartOfDay,
} from "@/lib/admin-reports-utils";
import { isIntegrationInventorySource } from "@/lib/integration-inventory-sources";

export type LexiModuleReportRow = {
  type: string;
  description: string;
  sku: string;
  quantity: number | null;
  status: string;
  occurredAt: string;
  dateAdded: string | null;
  receivingDate: string | null;
};

function isoDay(ms: number): string | null {
  if (!ms) return null;
  return format(new Date(ms), "yyyy-MM-dd");
}

function periodLabelFor(from: Date, to: Date, allTime: boolean): string {
  return allTime ? "All time" : `${format(from, "MMM d yyyy")} - ${format(to, "MMM d yyyy")}`;
}

function formatExpirySummary(data: Record<string, unknown>): string {
  const direct = pickReportDateMs(data, ["expiryDate"]);
  if (direct > 0) return isoDay(direct) || "";

  const lots = Array.isArray(data.fefoLots) ? data.fefoLots : Array.isArray(data.lots) ? data.lots : [];
  const parts: string[] = [];
  for (const lot of lots) {
    if (!lot || typeof lot !== "object") continue;
    const row = lot as Record<string, unknown>;
    const ms = pickReportDateMs(row, ["expiryDate", "expiry"]);
    const qty = Math.max(0, Math.floor(Number(row.quantity) || 0));
    if (!ms) continue;
    parts.push(`${isoDay(ms)}${qty ? ` (${qty})` : ""}`);
  }
  return parts.join("; ");
}

function formatUnitSize(data: Record<string, unknown>): string {
  const l = Number(data.unitLengthIn);
  const w = Number(data.unitWidthIn);
  const h = Number(data.unitHeightIn);
  const wt = Number(data.unitWeightLb);
  const dims = [l, w, h].every((n) => Number.isFinite(n) && n > 0)
    ? `${l}x${w}x${h} in`
    : "";
  const weight = Number.isFinite(wt) && wt > 0 ? `${wt} lb` : "";
  return [dims, weight].filter(Boolean).join(" / ");
}

function inInventoryPeriod(
  data: Record<string, unknown>,
  from: Date,
  to: Date,
  allTime: boolean
): { inRange: boolean; dateAddedMs: number; receivingMs: number } {
  const dateAddedMs = pickReportDateMs(data, ["dateAdded", "createdAt"]);
  const receivingMs = pickReportDateMs(data, ["receivingDate", "dateAdded", "createdAt"]);
  if (allTime) return { inRange: true, dateAddedMs, receivingMs };
  const inRange =
    (dateAddedMs > 0 && isInReportRange(new Date(dateAddedMs), from, to, false)) ||
    (receivingMs > 0 && isInReportRange(new Date(receivingMs), from, to, false));
  return { inRange, dateAddedMs, receivingMs };
}

/**
 * Inventory-only CSV (Inventory table products). Never includes inbound requests.
 */
export async function buildLexiClientInventoryReport(input: {
  clientUserId: string;
  clientUserName: string;
  from: Date;
  to: Date;
  allTime?: boolean;
}): Promise<{
  rows: Array<{
    productName: string;
    sku: string;
    retailIdentifier: string;
    expiry: string;
    unitSize: string;
    quantity: number;
    status: string;
    dateAdded: string | null;
    receivingDate: string | null;
    remarks: string;
  }>;
  rowCount: number;
  unitsOnHandInPeriod: number;
  currentStockOnHand: number;
  csv: string;
  periodLabel: string;
}> {
  const allTime = input.allTime ?? false;
  const from = reportStartOfDay(input.from);
  const to = reportEndOfDay(input.to);
  const periodLabel = periodLabelFor(from, to, allTime);

  const snap = await adminDb().collection(`users/${input.clientUserId}/inventory`).get();
  let currentStockOnHand = 0;
  const rows: Array<{
    productName: string;
    sku: string;
    retailIdentifier: string;
    expiry: string;
    unitSize: string;
    quantity: number;
    status: string;
    dateAdded: string | null;
    receivingDate: string | null;
    remarks: string;
  }> = [];

  for (const doc of snap.docs) {
    const data = doc.data() as Record<string, unknown>;
    // Match Inventory page: warehouse stock only (exclude marketplace Other Resources).
    if (isIntegrationInventorySource(data.source != null ? String(data.source) : undefined)) {
      continue;
    }
    const qty = Math.max(0, Math.floor(Number(data.quantity) || 0));
    currentStockOnHand += qty;

    const { inRange, dateAddedMs, receivingMs } = inInventoryPeriod(data, from, to, allTime);
    if (!inRange) continue;

    rows.push({
      productName: String(data.productName || "Product"),
      sku: data.sku != null ? String(data.sku) : "",
      retailIdentifier: data.retailIdentifier != null ? String(data.retailIdentifier) : "",
      expiry: formatExpirySummary(data),
      unitSize: formatUnitSize(data),
      quantity: qty,
      status: String(data.status || ""),
      dateAdded: isoDay(dateAddedMs),
      receivingDate: isoDay(receivingMs),
      remarks: data.remarks != null ? String(data.remarks) : "",
    });
  }

  rows.sort((a, b) => String(b.dateAdded || "").localeCompare(String(a.dateAdded || "")));
  const unitsOnHandInPeriod = rows.reduce((sum, row) => sum + row.quantity, 0);

  const csv = [
    ["Report Type", "Inventory"].map(csvEscape).join(","),
    ["Period", periodLabel].map(csvEscape).join(","),
    ["Scope", input.clientUserName].map(csvEscape).join(","),
    ["Includes", "Warehouse inventory only (excludes marketplace Other Resources; no inbound requests)"].map(csvEscape).join(","),
    "",
    ["Metric", "Count"].map(csvEscape).join(","),
    ["Inventory products in period", String(rows.length)].map(csvEscape).join(","),
    [
      "Current qty of products added/received in period (not period inflow)",
      String(unitsOnHandInPeriod),
    ]
      .map(csvEscape)
      .join(","),
    ["Current warehouse stock on hand (all SKUs)", String(currentStockOnHand)].map(csvEscape).join(","),
    "",
    [
      "Product",
      "SKU",
      "Retail ID",
      "Expiry",
      "Unit size",
      "Quantity",
      "Status",
      "Date Added",
      "Receiving Date",
      "Remarks",
    ]
      .map(csvEscape)
      .join(","),
    ...rows.map((r) =>
      [
        r.productName,
        r.sku,
        r.retailIdentifier,
        r.expiry,
        r.unitSize,
        String(r.quantity),
        r.status,
        r.dateAdded || "",
        r.receivingDate || "",
        r.remarks,
      ]
        .map(csvEscape)
        .join(",")
    ),
  ].join("\r\n");

  return {
    rows,
    rowCount: rows.length,
    unitsOnHandInPeriod,
    currentStockOnHand,
    csv,
    periodLabel,
  };
}

/**
 * Inbound requests only (inventoryRequests). Does not include Inventory table products.
 */
export async function buildLexiClientInboundReport(input: {
  clientUserId: string;
  clientUserName: string;
  from: Date;
  to: Date;
  allTime?: boolean;
}): Promise<{
  rows: LexiModuleReportRow[];
  unitsReceived: number;
  inventoryRequestCount: number;
  inventoryItemCount: number;
  currentStockOnHand: number;
  pendingRequestCount: number;
  approvedRequestCount: number;
  csv: string;
  periodLabel: string;
}> {
  const allTime = input.allTime ?? false;
  const from = reportStartOfDay(input.from);
  const to = reportEndOfDay(input.to);
  const periodLabel = periodLabelFor(from, to, allTime);

  const userRef = adminDb().collection("users").doc(input.clientUserId);
  const [inventorySnap, requestSnap] = await Promise.all([
    userRef.collection("inventory").get(),
    userRef.collection("inventoryRequests").get(),
  ]);

  let currentStockOnHand = 0;
  for (const doc of inventorySnap.docs) {
    const data = doc.data() as Record<string, unknown>;
    if (isIntegrationInventorySource(data.source != null ? String(data.source) : undefined)) {
      continue;
    }
    currentStockOnHand += Math.max(0, Math.floor(Number(data.quantity) || 0));
  }

  const rows: LexiModuleReportRow[] = [];
  let unitsReceived = 0;
  let inventoryRequestCount = 0;
  let pendingRequestCount = 0;
  let approvedRequestCount = 0;

  for (const doc of requestSnap.docs) {
    const data = doc.data() as Record<string, unknown>;
    const status = String(data.status || "").toLowerCase();
    const occurredMs = pickReportDateMs(data, [
      "requestedAt",
      "addDate",
      "approvedAt",
      "receivingDate",
      "createdAt",
    ]);
    if (!occurredMs || !isInReportRange(new Date(occurredMs), from, to, allTime)) continue;

    inventoryRequestCount += 1;
    if (status === "pending") pendingRequestCount += 1;
    if (status === "approved" || status === "completed" || status === "received") {
      approvedRequestCount += 1;
    }
    const qty =
      status === "approved" || status === "completed" || status === "received"
        ? inboundReceivedQuantity(data)
        : Math.max(0, Number(data.requestedQuantity) || Number(data.quantity) || 0);
    if (status === "approved" || status === "completed" || status === "received") {
      unitsReceived += qty;
    }

    rows.push({
      type: "Inbound request",
      description: String(data.productName || "Inbound request"),
      sku: data.sku != null ? String(data.sku) : "",
      quantity: qty > 0 ? qty : null,
      status: String(data.status || ""),
      occurredAt: isoDay(occurredMs) || "",
      dateAdded: isoDay(pickReportDateMs(data, ["addDate", "requestedAt"])),
      receivingDate: isoDay(pickReportDateMs(data, ["receivingDate"])),
    });
  }

  rows.sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)));

  const csv = [
    ["Report Type", "Inbound requests"].map(csvEscape).join(","),
    ["Period", periodLabel].map(csvEscape).join(","),
    ["Scope", input.clientUserName].map(csvEscape).join(","),
    ["Includes", "Inbound requests only (no Inventory table products)"].map(csvEscape).join(","),
    "",
    ["Metric", "Count"].map(csvEscape).join(","),
    ["Inbound requests in period", String(inventoryRequestCount)].map(csvEscape).join(","),
    ["Pending requests", String(pendingRequestCount)].map(csvEscape).join(","),
    ["Approved/completed requests", String(approvedRequestCount)].map(csvEscape).join(","),
    ["Units received (approved/completed)", String(unitsReceived)].map(csvEscape).join(","),
    ["Current warehouse stock on hand", String(currentStockOnHand)].map(csvEscape).join(","),
    "",
    ["Type", "Product", "SKU", "Quantity", "Status", "Request date", "Date Added", "Receiving Date"]
      .map(csvEscape)
      .join(","),
    ...rows.map((r) =>
      [
        r.type,
        r.description,
        r.sku,
        r.quantity != null ? String(r.quantity) : "",
        r.status,
        r.occurredAt,
        r.dateAdded || "",
        r.receivingDate || "",
      ]
        .map(csvEscape)
        .join(",")
    ),
  ].join("\r\n");

  return {
    rows,
    unitsReceived,
    inventoryRequestCount,
    inventoryItemCount: 0,
    currentStockOnHand,
    pendingRequestCount,
    approvedRequestCount,
    csv,
    periodLabel,
  };
}

/**
 * Single-client outbound report from shipped + shipmentRequests paths.
 */
export async function buildLexiClientOutboundReport(input: {
  clientUserId: string;
  clientUserName: string;
  from: Date;
  to: Date;
  allTime?: boolean;
}): Promise<{
  rows: LexiModuleReportRow[];
  unitsShipped: number;
  shippedCount: number;
  shipmentRequestCount: number;
  csv: string;
  periodLabel: string;
}> {
  const allTime = input.allTime ?? false;
  const from = reportStartOfDay(input.from);
  const to = reportEndOfDay(input.to);
  const periodLabel = periodLabelFor(from, to, allTime);

  const userRef = adminDb().collection("users").doc(input.clientUserId);
  const [shippedSnap, requestSnap] = await Promise.all([
    userRef.collection("shipped").get(),
    userRef.collection("shipmentRequests").get(),
  ]);

  const rows: LexiModuleReportRow[] = [];
  let unitsShipped = 0;
  let shippedCount = 0;

  for (const doc of shippedSnap.docs) {
    const data = doc.data() as Record<string, unknown>;
    const occurredMs = pickReportDateMs(data, ["date", "createdAt", "dispatchedAt"]);
    if (!occurredMs || !isInReportRange(new Date(occurredMs), from, to, allTime)) continue;
    shippedCount += 1;
    // Match admin reports: shippedQty || totalUnits (not boxesShipped alone).
    const qty = Number(data.shippedQty) || Number(data.totalUnits) || 0;
    if (qty > 0) unitsShipped += qty;
    rows.push({
      type: "Shipped",
      description: String(data.productName || data.service || "Outbound shipment"),
      sku: data.sku != null ? String(data.sku) : "",
      quantity: qty > 0 ? qty : null,
      status: "shipped",
      occurredAt: isoDay(occurredMs) || "",
      dateAdded: null,
      receivingDate: null,
    });
  }

  let shipmentRequestCount = 0;
  for (const doc of requestSnap.docs) {
    const data = doc.data() as Record<string, unknown>;
    const occurredMs = pickReportDateMs(data, ["requestedAt", "date", "confirmedAt", "createdAt"]);
    if (!occurredMs || !isInReportRange(new Date(occurredMs), from, to, allTime)) continue;
    shipmentRequestCount += 1;
    const first = Array.isArray(data.shipments)
      ? (data.shipments[0] as Record<string, unknown>)
      : null;
    rows.push({
      type: "Shipment request",
      description: String(first?.productName || data.productName || "Outbound request"),
      sku: first?.sku != null ? String(first.sku) : "",
      quantity: null,
      status: String(data.status || ""),
      occurredAt: isoDay(occurredMs) || "",
      dateAdded: null,
      receivingDate: null,
    });
  }

  rows.sort((a, b) => String(b.occurredAt).localeCompare(String(a.occurredAt)));

  const csv = [
    ["Report Type", "Outbound"].map(csvEscape).join(","),
    ["Period", periodLabel].map(csvEscape).join(","),
    ["Scope", input.clientUserName].map(csvEscape).join(","),
    ["Includes", "Shipped rows and outbound shipment requests (listed separately)"].map(csvEscape).join(","),
    "",
    ["Metric", "Count"].map(csvEscape).join(","),
    ["Shipped orders in period", String(shippedCount)].map(csvEscape).join(","),
    ["Units shipped", String(unitsShipped)].map(csvEscape).join(","),
    ["Shipment requests in period", String(shipmentRequestCount)].map(csvEscape).join(","),
    "",
    ["Type", "Product", "SKU", "Quantity", "Status", "Date"].map(csvEscape).join(","),
    ...rows.map((r) =>
      [
        r.type,
        r.description,
        r.sku,
        r.quantity != null ? String(r.quantity) : "",
        r.status,
        r.occurredAt,
      ]
        .map(csvEscape)
        .join(",")
    ),
  ].join("\r\n");

  return {
    rows,
    unitsShipped,
    shippedCount,
    shipmentRequestCount,
    csv,
    periodLabel,
  };
}

type SimpleClientReport = {
  rows: Array<Record<string, string | number | null>>;
  rowCount: number;
  metrics: Record<string, number | string>;
  csv: string;
  periodLabel: string;
  label: string;
};

function buildSimpleCsv(input: {
  label: string;
  periodLabel: string;
  clientUserName: string;
  includes: string;
  metrics: Array<[string, string]>;
  headers: string[];
  rows: Array<Array<string>>;
}): string {
  return [
    ["Report Type", input.label].map(csvEscape).join(","),
    ["Period", input.periodLabel].map(csvEscape).join(","),
    ["Scope", input.clientUserName].map(csvEscape).join(","),
    ["Includes", input.includes].map(csvEscape).join(","),
    "",
    ["Metric", "Value"].map(csvEscape).join(","),
    ...input.metrics.map(([k, v]) => [k, v].map(csvEscape).join(",")),
    "",
    input.headers.map(csvEscape).join(","),
    ...input.rows.map((row) => row.map(csvEscape).join(",")),
  ].join("\r\n");
}

/** Client invoices (monthly / period billing) — PrepCorex invoices only. */
export async function buildLexiClientInvoiceReport(input: {
  clientUserId: string;
  clientUserName: string;
  from: Date;
  to: Date;
  allTime?: boolean;
}): Promise<SimpleClientReport> {
  const allTime = input.allTime ?? false;
  const from = reportStartOfDay(input.from);
  const to = reportEndOfDay(input.to);
  const periodLabel = periodLabelFor(from, to, allTime);
  const snap = await adminDb().collection(`users/${input.clientUserId}/invoices`).get();

  const rows: Array<Record<string, string | number | null>> = [];
  let totalBilled = 0;
  let totalPaid = 0;
  let pendingInvoiceCount = 0;
  let totalPendingAmount = 0;

  for (const doc of snap.docs) {
    const data = doc.data() as Record<string, unknown>;
    const occurredMs = pickReportDateMs(data, ["createdAt", "date", "invoiceDate", "dueDate"]);
    if (!occurredMs || !isInReportRange(new Date(occurredMs), from, to, allTime)) continue;
    const grand = Number(data.grandTotal ?? data.total ?? data.amount) || 0;
    const status = String(data.status || "");
    const statusLower = status.trim().toLowerCase();
    totalBilled += grand;
    // Match admin financial reports: exact "paid" only (not settled/complete).
    if (statusLower === "paid") {
      totalPaid += grand;
    } else {
      // PrepCorex invoices are pending | paid — anything not paid still needs payment.
      pendingInvoiceCount += 1;
      totalPendingAmount += grand;
    }
    rows.push({
      invoiceNumber: String(data.invoiceNumber ?? data.number ?? doc.id),
      date: isoDay(occurredMs),
      status,
      subtotal: Number(data.subtotal) || 0,
      grandTotal: grand,
      orderNumber: data.orderNumber != null ? String(data.orderNumber) : "",
    });
  }

  rows.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const label = "Monthly invoices";
  const csv = buildSimpleCsv({
    label,
    periodLabel,
    clientUserName: input.clientUserName,
    includes: "PrepCorex client invoices (not Buy Labels)",
    metrics: [
      ["Invoices in period", String(rows.length)],
      ["Total billed", totalBilled.toFixed(2)],
      ["Paid (status=paid)", totalPaid.toFixed(2)],
      ["Pending invoices (unpaid)", String(pendingInvoiceCount)],
      ["Total pending amount to pay", totalPendingAmount.toFixed(2)],
    ],
    headers: ["Invoice #", "Date", "Status", "Subtotal", "Grand Total", "Order #"],
    rows: rows.map((r) => [
      String(r.invoiceNumber || ""),
      String(r.date || ""),
      String(r.status || ""),
      Number(r.subtotal || 0).toFixed(2),
      Number(r.grandTotal || 0).toFixed(2),
      String(r.orderNumber || ""),
    ]),
  });

  return {
    rows,
    rowCount: rows.length,
    metrics: {
      invoiceCount: rows.length,
      totalBilled,
      totalPaid,
      pendingInvoiceCount,
      totalPendingAmount,
    },
    csv,
    periodLabel,
    label,
  };
}

/** Buy Labels purchases. */
export async function buildLexiClientBuyLabelsReport(input: {
  clientUserId: string;
  clientUserName: string;
  from: Date;
  to: Date;
  allTime?: boolean;
}): Promise<SimpleClientReport> {
  const allTime = input.allTime ?? false;
  const from = reportStartOfDay(input.from);
  const to = reportEndOfDay(input.to);
  const periodLabel = periodLabelFor(from, to, allTime);
  const snap = await adminDb().collection(`users/${input.clientUserId}/labelPurchases`).get();

  const rows: Array<Record<string, string | number | null>> = [];
  let totalSpend = 0;

  for (const doc of snap.docs) {
    const data = doc.data() as Record<string, unknown>;
    const occurredMs = pickReportDateMs(data, ["createdAt", "labelPurchasedAt", "paidAt"]);
    if (!occurredMs || !isInReportRange(new Date(occurredMs), from, to, allTime)) continue;
    const amount = Number(data.paymentAmount) || 0;
    totalSpend += amount;
    const rate =
      data.selectedRate && typeof data.selectedRate === "object"
        ? (data.selectedRate as Record<string, unknown>)
        : {};
    rows.push({
      purchaseId: doc.id,
      status: String(data.status || ""),
      paymentStatus: String(data.paymentStatus || ""),
      amount,
      currency: String(data.paymentCurrency || "USD"),
      carrier: rate.provider != null ? String(rate.provider) : "",
      service: rate.serviceLevel != null ? String(rate.serviceLevel) : "",
      tracking: data.trackingNumber != null ? String(data.trackingNumber) : "",
      date: isoDay(occurredMs),
    });
  }

  rows.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const label = "Buy Labels";
  const csv = buildSimpleCsv({
    label,
    periodLabel,
    clientUserName: input.clientUserName,
    includes: "Buy Labels purchases (not prep invoices)",
    metrics: [
      ["Purchases in period", String(rows.length)],
      ["Total payment amount", totalSpend.toFixed(2)],
    ],
    headers: [
      "Purchase ID",
      "Date",
      "Status",
      "Payment status",
      "Amount",
      "Currency",
      "Carrier",
      "Service",
      "Tracking",
    ],
    rows: rows.map((r) => [
      String(r.purchaseId || ""),
      String(r.date || ""),
      String(r.status || ""),
      String(r.paymentStatus || ""),
      Number(r.amount || 0).toFixed(2),
      String(r.currency || ""),
      String(r.carrier || ""),
      String(r.service || ""),
      String(r.tracking || ""),
    ]),
  });

  return {
    rows,
    rowCount: rows.length,
    metrics: { purchaseCount: rows.length, totalSpend },
    csv,
    periodLabel,
    label,
  };
}

/** Product returns. */
export async function buildLexiClientReturnsReport(input: {
  clientUserId: string;
  clientUserName: string;
  from: Date;
  to: Date;
  allTime?: boolean;
}): Promise<SimpleClientReport> {
  const allTime = input.allTime ?? false;
  const from = reportStartOfDay(input.from);
  const to = reportEndOfDay(input.to);
  const periodLabel = periodLabelFor(from, to, allTime);
  const snap = await adminDb().collection(`users/${input.clientUserId}/productReturns`).get();

  const rows: Array<Record<string, string | number | null>> = [];
  let units = 0;
  let closedCount = 0;
  let closedUnits = 0;
  let pendingCount = 0;

  for (const doc of snap.docs) {
    const data = doc.data() as Record<string, unknown>;
    const occurredMs = pickReportDateMs(data, ["requestedAt", "createdAt", "approvedAt", "completedAt"]);
    if (!occurredMs || !isInReportRange(new Date(occurredMs), from, to, allTime)) continue;
    const qty = Math.max(0, Number(data.quantity) || Number(data.requestedQuantity) || 0);
    units += qty;
    const status = String(data.status || "");
    const statusLc = status.toLowerCase();
    if (statusLc === "closed" || statusLc === "completed") {
      closedCount += 1;
      closedUnits += qty;
    }
    if (statusLc === "pending") pendingCount += 1;
    rows.push({
      requestId: doc.id,
      productName: String(data.productName || data.newProductName || "Return"),
      sku: data.sku != null ? String(data.sku) : "",
      quantity: qty,
      status,
      date: isoDay(occurredMs),
    });
  }

  rows.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const label = "Product returns";
  const csv = buildSimpleCsv({
    label,
    periodLabel,
    clientUserName: input.clientUserName,
    includes: "Product return requests (all statuses; closed counts listed separately)",
    metrics: [
      ["Return requests in period (all statuses)", String(rows.length)],
      ["Pending", String(pendingCount)],
      ["Closed/completed", String(closedCount)],
      ["Units requested (all)", String(units)],
      ["Units closed/completed", String(closedUnits)],
    ],
    headers: ["Request ID", "Product", "SKU", "Quantity", "Status", "Date"],
    rows: rows.map((r) => [
      String(r.requestId || ""),
      String(r.productName || ""),
      String(r.sku || ""),
      String(r.quantity ?? ""),
      String(r.status || ""),
      String(r.date || ""),
    ]),
  });

  return {
    rows,
    rowCount: rows.length,
    metrics: {
      returnCount: rows.length,
      units,
      pendingCount,
      closedCount,
      closedUnits,
    },
    csv,
    periodLabel,
    label,
  };
}

/** Dispose requests. */
export async function buildLexiClientDisposeReport(input: {
  clientUserId: string;
  clientUserName: string;
  from: Date;
  to: Date;
  allTime?: boolean;
}): Promise<SimpleClientReport> {
  const allTime = input.allTime ?? false;
  const from = reportStartOfDay(input.from);
  const to = reportEndOfDay(input.to);
  const periodLabel = periodLabelFor(from, to, allTime);
  const snap = await adminDb().collection(`users/${input.clientUserId}/disposeRequests`).get();

  const rows: Array<Record<string, string | number | null>> = [];
  let units = 0;
  let approvedCount = 0;
  let approvedUnits = 0;
  let pendingCount = 0;

  for (const doc of snap.docs) {
    const data = doc.data() as Record<string, unknown>;
    const occurredMs = pickReportDateMs(data, ["requestedAt", "createdAt", "approvedAt", "completedAt"]);
    if (!occurredMs || !isInReportRange(new Date(occurredMs), from, to, allTime)) continue;
    const qty = Math.max(0, Number(data.quantity) || 0);
    units += qty;
    const status = String(data.status || "");
    const statusLc = status.toLowerCase();
    if (statusLc === "approved" || statusLc === "completed") {
      approvedCount += 1;
      approvedUnits += qty;
    }
    if (statusLc === "pending") pendingCount += 1;
    rows.push({
      requestId: doc.id,
      productName: String(data.productName || "Dispose"),
      sku: data.sku != null ? String(data.sku) : "",
      quantity: qty,
      status,
      date: isoDay(occurredMs),
    });
  }

  rows.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const label = "Dispose";
  const csv = buildSimpleCsv({
    label,
    periodLabel,
    clientUserName: input.clientUserName,
    includes: "Dispose requests (all statuses; approved counts listed separately)",
    metrics: [
      ["Dispose requests in period (all statuses)", String(rows.length)],
      ["Pending", String(pendingCount)],
      ["Approved/completed", String(approvedCount)],
      ["Units (all)", String(units)],
      ["Units approved/completed", String(approvedUnits)],
    ],
    headers: ["Request ID", "Product", "SKU", "Quantity", "Status", "Date"],
    rows: rows.map((r) => [
      String(r.requestId || ""),
      String(r.productName || ""),
      String(r.sku || ""),
      String(r.quantity ?? ""),
      String(r.status || ""),
      String(r.date || ""),
    ]),
  });

  return {
    rows,
    rowCount: rows.length,
    metrics: {
      disposeCount: rows.length,
      units,
      pendingCount,
      approvedCount,
      approvedUnits,
    },
    csv,
    periodLabel,
    label,
  };
}

/** Restock history. */
export async function buildLexiClientRestockReport(input: {
  clientUserId: string;
  clientUserName: string;
  from: Date;
  to: Date;
  allTime?: boolean;
}): Promise<SimpleClientReport> {
  const allTime = input.allTime ?? false;
  const from = reportStartOfDay(input.from);
  const to = reportEndOfDay(input.to);
  const periodLabel = periodLabelFor(from, to, allTime);
  const snap = await adminDb().collection(`users/${input.clientUserId}/restockHistory`).get();

  const rows: Array<Record<string, string | number | null>> = [];
  let units = 0;

  for (const doc of snap.docs) {
    const data = doc.data() as Record<string, unknown>;
    const occurredMs = pickReportDateMs(data, ["restockedAt", "createdAt", "date"]);
    if (!occurredMs || !isInReportRange(new Date(occurredMs), from, to, allTime)) continue;
    const qty = Math.max(0, Number(data.restockedQuantity) || Number(data.quantity) || 0);
    units += qty;
    rows.push({
      id: doc.id,
      productName: String(data.productName || "Restock"),
      sku: data.sku != null ? String(data.sku) : "",
      restockedQuantity: qty,
      newQuantity: data.newQuantity != null ? Number(data.newQuantity) || 0 : null,
      restockedBy: data.restockedBy != null ? String(data.restockedBy) : "",
      date: isoDay(occurredMs),
    });
  }

  rows.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const label = "Restock";
  const csv = buildSimpleCsv({
    label,
    periodLabel,
    clientUserName: input.clientUserName,
    includes: "Restock history entries only",
    metrics: [
      ["Restock events in period", String(rows.length)],
      ["Units restocked", String(units)],
    ],
    headers: ["ID", "Product", "SKU", "Restocked qty", "New qty", "By", "Date"],
    rows: rows.map((r) => [
      String(r.id || ""),
      String(r.productName || ""),
      String(r.sku || ""),
      String(r.restockedQuantity ?? ""),
      r.newQuantity != null ? String(r.newQuantity) : "",
      String(r.restockedBy || ""),
      String(r.date || ""),
    ]),
  });

  return {
    rows,
    rowCount: rows.length,
    metrics: { restockCount: rows.length, units },
    csv,
    periodLabel,
    label,
  };
}

/**
 * Affiliate / commission rows linked to this client (as referred client)
 * or earned by this uid as commission agent.
 */
export async function buildLexiClientAffiliateReport(input: {
  clientUserId: string;
  clientUserName: string;
  from: Date;
  to: Date;
  allTime?: boolean;
}): Promise<SimpleClientReport> {
  const allTime = input.allTime ?? false;
  const from = reportStartOfDay(input.from);
  const to = reportEndOfDay(input.to);
  const periodLabel = periodLabelFor(from, to, allTime);
  const uid = input.clientUserId;
  const snap = await adminDb().collection("commissions").get();

  const rows: Array<Record<string, string | number | null>> = [];
  let totalEarned = 0;
  let totalPending = 0;
  let totalPaid = 0;

  for (const doc of snap.docs) {
    const data = doc.data() as Record<string, unknown>;
    const clientId = String(data.clientId || data.userId || "").trim();
    const agentId = String(data.agentId || data.commissionAgentId || "").trim();
    if (clientId !== uid && agentId !== uid) continue;

    const occurredMs = pickReportDateMs(data, ["createdAt", "paidAt", "date"]);
    if (!occurredMs || !isInReportRange(new Date(occurredMs), from, to, allTime)) continue;

    const amount = Number(data.commissionAmount) || 0;
    const status = String(data.status || "");
    totalEarned += amount;
    if (/paid/i.test(status)) totalPaid += amount;
    else totalPending += amount;

    rows.push({
      id: doc.id,
      role: agentId === uid ? "agent" : "referred_client",
      invoiceNumber: data.invoiceNumber != null ? String(data.invoiceNumber) : "",
      invoiceAmount: Number(data.invoiceAmount) || 0,
      commissionAmount: amount,
      commissionRate: data.commissionRate != null ? Number(data.commissionRate) || 0 : null,
      status,
      date: isoDay(occurredMs),
    });
  }

  rows.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
  const label = "Affiliate / commission";
  const csv = buildSimpleCsv({
    label,
    periodLabel,
    clientUserName: input.clientUserName,
    includes: "Commission rows where you are the agent or the referred client",
    metrics: [
      ["Commission rows in period", String(rows.length)],
      ["Total commission", totalEarned.toFixed(2)],
      ["Pending", totalPending.toFixed(2)],
      ["Paid", totalPaid.toFixed(2)],
    ],
    headers: [
      "ID",
      "Role",
      "Invoice #",
      "Invoice amount",
      "Commission",
      "Rate %",
      "Status",
      "Date",
    ],
    rows: rows.map((r) => [
      String(r.id || ""),
      String(r.role || ""),
      String(r.invoiceNumber || ""),
      Number(r.invoiceAmount || 0).toFixed(2),
      Number(r.commissionAmount || 0).toFixed(2),
      r.commissionRate != null ? String(r.commissionRate) : "",
      String(r.status || ""),
      String(r.date || ""),
    ]),
  });

  return {
    rows,
    rowCount: rows.length,
    metrics: { commissionCount: rows.length, totalEarned, totalPending, totalPaid },
    csv,
    periodLabel,
    label,
  };
}
