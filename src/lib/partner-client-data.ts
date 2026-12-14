import { auth } from "@/lib/firebase";
import { reviveFirestoreJson } from "@/lib/firestore-json-client";
import type { PartnerReadableClientCollection } from "@/lib/partner-client-collections";

export type ClientCollectionResult<T> = {
  rows: T[];
  /** True when the server hit its per-collection read cap. */
  truncated: boolean;
};

async function authHeader(): Promise<Record<string, string>> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Not authenticated.");
  return { Authorization: `Bearer ${token}` };
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const raw = await res.text();
  try {
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function toResult<T>(data: Record<string, unknown>): ClientCollectionResult<T> {
  const rows = Array.isArray(data.rows) ? data.rows : [];
  return {
    rows: reviveFirestoreJson<T[]>(rows),
    truncated: data.truncated === true,
  };
}

/**
 * One-shot Admin SDK read of `users/{userId}/{collection}` for a same-org client.
 * Used when the browser's Firestore rules reject a partner operator's direct read.
 */
export async function fetchClientCollectionViaApi<T = Record<string, unknown>>(opts: {
  userId: string;
  collection: PartnerReadableClientCollection;
}): Promise<ClientCollectionResult<T>> {
  const params = new URLSearchParams({
    collection: opts.collection,
    userId: opts.userId,
  });
  const res = await fetch(`/api/admin/client-collection?${params.toString()}`, {
    headers: await authHeader(),
  });
  const data = await readJson(res);
  if (!res.ok) {
    throw new Error(
      typeof data.error === "string" ? data.error : `Failed to load ${opts.collection}.`
    );
  }
  return toResult<T>(data);
}

/**
 * One-shot Admin SDK read of the same subcollection for every user in the partner's
 * organization (rows carry `ownerUserId`).
 */
export async function fetchOrgCollectionViaApi<T = Record<string, unknown>>(opts: {
  collection: PartnerReadableClientCollection;
  /** Platform staff only; partners are always scoped to their own org server-side. */
  organizationId?: string;
}): Promise<ClientCollectionResult<T>> {
  const params = new URLSearchParams({ collection: opts.collection, scope: "org" });
  if (opts.organizationId) params.set("organizationId", opts.organizationId);
  const res = await fetch(`/api/admin/client-collection?${params.toString()}`, {
    headers: await authHeader(),
  });
  const data = await readJson(res);
  if (!res.ok) {
    throw new Error(
      typeof data.error === "string" ? data.error : `Failed to load ${opts.collection}.`
    );
  }
  return toResult<T>(data);
}
