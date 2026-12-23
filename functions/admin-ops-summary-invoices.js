/**
 * Unpaid invoices for one admin summary window.
 * An invoice mentioned once is skipped by later summaries.
 */

function toMs(value) {
  if (!value) return 0;
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value === "string") {
    const t = new Date(value).getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  if (typeof value.toMillis === "function") return value.toMillis();
  if (typeof value.seconds === "number") return value.seconds * 1000;
  return 0;
}

function ymdFromMs(ms, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (type) => parts.find((part) => part.type === type)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function addMonths(ymd, delta) {
  const [year, month, day] = ymd.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + delta, day));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function windowDates(startMs, endMs, timeZone) {
  const dates = new Set();
  let cursor = startMs;
  while (cursor < endMs) {
    dates.add(ymdFromMs(cursor, timeZone));
    cursor += 12 * 60 * 60 * 1000;
  }
  dates.add(ymdFromMs(Math.max(endMs - 1, startMs), timeZone));
  return dates;
}

function invoiceUnpaidSince(data, timeZone) {
  const created = toMs(data.createdAt);
  if (created) return ymdFromMs(created, timeZone);
  const date = String(data.date || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const due = String(data.dueDate || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : "";
}

async function collectSummaryInvoices(db, startMs, endMs, names) {
  const timeZone = "America/New_York";
  const dates = windowDates(startMs, endMs, timeZone);
  let snap;
  try {
    snap = await db.collectionGroup("invoices").where("status", "in", ["pending", "Pending"]).get();
  } catch (err) {
    console.error("[admin-ops-summary] pending invoice query failed:", err?.message || err);
    return [];
  }

  const rows = [];
  for (const doc of snap.docs) {
    if (!/^users\/[^/]+\/invoices\//.test(doc.ref.path)) continue;
    const data = doc.data() || {};
    if (data.opsSummaryCountedSlotId) continue;
    const userId = String(data.userId || doc.ref.path.split("/")[1] || "").trim();
    const dueDate = String(data.dueDate || "").trim() || null;
    const createdMs = toMs(data.createdAt);
    const anchor = invoiceUnpaidSince(data, timeZone);
    const twoMonthDate = anchor ? addMonths(anchor, 2) : "";
    let reason = null;
    if (dueDate && dates.has(dueDate)) reason = "due";
    else if (twoMonthDate && dates.has(twoMonthDate)) reason = "unpaid_2_months";
    else if (createdMs >= startMs && createdMs < endMs) reason = "unpaid";
    if (!reason) continue;
    rows.push({
      id: doc.id,
      path: doc.ref.path,
      userId,
      clientName: names.get(userId) || String(data.soldTo?.name || userId || "Client"),
      invoiceNumber: String(data.invoiceNumber || doc.id),
      dueDate,
      amount: Number(data.grandTotal) || 0,
      reason,
    });
  }
  return rows;
}

async function markSummaryInvoicesCounted(db, admin, slotId, invoices) {
  if (!invoices.length) return;
  for (let i = 0; i < invoices.length; i += 400) {
    const batch = db.batch();
    for (const row of invoices.slice(i, i + 400)) {
      if (!row.path) continue;
      batch.set(
        db.doc(row.path),
        {
          opsSummaryCountedSlotId: slotId,
          opsSummaryCountedAt: admin.firestore.FieldValue.serverTimestamp(),
          opsSummaryCountedReason: row.reason,
        },
        { merge: true }
      );
    }
    await batch.commit();
  }
}

module.exports = { collectSummaryInvoices, markSummaryInvoicesCounted };
