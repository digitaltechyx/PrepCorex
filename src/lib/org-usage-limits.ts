import type { OrganizationUsageLimits } from "@/types";

/** Parse raw Firestore / form values into a clean usageLimits object (or null). */
export function normalizeUsageLimits(
  raw: Partial<OrganizationUsageLimits> | null | undefined
): OrganizationUsageLimits | null {
  if (!raw || typeof raw !== "object") return null;
  const maxClientUsers = normalizeOptionalLimit(raw.maxClientUsers);
  const maxInboundsPerUserPerMonth = normalizeOptionalLimit(raw.maxInboundsPerUserPerMonth);
  const maxOutboundsPerUserPerMonth = normalizeOptionalLimit(raw.maxOutboundsPerUserPerMonth);
  if (
    maxClientUsers == null &&
    maxInboundsPerUserPerMonth == null &&
    maxOutboundsPerUserPerMonth == null
  ) {
    return null;
  }
  return {
    maxClientUsers,
    maxInboundsPerUserPerMonth,
    maxOutboundsPerUserPerMonth,
  };
}

/** Empty / NaN / negative → unlimited (null). */
export function normalizeOptionalLimit(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

export function calendarMonthBounds(now = new Date()): { start: Date; end: Date } {
  const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);
  return { start, end };
}

export function usageLimitReachedMessage(kind: "inbound" | "outbound" | "seats", limit: number): string {
  if (kind === "seats") {
    return `Client user limit reached (${limit}). Contact PrepCorex Super Admin.`;
  }
  if (kind === "inbound") {
    return `Inbound limit reached (${limit} per month). Contact admin.`;
  }
  return `Outbound limit reached (${limit} per month). Contact admin.`;
}
