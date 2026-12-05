import {
  endOfMonth,
  format,
  startOfMonth,
  startOfYear,
  subDays,
  subMonths,
} from "date-fns";
import { resolveLexiClient, assertLexiCanManageClient } from "@/lib/lexi/access";
import { buildAdminReportCsv } from "@/lib/admin-reports-csv";
import { filterActivitiesByReportType, moduleLabel } from "@/lib/admin-reports-modules";
import { buildAdminReport } from "@/lib/admin-reports-server";
import type { AdminReportType } from "@/lib/admin-reports-types";
import {
  buildLexiClientAffiliateReport,
  buildLexiClientBuyLabelsReport,
  buildLexiClientDisposeReport,
  buildLexiClientInboundReport,
  buildLexiClientInventoryReport,
  buildLexiClientInvoiceReport,
  buildLexiClientOutboundReport,
  buildLexiClientRestockReport,
  buildLexiClientReturnsReport,
} from "@/lib/lexi/lexi-client-module-report";
import type { LexiReportAttachment } from "@/lib/lexi/types";
import type { UserProfile } from "@/types";

const REPORT_TYPES = new Set<AdminReportType>([
  "overview",
  "full",
  "financial",
  "commission",
  "client_activity",
  "operations",
  "inbound",
  "outbound",
  "returns",
  "dispose",
  "audit",
]);

/** Normalize client Lexi reportType aliases to a canonical key. */
function normalizeClientReportType(raw: string): string {
  const t = String(raw || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (t === "stock" || t === "inventory_products") return "inventory";
  if (
    t === "invoice" ||
    t === "invoices" ||
    t === "monthly_invoice" ||
    t === "monthly_invoices" ||
    t === "billing"
  ) {
    return "invoices";
  }
  if (t === "buy_label" || t === "buy_labels" || t === "labels" || t === "label_purchases") {
    return "buy_labels";
  }
  if (t === "product_return" || t === "product_returns" || t === "return") return "returns";
  if (t === "disposed" || t === "disposal") return "dispose";
  if (t === "restock_history" || t === "restocks") return "restock";
  if (t === "affiliate" || t === "affiliates" || t === "commission" || t === "commissions") {
    return "affiliate";
  }
  if (t === "shipped" || t === "shipments") return "outbound";
  return t;
}

function wrapSimpleClientReport(
  reportType: string,
  built: {
    label: string;
    periodLabel: string;
    rowCount: number;
    metrics: Record<string, number | string>;
    csv: string;
    rows: Array<Record<string, unknown>>;
  },
  scopeName: string,
  scopeId: string
): { summary: Record<string, unknown>; report: LexiReportAttachment } {
  const filename = `lexi-${reportType}-${scopeName || scopeId}-${Date.now()}.csv`.replace(
    /\s+/g,
    "-"
  );
  const isEmpty = built.rowCount === 0;
  return {
    summary: {
      reportType,
      label: built.label,
      period: built.periodLabel,
      scope: scopeName || scopeId,
      scopeClientId: scopeId,
      activityRowCount: built.rowCount,
      rowCount: built.rowCount,
      ...built.metrics,
      sampleRows: built.rows.slice(0, 10),
      sampleOnly: true,
      sampleLimit: 10,
      isEmpty,
      accuracyRule:
        reportType === "invoices"
          ? "For amount to pay / unpaid / pending invoices: cite pendingInvoiceCount + totalPendingAmount. Also totalBilled/totalPaid/invoiceCount when useful. sampleRows are illustrations only. Never invent numbers. Never mention CRM draft billing."
          : "Cite ONLY named metric fields (rowCount, invoiceCount, returnCount, etc.). sampleRows are illustrations — never treat sample length as the total. Never invent numbers.",
      note: isEmpty
        ? `No ${built.label.toLowerCase()} rows in ${built.periodLabel}.`
        : reportType === "invoices"
          ? `Found ${built.rowCount} invoice(s) in ${built.periodLabel}. For balance due use totalPendingAmount (${String(built.metrics.totalPendingAmount ?? 0)}) across pendingInvoiceCount (${String(built.metrics.pendingInvoiceCount ?? 0)}) unpaid invoice(s). CSV ready.`
          : `Found ${built.rowCount} ${built.label.toLowerCase()} row(s) in ${built.periodLabel}. CSV is ready — do NOT say there are no records. Do NOT use sampleRows length as the total.`,
    },
    report: {
      title: `${built.label} — ${built.periodLabel}`,
      filename,
      csv: built.csv,
    },
  };
}

const MONTH_ALIASES: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

function parseFlexibleDate(raw: string, endOfDay: boolean): Date | null {
  const value = String(raw || "").trim();
  if (!value) return null;

  // YYYY-MM-DD as local calendar date (avoid UTC shift from Date.parse)
  const ymd = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (ymd) {
    const d = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
    if (!Number.isNaN(d.getTime())) {
      return endOfDay
        ? new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999)
        : new Date(d.getFullYear(), d.getMonth(), d.getDate());
    }
  }

  // YYYY-MM
  const ym = value.match(/^(\d{4})-(\d{1,2})$/);
  if (ym) {
    const year = Number(ym[1]);
    const month = Number(ym[2]) - 1;
    if (month >= 0 && month <= 11) {
      const d = new Date(year, month, 1);
      return endOfDay ? endOfMonth(d) : startOfMonth(d);
    }
  }

  return null;
}

