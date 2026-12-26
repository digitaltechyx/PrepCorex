import { Timestamp } from "firebase/firestore";
import { auth } from "@/lib/firebase";
import { createOutboundRequestWithClientReserve } from "@/lib/client-inventory-outbound-sync";
import { isPartnerOrganizationOperator, isPlatformStaff } from "@/lib/permissions";
import { getCommittedPrepUnitsAgainstInbound } from "@/lib/prep-outbound";
import type { UserProfile } from "@/types";

/**
 * Admin SDK outbound submit (`/api/outbound/submit`) is used for:
 * - white-label partner operators (browser Firestore rules can reject their writes), and
 * - any non-platform actor creating on behalf of another client (`targetUserId`).
 * Platform admin / sub_admin and regular clients keep the existing client-SDK transaction.
 */
export function shouldUseAdminOutboundApi(input: {
  actorProfile: UserProfile | null | undefined;
  actorUid: string | null | undefined;
  targetUserId?: string | null;
}): boolean {
  if (isPlatformStaff(input.actorProfile)) return false;
  if (isPartnerOrganizationOperator(input.actorProfile)) return true;
  const target = String(input.targetUserId || "").trim();
  return Boolean(target && target !== String(input.actorUid || "").trim());
}

function isPermissionDenied(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  return (
    e?.code === "permission-denied" ||
    /missing or insufficient permissions/i.test(String(e?.message || ""))
  );
}

async function bearerHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) throw new Error("You must be logged in to create outbound shipment requests.");
  const token = await user.getIdToken();
  return { ...(extra || {}), Authorization: `Bearer ${token}` };
}

/** Firestore Timestamp / Date → `{ __ts: millis }` (revived by /api/outbound/submit). */
function encodeForApi(value: unknown): unknown {
  if (value === undefined || value === null) return value;
  if (value instanceof Timestamp) return { __ts: value.toMillis() };
  if (value instanceof Date) return { __ts: value.getTime() };
  if (Array.isArray(value)) return value.map(encodeForApi);
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.toMillis === "function" && typeof record.seconds === "number") {
      return { __ts: (record as unknown as { toMillis: () => number }).toMillis() };
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) {
      const encoded = encodeForApi(item);
      if (encoded !== undefined) out[key] = encoded;
    }
    return out;
  }
  return value;
}

export type SubmitOutboundResult = { requestId: string; reservedProductIds: string[] };

/**
 * Create a pending outbound request + reserve client sellable inventory.
 * `viaAdminApi` → `/api/outbound/submit`; otherwise the existing client transaction.
 */
async function assertOutboundUsageLimit(clientUserId: string): Promise<void> {
  const res = await fetch("/api/usage-limits/check", {
    method: "POST",
    headers: await bearerHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ kind: "outbound", userId: clientUserId }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; ok?: boolean };
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || "Outbound limit reached. Contact the sales team.");
  }
}

export async function submitOutboundRequest(input: {
  clientUserId: string;
  requestData: Record<string, unknown>;
  viaAdminApi: boolean;
  /** When the API rejects with 401/403, retry with the client SDK (non-partner delegates only). */
  allowClientFallback?: boolean;
}): Promise<SubmitOutboundResult> {
  if (!input.viaAdminApi) {
    await assertOutboundUsageLimit(input.clientUserId);
    return createOutboundRequestWithClientReserve({
      clientUserId: input.clientUserId,
      requestData: input.requestData,
    });
  }

  const response = await fetch("/api/outbound/submit", {
    method: "POST",
    headers: await bearerHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      userId: input.clientUserId,
      requestData: encodeForApi(input.requestData),
    }),
  });
  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
    requestId?: string;
    reservedProductIds?: string[];
  };

  if (response.ok && data.requestId) {
    return {
      requestId: data.requestId,
      reservedProductIds: Array.isArray(data.reservedProductIds) ? data.reservedProductIds : [],
    };
  }
  if ((response.status === 401 || response.status === 403) && input.allowClientFallback) {
    return createOutboundRequestWithClientReserve({
      clientUserId: input.clientUserId,
      requestData: input.requestData,
    });
  }
  throw new Error(data.error || "Failed to submit shipment request.");
}

async function fetchCommittedPrepUnitsViaApi(
  clientUserId: string,
  inboundRequestId: string
): Promise<number> {
  const params = new URLSearchParams({ userId: clientUserId, inboundRequestId });
  const response = await fetch(`/api/outbound/prep-committed?${params.toString()}`, {
    headers: await bearerHeaders(),
  });
  const data = (await response.json().catch(() => ({}))) as { error?: string; committed?: number };
  if (!response.ok || typeof data.committed !== "number") {
    throw new Error(data.error || "Could not check pending outbound reservations.");
  }
  return data.committed;
}

/**
 * Units already reserved against an inbound by other open prep outbounds.
 * Partner operators use the Admin SDK route; everyone else queries Firestore directly and
 * falls back to the route when the browser query is rejected with permission-denied.
 */
export async function getCommittedPrepUnitsResilient(input: {
  clientUserId: string;
  inboundRequestId: string;
  viaAdminApi: boolean;
}): Promise<number> {
  if (input.viaAdminApi) {
    try {
      return await fetchCommittedPrepUnitsViaApi(input.clientUserId, input.inboundRequestId);
    } catch (apiError) {
      try {
        return await getCommittedPrepUnitsAgainstInbound(input.clientUserId, input.inboundRequestId);
      } catch {
        throw apiError;
      }
    }
  }
  try {
    return await getCommittedPrepUnitsAgainstInbound(input.clientUserId, input.inboundRequestId);
  } catch (error) {
    if (!isPermissionDenied(error)) throw error;
    try {
      return await fetchCommittedPrepUnitsViaApi(input.clientUserId, input.inboundRequestId);
    } catch {
      throw error;
    }
  }
}
