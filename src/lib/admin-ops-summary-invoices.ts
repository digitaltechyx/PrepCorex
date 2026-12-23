import type { Firestore } from "firebase-admin/firestore";
import { FieldValue } from "firebase-admin/firestore";
import { getCalendarPartsInNJ } from "@/lib/nj-date";
import type { AdminOpsSummaryInvoiceReason, AdminOpsSummaryInvoiceRow } from "@/lib/admin-ops-summary-types";

function toMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string") {
    const t = new Date(value).getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  if (typeof value === "object" && value !== null) {
    const rec = value as { toMillis?: () => number; seconds?: number };
    if (typeof rec.toMillis === "function") return rec.toMillis();
    if (typeof rec.seconds === "number") return rec.seconds * 1000;
  }
  return 0;
}

function ymdFromMs(ms: number): string {
  const parts = getCalendarPartsInNJ(new Date(ms));
  return `${parts.year}-${String(parts.month).padStart(2, "0")}-${String(parts.day).padStart(2, "0")}`;
}

function addMonths(ymd: string, delta: number): string {
  const [year, month, day] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + delta, day));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function windowDates(startMs: number, endMs: number): Set<string> {
  const dates = new Set<string>();
  let cursor = startMs;
  while (cursor < endMs) {
    dates.add(ymdFromMs(cursor));
    cursor += 12 * 60 * 60 * 1000;
  }
  dates.add(ymdFromMs(Math.max(endMs - 1, startMs)));
  return dates;
}

function invoiceUnpaidSince(data: Record<string, unknown>): string {
  const created = toMs(data.createdAt);
  if (created) return ymdFromMs(created);
  const date = String(data.date || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const due = String(data.dueDate || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : "";
}

export async function collectSummaryInvoices(
  db: Firestore,
  startMs: number,
  endMs: number,
  names: Map<string, string>
): Promise<Array<AdminOpsSummaryInvoiceRow & { path: string }>> {
  const dates = windowDates(startMs, endMs);
  let snap;
  try {
    snap = await db.collectionGroup("invoices").where("status", "in", ["pending", "Pending"]).get();
  } catch (err) {
    console.error("[admin-ops-summary] pending invoice query failed", err);
    return [];
  }

  const rows: Array<AdminOpsSummaryInvoiceRow & { path: string }> = [];
  for (const doc of snap.docs) {
    if (!/^users\/[^/]+\/invoices\//.test(doc.ref.path)) continue;
    const data = (doc.data() || {}) as Record<string, unknown>;
    if (data.opsSummaryCountedSlotId) continue;
    const userId = String(data.userId || doc.ref.path.split("/")[1] || "").trim();
    const dueDate = String(data.dueDate || "").trim() || null;
    const createdMs = toMs(data.createdAt);
    const anchor = invoiceUnpaidSince(data);
    const twoMonthDate = anchor ? addMonths(anchor, 2) : "";
    let reason: AdminOpsSummaryInvoiceReason | null = null;
    if (dueDate && dates.has(dueDate)) reason = "due";
    else if (twoMonthDate && dates.has(twoMonthDate)) reason = "unpaid_2_months";
    else if (createdMs >= startMs && createdMs < endMs) reason = "unpaid";
    if (!reason) continue;
    const soldTo = data.soldTo as { name?: string } | undefined;
    rows.push({
      id: doc.id,
      path: doc.ref.path,
      userId,
      clientName: names.get(userId) || String(soldTo?.name || userId || "Client"),
      invoiceNumber: String(data.invoiceNumber || doc.id),
      dueDate,
      amount: Number(data.grandTotal) || 0,
      reason,
    });
  }
  return rows;
}

export async function markSummaryInvoicesCounted(
  db: Firestore,
  slotId: string,
  invoices: Array<{ path: string; reason: AdminOpsSummaryInvoiceReason }>
): Promise<void> {
  if (!invoices.length) return;
  for (let i = 0; i < invoices.length; i += 400) {
    const batch = db.batch();
    for (const row of invoices.slice(i, i + 400)) {
      if (!row.path) continue;
      batch.set(
        db.doc(row.path),
        {
          opsSummaryCountedSlotId: slotId,
          opsSummaryCountedAt: FieldValue.serverTimestamp(),
          opsSummaryCountedReason: row.reason,
        },
        { merge: true }
      );
    }
    await batch.commit();
  }
}