function defaultReportYear(months: number[], explicitYear?: number): number {
  const now = new Date();
  if (explicitYear != null && Number.isFinite(explicitYear)) return explicitYear;
  let y = now.getFullYear();
  // If no year and the month is still ahead of "now", use previous year
  // (e.g. in Jan 2027, "December" means Dec 2026).
  if (months.length > 0) {
    const latestAsked = Math.max(...months);
    if (latestAsked > now.getMonth()) y = now.getFullYear() - 1;
  }
  return y;
}

/** Parse "sep1", "sep-1", "september 1" style tokens. */
function parseMonthDayChunk(
  monthToken: string,
  dayToken?: string
): { month: number; day: number | null } | null {
  const rawMonth = String(monthToken || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z]/g, "");
  // Combined "sep1" / "dec5"
  const combined = String(monthToken || "")
    .trim()
    .toLowerCase()
    .match(/^([a-z]+)[\s\/\-_.]*(\d{1,2})$/);
  const monthName = combined?.[1] || rawMonth;
  const dayFromCombined = combined?.[2];
  const month = MONTH_ALIASES[monthName];
  if (month == null) return null;
  const dayRaw = dayToken || dayFromCombined;
  if (!dayRaw) return { month, day: null };
  const day = Number(dayRaw);
  if (!Number.isFinite(day) || day < 1 || day > 31) return { month, day: null };
  return { month, day };
}

/**
 * Parse day/month ranges like "sep1 to dec 5", "sep 1 - december 5 2026",
 * "from september 1 through dec 5".
 */
function resolveDayRangePhrase(period?: string): { from: Date; to: Date; label: string } | null {
  const raw = String(period || "").trim().toLowerCase();
  if (!raw) return null;

  const range = raw.match(
    /(?:from\s+)?([a-z]{3,9}\d{0,2}|[a-z]{3,9})[\s\/\-_.]*(\d{1,2})?\s*(?:to|through|thru|-|–|—)\s*([a-z]{3,9}\d{0,2}|[a-z]{3,9})[\s\/\-_.]*(\d{1,2})?(?:\s*,?\s*(\d{4}))?/
  );
  if (!range) return null;

  const start = parseMonthDayChunk(range[1], range[2]);
  const end = parseMonthDayChunk(range[3], range[4]);
  if (!start || !end) return null;

  const yearToken = range[5] ? Number(range[5]) : undefined;
  const y = defaultReportYear([start.month, end.month], yearToken);

  const fromDay = start.day ?? 1;
  const from = new Date(y, start.month, fromDay);
  let to: Date;
  if (end.day != null) {
    to = new Date(y, end.month, end.day, 23, 59, 59, 999);
  } else {
    to = endOfMonth(new Date(y, end.month, 1));
  }
  // Cross-year range when end month is before start and no explicit year (rare).
  if (to < from && yearToken == null) {
    to = new Date(to.getFullYear() + 1, to.getMonth(), to.getDate(), 23, 59, 59, 999);
  }
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) return null;

  return {
    from,
    to,
    label: `${format(from, "MMM d yyyy")} - ${format(to, "MMM d yyyy")}`,
  };
}

