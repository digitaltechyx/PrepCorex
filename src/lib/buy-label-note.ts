/** Optional note / reference entered on Buy Labels. */

export const BUY_LABEL_NOTE_MAX_CHARS = 200;

/** Printed Shippo refs are short (USPS ~30). Split across reference_1 / reference_2. */
export const SHIPPO_REFERENCE_MAX_CHARS = 30;

export function normalizeBuyLabelNote(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, BUY_LABEL_NOTE_MAX_CHARS);
}

/** Shippo shipment extras for label-printed references + internal metadata. */
export function shippoExtraFromLabelNote(note: string): {
  reference_1?: string;
  reference_2?: string;
  metadata?: string;
} {
  const clean = normalizeBuyLabelNote(note);
  if (!clean) return {};
  const reference_1 = clean.slice(0, SHIPPO_REFERENCE_MAX_CHARS);
  const rest = clean.slice(SHIPPO_REFERENCE_MAX_CHARS);
  const reference_2 = rest
    ? rest.slice(0, SHIPPO_REFERENCE_MAX_CHARS)
    : undefined;
  return {
    reference_1,
    ...(reference_2 ? { reference_2 } : {}),
    // Shippo metadata max 100 chars
    metadata: clean.slice(0, 100),
  };
}

export function shipbestRemarkFromLabelNote(note: string): string {
  const clean = normalizeBuyLabelNote(note);
  return clean || "PrepCorex Buy Labels";
}
