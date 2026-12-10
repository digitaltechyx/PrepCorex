import type { InboundReceivedByTrackingEntry } from "@/types";

function asTracking(v: unknown): string {
  return String(v ?? "").trim();
}

export function normalizeReceivedByTracking(
  entries: InboundReceivedByTrackingEntry[] | null | undefined
): InboundReceivedByTrackingEntry[] {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const byKey = new Map<string, InboundReceivedByTrackingEntry>();
  for (const entry of entries) {
    const trackingNumber = asTracking(entry?.trackingNumber);
    if (!trackingNumber) continue;
    const quantity = Math.max(0, Math.floor(Number(entry?.quantity) || 0));
    if (quantity < 1) continue;
    const key = trackingNumber.toLowerCase();
    const prev = byKey.get(key);
    if (prev) {
      byKey.set(key, {
        ...prev,
        quantity: prev.quantity + quantity,
        updatedAt: entry.updatedAt ?? prev.updatedAt ?? null,
        updatedBy: entry.updatedBy ?? prev.updatedBy ?? null,
      });
    } else {
      byKey.set(key, {
        trackingNumber,
        quantity,
        updatedAt: entry.updatedAt ?? null,
        updatedBy: entry.updatedBy ?? null,
      });
    }
  }
  return Array.from(byKey.values()).sort((a, b) =>
    a.trackingNumber.localeCompare(b.trackingNumber, undefined, { sensitivity: "base" })
  );
}

export function sumReceivedByTracking(
  entries: InboundReceivedByTrackingEntry[] | null | undefined
): number {
  return normalizeReceivedByTracking(entries).reduce((sum, e) => sum + e.quantity, 0);
}

/** Add this receive's breakdown onto the cumulative request list. */
export function mergeReceivedByTracking(
  previous: InboundReceivedByTrackingEntry[] | null | undefined,
  delta: InboundReceivedByTrackingEntry[] | null | undefined
): InboundReceivedByTrackingEntry[] {
  return normalizeReceivedByTracking([
    ...(Array.isArray(previous) ? previous : []),
    ...(Array.isArray(delta) ? delta : []),
  ]);
}

/**
 * Draft rows for the editor: known trackings + any existing qty rows not in the list.
 * Quantity strings are for controlled inputs (empty allowed while typing).
 */
export type ReceivedByTrackingDraftRow = {
  trackingNumber: string;
  selected: boolean;
  quantity: string;
};

export function buildReceivedByTrackingDraft(input: {
  knownTrackings: string[];
  existing?: InboundReceivedByTrackingEntry[] | null;
  /** Prefill one tracking (e.g. scanned at dock). */
  preferTracking?: string | null;
  /** When editing a single receive (not cumulative), start empty except prefer. */
  forThisReceiveOnly?: boolean;
}): ReceivedByTrackingDraftRow[] {
  const known = [
    ...new Set(
      input.knownTrackings.map((t) => asTracking(t)).filter(Boolean)
    ),
  ];
  const existing = normalizeReceivedByTracking(input.existing);
  const existingMap = new Map(
    existing.map((e) => [e.trackingNumber.toLowerCase(), e.quantity] as const)
  );
  const prefer = asTracking(input.preferTracking);

  const rows: ReceivedByTrackingDraftRow[] = known.map((trackingNumber) => {
    const qty = input.forThisReceiveOnly
      ? prefer && trackingNumber.toLowerCase() === prefer.toLowerCase()
        ? ""
        : ""
      : existingMap.has(trackingNumber.toLowerCase())
        ? String(existingMap.get(trackingNumber.toLowerCase()))
        : "";
    const selected = input.forThisReceiveOnly
      ? Boolean(prefer && trackingNumber.toLowerCase() === prefer.toLowerCase())
      : existingMap.has(trackingNumber.toLowerCase()) ||
        Boolean(prefer && trackingNumber.toLowerCase() === prefer.toLowerCase());
    return { trackingNumber, selected, quantity: qty };
  });

  for (const e of existing) {
    if (known.some((k) => k.toLowerCase() === e.trackingNumber.toLowerCase())) continue;
    rows.push({
      trackingNumber: e.trackingNumber,
      selected: true,
      quantity: input.forThisReceiveOnly ? "" : String(e.quantity),
    });
  }

  if (
    prefer &&
    !rows.some((r) => r.trackingNumber.toLowerCase() === prefer.toLowerCase())
  ) {
    rows.unshift({ trackingNumber: prefer, selected: true, quantity: "" });
  }

  return rows;
}

export function draftToReceivedByTracking(
  rows: ReceivedByTrackingDraftRow[],
  meta?: { updatedBy?: string | null }
): InboundReceivedByTrackingEntry[] {
  const now = new Date().toISOString();
  return normalizeReceivedByTracking(
    rows
      .filter((r) => r.selected)
      .map((r) => ({
        trackingNumber: asTracking(r.trackingNumber),
        quantity: Math.max(0, Math.floor(Number(r.quantity) || 0)),
        updatedAt: now,
        updatedBy: meta?.updatedBy ?? null,
      }))
  );
}

export function validateReceivedByTrackingForReceive(input: {
  rows: ReceivedByTrackingDraftRow[];
  /** Good units being received in this action. */
  receiveGoodQty: number;
  /** When true, at least one tracking with qty is required if any trackings exist. */
  requireIfTrackingsPresent?: boolean;
}): { ok: true; entries: InboundReceivedByTrackingEntry[] } | { ok: false; error: string } {
  const selected = input.rows.filter((r) => r.selected && asTracking(r.trackingNumber));
  const entries = draftToReceivedByTracking(selected);
  const receiveGood = Math.max(0, Math.floor(input.receiveGoodQty || 0));

  if (selected.length === 0) {
    if (input.requireIfTrackingsPresent && input.rows.length > 0 && receiveGood > 0) {
      return {
        ok: false,
        error: "Select at least one tracking and enter units received on it.",
      };
    }
    return { ok: true, entries: [] };
  }

  for (const r of selected) {
    const q = Math.floor(Number(r.quantity) || 0);
    if (!Number.isFinite(q) || q < 1) {
      return {
        ok: false,
        error: `Enter units (≥ 1) for tracking ${asTracking(r.trackingNumber)}.`,
      };
    }
  }

  const sum = sumReceivedByTracking(entries);
  if (receiveGood > 0 && sum !== receiveGood) {
    return {
      ok: false,
      error: `Tracking units (${sum}) must equal good units received this time (${receiveGood}).`,
    };
  }

  return { ok: true, entries };
}