function resolveNamedMonth(period?: string): { from: Date; to: Date; label: string } | null {
  const raw = String(period || "").trim().toLowerCase();
  if (!raw) return null;

  const dayRange = resolveDayRangePhrase(raw);
  if (dayRange) return dayRange;

  // 2026-09 or 2026-9
  const ym = raw.match(/^(\d{4})-(\d{1,2})$/);
  if (ym) {
    const year = Number(ym[1]);
    const month = Number(ym[2]) - 1;
    if (month >= 0 && month <= 11) {
      const d = new Date(year, month, 1);
      return {
        from: startOfMonth(d),
        to: endOfMonth(d),
        label: format(d, "MMMM yyyy"),
      };
    }
  }

  // "september", "sep and october", "sep-oct 2026", "october 2026"
  const parts = raw.replace(/[_/,]+/g, " ").split(/\s+/).filter(Boolean);
  let year: number | undefined;
  const months: number[] = [];
  for (const part of parts) {
    if (/^\d{4}$/.test(part)) {
      year = Number(part);
      continue;
    }
    // Allow "sep1" inside a month-only phrase to mean September
    const md = parseMonthDayChunk(part);
    if (md) {
      months.push(md.month);
      continue;
    }
    if (MONTH_ALIASES[part] != null) months.push(MONTH_ALIASES[part]);
  }
  if (months.length === 0) return null;
  const y = defaultReportYear(months, year);
  const startMonth = Math.min(...months);
  const endMonth = Math.max(...months);
  const from = startOfMonth(new Date(y, startMonth, 1));
  const to = endOfMonth(new Date(y, endMonth, 1));
  const label =
    startMonth === endMonth
      ? format(from, "MMMM yyyy")
      : `${format(from, "MMM yyyy")} - ${format(to, "MMM yyyy")}`;
  return { from, to, label };
}

function resolvePeriod(period?: string, fromIso?: string, toIso?: string): {
  from: Date;
  to: Date;
  allTime: boolean;
  label: string;
} {
  const now = new Date();
  const periodRaw = String(period || "").trim();
  const periodKey = periodRaw.toLowerCase();

  const relativeKeys = new Set([
    "all_time",
    "today",
    "last_7_days",
    "last_30_days",
    "last_month",
    "this_year",
    "this_month",
  ]);

  // Relative presets always win (ignore stale from/to from the model).
  if (relativeKeys.has(periodKey)) {
    switch (periodKey) {
      case "all_time":
        return { from: new Date(2020, 0, 1), to: now, allTime: true, label: "All time" };
      case "today":
        return { from: now, to: now, allTime: false, label: "Today" };
      case "last_7_days":
        return { from: subDays(now, 6), to: now, allTime: false, label: "Last 7 days" };
      case "last_30_days":
        return { from: subDays(now, 29), to: now, allTime: false, label: "Last 30 days" };
      case "last_month": {
        const d = subMonths(now, 1);
        return {
          from: startOfMonth(d),
          to: endOfMonth(d),
          allTime: false,
          label: format(d, "MMMM yyyy"),
        };
      }
      case "this_year":
        return {
          from: startOfYear(now),
          to: now,
          allTime: false,
          label: `This year through ${format(now, "MMM d yyyy")} (MTD-style)`,
        };
      case "this_month":
      default:
        return {
          from: startOfMonth(now),
          to: now,
          allTime: false,
          label: `${format(now, "MMMM yyyy")} through ${format(now, "MMM d")} (month to date)`,
        };
    }
  }

  // Explicit from+to (custom ranges like sep 1 → dec 5) beat a vague month-only period
  // so the model cannot shrink "sep1 to dec 5" into only September.
  if (fromIso && toIso) {
    let from = parseFlexibleDate(String(fromIso), false);
    let to = parseFlexibleDate(String(toIso), true);
    // Guard: model sometimes invents an old year (2023) when the user omitted the year.
    if (from && to) {
      const currentYear = now.getFullYear();
      if (
        from.getFullYear() < currentYear - 1 &&
        to.getFullYear() < currentYear - 1 &&
        !/\d{4}/.test(periodRaw)
      ) {
        from = new Date(currentYear, from.getMonth(), from.getDate());
        to = new Date(
          currentYear,
          to.getMonth(),
          to.getDate(),
          23,
          59,
          59,
          999
        );
      }
      if (!Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime())) {
        return {
          from,
          to,
          allTime: false,
          // Avoid commas in the label so Excel CSV columns don't split the period.
          label: `${format(from, "MMM d yyyy")} - ${format(to, "MMM d yyyy")}`,
        };
      }
    }
  }

  const named = resolveNamedMonth(periodRaw || undefined);
  if (named) {
    return { ...named, allTime: false };
  }

  if (fromIso || toIso) {
    const from = parseFlexibleDate(String(fromIso || ""), false);
    const to = parseFlexibleDate(String(toIso || fromIso || ""), true);
    if (from && to && !Number.isNaN(from.getTime()) && !Number.isNaN(to.getTime())) {
      return {
        from,
        to,
        allTime: false,
        label: `${format(from, "MMM d yyyy")} - ${format(to, "MMM d yyyy")}`,
      };
    }
  }

  // Default: month to date
  return {
    from: startOfMonth(now),
    to: now,
    allTime: false,
    label: `${format(now, "MMMM yyyy")} through ${format(now, "MMM d")} (month to date)`,
  };
}

