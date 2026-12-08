import type { User } from "firebase/auth";
import type { InboundTrackingEntry } from "@/types";
import { extractAllTrackingNumbers } from "@/lib/carrier-detect";

export async function addInboundTrackingViaApi(
  user: User,
  input: {
    userId: string;
    requestId: string;
    trackingNumber: string;
    carrier?: string;
    mode?: "merge" | "replace";
  }
): Promise<InboundTrackingEntry[]> {
  const tn = input.trackingNumber.trim();
  if (!tn) return [];
  // Server expands comma/space lists; keep raw so one request can add many numbers.
  if (extractAllTrackingNumbers(tn).length === 0) return [];

  const token = await user.getIdToken();
  const res = await fetch("/api/inbound-tracking/add", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      userId: input.userId,
      requestId: input.requestId,
      trackingNumber: tn,
      carrier: input.carrier,
      mode: input.mode === "replace" ? "replace" : "merge",
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Failed to add tracking");
  return data.inboundTrackings as InboundTrackingEntry[];
}

/** Same API as the inventory table "Add tracking" action — updates inboundTrackings on each request. */
export async function addInboundTrackingToRequests(
  user: User,
  userId: string,
  pairs: Array<{
    requestId: string;
    trackingNumber?: string;
    carrier?: string;
    mode?: "merge" | "replace";
  }>
): Promise<InboundTrackingEntry[]> {
  const tasks = pairs
    .filter(
      (p) =>
        p.trackingNumber?.trim() &&
        extractAllTrackingNumbers(p.trackingNumber).length > 0
    )
    .map(async (p) => {
      try {
        return await addInboundTrackingViaApi(user, {
          userId,
          requestId: p.requestId,
          trackingNumber: p.trackingNumber!.trim(),
          carrier: p.carrier,
          mode: p.mode,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // Already attached (e.g. mirrored from batch line) — treat as success.
        if (/already on the request/i.test(message)) return [] as InboundTrackingEntry[];
        throw err;
      }
    });
  if (tasks.length === 0) return [];
  const results = await Promise.all(tasks);
  return results.flat();
}

export async function refreshInboundTrackingViaApi(
  user: User,
  input: {
    userId: string;
    requestId?: string;
    requestIds?: string[];
  }
): Promise<InboundTrackingEntry[]> {
  const token = await user.getIdToken();
  const res = await fetch("/api/inbound-tracking/refresh-one", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      userId: input.userId,
      requestId: input.requestId,
      requestIds: input.requestIds,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      typeof data.error === "string" ? data.error : "Failed to refresh tracking"
    );
  }
  return Array.isArray(data.inboundTrackings)
    ? (data.inboundTrackings as InboundTrackingEntry[])
    : [];
}