export async function lexiGenerateReport(
  adminProfile: UserProfile,
  args: {
    reportType?: string;
    period?: string;
    from?: string;
    to?: string;
    clientUserId?: string;
    clientUserName?: string;
  }
): Promise<{ summary: Record<string, unknown>; report: LexiReportAttachment }> {
  const rawType = normalizeClientReportType(String(args.reportType || "overview"));
  const period = resolvePeriod(args.period, args.from, args.to);

  let clientId: string | undefined;
  let clientName: string | undefined;
  if (args.clientUserId || args.clientUserName) {
    const client = await resolveLexiClient(
      adminProfile,
      String(args.clientUserId ?? ""),
      args.clientUserName
    );
    await assertLexiCanManageClient(adminProfile, client.uid);
    clientId = client.uid;
    clientName = client.name;
  }

  if (rawType === "inventory") {
    if (!clientId) {
      throw new Error("Inventory/stock reports need a client. Ask which client, then generate again.");
    }

    // Period-aware inventory-only export (Inventory table). Never mixes inbound requests.
    const inventory = await buildLexiClientInventoryReport({
      clientUserId: clientId,
      clientUserName: clientName || clientId,
      from: period.from,
      to: period.to,
      allTime: period.allTime,
    });
    const filename = `lexi-inventory-${clientName || clientId}-${Date.now()}.csv`.replace(/\s+/g, "-");
    return {
      summary: {
        reportType: "inventory",
        label: "Inventory",
        scope: clientName,
        period: inventory.periodLabel,
        rowCount: inventory.rowCount,
        activityRowCount: inventory.rowCount,
        unitsOnHandInPeriod: inventory.unitsOnHandInPeriod,
        unitsOnHandInPeriodMeaning:
          "Current quantity of warehouse products whose dateAdded or receivingDate falls in the period — not units received during the period.",
        currentStockOnHand: inventory.currentStockOnHand,
        includes: "warehouse_inventory_only_excludes_marketplace_other_resources",
        excludes: "inbound_requests",
        sampleRows: inventory.rows.slice(0, 10).map((row) => ({
          productName: row.productName,
          sku: row.sku,
          quantity: row.quantity,
          dateAdded: row.dateAdded,
          receivingDate: row.receivingDate,
        })),
        sampleOnly: true,
        sampleLimit: 10,
        isEmpty: inventory.rowCount === 0,
        accuracyRule:
          "Cite rowCount, unitsOnHandInPeriod, currentStockOnHand only. sampleRows are illustrations — never treat sample length as totals.",
        note:
          inventory.rowCount > 0
            ? `Found ${inventory.rowCount} warehouse inventory product(s) in ${inventory.periodLabel}. CSV is warehouse-only (excludes marketplace Other Resources; no inbound requests). Do NOT say there are no records. Do NOT use sampleRows length as the total.`
            : `No warehouse inventory products matched ${inventory.periodLabel}. Current warehouse stock on hand is ${inventory.currentStockOnHand}.`,
      },
      report: {
        title: `Inventory — ${inventory.periodLabel}`,
        filename,
        csv: inventory.csv,
      },
    };
  }

  // Client-scoped module reports (accurate path collections — not empty collectionGroup admin scans).
  if (clientId) {
    const scopeName = clientName || clientId;
    const common = {
      clientUserId: clientId,
      clientUserName: scopeName,
      from: period.from,
      to: period.to,
      allTime: period.allTime,
    };

    if (rawType === "inbound") {
      const inbound = await buildLexiClientInboundReport(common);
      const activityRowCount = inbound.rows.length;
      const isEmpty = activityRowCount === 0;
      const filename = `lexi-inbound-${scopeName}-${Date.now()}.csv`.replace(/\s+/g, "-");
      return {
        summary: {
          reportType: "inbound",
          label: "Inbound",
          period: inbound.periodLabel,
          scope: scopeName,
          scopeClientId: clientId,
          activityRowCount,
          inventoryRequests: inbound.inventoryRequestCount,
          pendingRequests: inbound.pendingRequestCount,
          approvedOrCompletedRequests: inbound.approvedRequestCount,
          unitsReceived: inbound.unitsReceived,
          currentStockOnHand: inbound.currentStockOnHand,
          currentStockOnHandScope: "warehouse_inventory_only",
          includes: "inbound_requests_only",
          excludes: "inventory_table_products",
          sampleActivities: inbound.rows.slice(0, 10).map((row) => ({
            type: row.type,
            description: row.description,
            sku: row.sku,
            quantity: row.quantity,
            status: row.status,
            occurredAt: row.occurredAt,
            dateAdded: row.dateAdded,
            receivingDate: row.receivingDate,
          })),
          sampleOnly: true,
          sampleLimit: 10,
          isEmpty,
          accuracyRule:
            "Lead with inventoryRequests / unitsReceived. currentStockOnHand is warehouse stock context only — not inbound units. Never use sampleActivities length as the total.",
          note: isEmpty
            ? `No inbound requests in ${inbound.periodLabel}. Current warehouse stock on hand is ${inbound.currentStockOnHand}. If they wanted Inventory table products, use reportType inventory.`
            : `Found ${inbound.inventoryRequestCount} inbound request(s) in ${inbound.periodLabel} (${inbound.pendingRequestCount} pending, ${inbound.approvedRequestCount} approved/completed; ${inbound.unitsReceived} units received). CSV is inbound-requests-only. Do NOT say there are no records.`,
        },
        report: {
          title: `Inbound requests — ${inbound.periodLabel}`,
          filename,
          csv: inbound.csv,
        },
      };
    }

    if (rawType === "outbound") {
      const outbound = await buildLexiClientOutboundReport(common);
      const activityRowCount = outbound.rows.length;
      const isEmpty = activityRowCount === 0;
      const filename = `lexi-outbound-${scopeName}-${Date.now()}.csv`.replace(/\s+/g, "-");
      return {
        summary: {
          reportType: "outbound",
          label: "Outbound",
          period: outbound.periodLabel,
          scope: scopeName,
          scopeClientId: clientId,
          activityRowCount,
          shippedCount: outbound.shippedCount,
          unitsShipped: outbound.unitsShipped,
          shipmentRequests: outbound.shipmentRequestCount,
          sampleActivities: outbound.rows.slice(0, 10).map((row) => ({
            type: row.type,
            description: row.description,
            sku: row.sku,
            quantity: row.quantity,
            status: row.status,
            occurredAt: row.occurredAt,
          })),
          sampleOnly: true,
          sampleLimit: 10,
          isEmpty,
          accuracyRule:
            "Lead with shippedCount and unitsShipped for shipped totals; shipmentRequests is separate. activityRowCount = shipped + requests combined — do not call that 'shipments'. Never use sampleActivities length as the total.",
          note: isEmpty
            ? `No outbound activity in ${outbound.periodLabel}.`
            : `Found ${outbound.shippedCount} shipped order(s) (${outbound.unitsShipped} units) and ${outbound.shipmentRequestCount} shipment request(s) in ${outbound.periodLabel}. Do NOT report activityRowCount (${activityRowCount}) as shipped orders alone.`,
        },
        report: {
          title: `Outbound — ${outbound.periodLabel}`,
          filename,
          csv: outbound.csv,
        },
      };
    }

    if (rawType === "invoices") {
      return wrapSimpleClientReport(
        "invoices",
        await buildLexiClientInvoiceReport(common),
        scopeName,
        clientId
      );
    }
    if (rawType === "buy_labels") {
      return wrapSimpleClientReport(
        "buy_labels",
        await buildLexiClientBuyLabelsReport(common),
        scopeName,
        clientId
      );
    }
    if (rawType === "returns") {
      return wrapSimpleClientReport(
        "returns",
        await buildLexiClientReturnsReport(common),
        scopeName,
        clientId
      );
    }
    if (rawType === "dispose") {
      return wrapSimpleClientReport(
        "dispose",
        await buildLexiClientDisposeReport(common),
        scopeName,
        clientId
      );
    }
    if (rawType === "restock") {
      return wrapSimpleClientReport(
        "restock",
        await buildLexiClientRestockReport(common),
        scopeName,
        clientId
      );
    }
    if (rawType === "affiliate") {
      return wrapSimpleClientReport(
        "affiliate",
        await buildLexiClientAffiliateReport(common),
        scopeName,
        clientId
      );
    }
  }

  // These have no accurate all-client admin path — require a client instead of
  // silently falling through to overview numbers.
  const clientRequiredTypes = new Set(["inventory", "buy_labels", "restock", "affiliate"]);
  if (clientRequiredTypes.has(rawType) && !clientId) {
    throw new Error(
      `${rawType} reports need a client. Ask which client (name or uid), then call generate_report again with clientUserId.`
    );
  }

  const reportType: AdminReportType = REPORT_TYPES.has(rawType as AdminReportType)
    ? (rawType as AdminReportType)
    : rawType === "affiliate"
      ? "commission"
      : rawType === "invoices"
        ? "financial"
        : "overview";

  const summary = await buildAdminReport({
    from: period.from,
    to: period.to,
    allTime: period.allTime,
    clientId,
    reportType,
    callerUid: String(adminProfile.uid ?? ""),
  });

  const moduleActivities = filterActivitiesByReportType(summary.rows.activities, reportType);
  const activityRowCount =
    reportType === "inbound" ||
    reportType === "outbound" ||
    reportType === "returns" ||
    reportType === "dispose"
      ? moduleActivities.length
      : summary.rows.activities.length;

  const csv = buildAdminReportCsv(summary, reportType);
  const scope = summary.scope.allClients ? "all-clients" : summary.scope.clientName || "client";
  const filename = `lexi-${reportType}-${scope}-${Date.now()}.csv`.replace(/\s+/g, "-");
  const financialHasRows =
    (summary.financial?.invoiceCount ?? 0) > 0 || (summary.financial?.commissionCount ?? 0) > 0;
  const isEmpty =
    reportType === "financial" || reportType === "commission"
      ? !financialHasRows
      : activityRowCount === 0 &&
        summary.clientActivity.inventoryRequests === 0 &&
        !financialHasRows;

  return {
    summary: {
      reportType,
      label: moduleLabel(reportType),
      period: summary.period.label,
      periodFrom: summary.period.from,
      periodTo: summary.period.to,
      scope: summary.scope.allClients ? "All clients" : summary.scope.clientName || clientName || clientId,
      scopeClientId: summary.scope.clientId || clientId || null,
      activityRowCount,
      inventoryRequests: summary.clientActivity.inventoryRequests,
      unitsReceived: summary.clientActivity.lifetimeInboundReceived,
      unitsShipped: summary.clientActivity.unitsShipped,
      shipmentRequests: summary.clientActivity.shipmentRequests,
      currentStockOnHand: summary.clientActivity.currentStockOnHand,
      financial: summary.financial,
      activity: summary.clientActivity,
      sampleActivities: moduleActivities.slice(0, 8).map((row) => ({
        type: row.type,
        description: row.description,
        quantity: row.quantity ?? null,
        status: row.status ?? null,
        occurredAt: row.occurredAt,
      })),
      sampleOnly: true,
      sampleLimit: 8,
      isEmpty,
      accuracyRule:
        "Cite only named metric fields for this reportType. sampleActivities are illustrations — never treat sample length as totals. For inbound, rows are inventory requests only (not Inventory table products).",
      note: isEmpty
        ? `No ${moduleLabel(reportType).toLowerCase()} activity rows in ${summary.period.label} for this scope. CSV still attached (headers/summary only).`
        : `Found ${activityRowCount} activity row(s) in ${summary.period.label}. CSV is ready to download. Summarize these numbers — do NOT say there are no records. Do NOT use sampleActivities length as the total.`,
    },
    report: {
      title: `${moduleLabel(reportType)} — ${summary.period.label}`,
      filename,
      csv,
    },
  };
}
