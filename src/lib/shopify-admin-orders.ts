import type { Firestore } from "firebase-admin/firestore";
import { shopifyOrderFromFirestore, type ShopifyNormalizedOrder } from "@/lib/shopify-order-normalize";
import {
  loadUserShopifyOrdersFromFirestore,
  syncShopifyOrdersForUser,
} from "@/lib/shopify-order-sync";

export type AdminShopifyOrder = ShopifyNormalizedOrder & {
  ownerUserId: string;
  ownerName: string;
  ownerClientId?: string | null;
  ownerEmail?: string | null;
};

type OwnerProfile = {
  uid: string;
  name: string;
  clientId?: string | null;
  email?: string | null;
};

/** Per-client history cap when merging after live sync (matches client orders API). */
const ADMIN_PER_USER_ORDER_LIMIT = 2000;
/**
 * Soft cap across all clients for the admin list UI.
 * Must stay high enough that Unfulfilled cards can match sidebar badges
 * (badges read the full collectionGroup; a low slice hid pending rows).
 */
const ADMIN_GLOBAL_ORDER_LIMIT = 10000;

async function listShopifyOwnerIds(
  db: Firestore,
  userId?: string,
  allowedOwnerIds?: string[]
): Promise<string[]> {
  if (userId && userId !== "all") {
    if (allowedOwnerIds && !allowedOwnerIds.includes(userId)) return [];
    return [userId];
  }

  if (allowedOwnerIds) {
    const ids: string[] = [];
    await Promise.all(
      allowedOwnerIds.map(async (uid) => {
        const snap = await db.collection("users").doc(uid).collection("shopifyConnections").limit(1).get();
        if (!snap.empty) ids.push(uid);
      })
    );
    return ids;
  }

  const snap = await db.collectionGroup("shopifyConnections").get();
  const ids = new Set<string>();
  for (const doc of snap.docs) {
    const uid = doc.ref.parent.parent?.id;
    if (uid) ids.add(uid);
  }
  return Array.from(ids);
}

async function loadOwnerProfiles(db: Firestore, uids: string[]): Promise<Map<string, OwnerProfile>> {
  const map = new Map<string, OwnerProfile>();
  await Promise.all(
    uids.map(async (uid) => {
      const snap = await db.collection("users").doc(uid).get();
      const data = snap.data() ?? {};
      map.set(uid, {
        uid,
        name: String(data.name || data.displayName || data.email || uid),
        clientId: (data.clientId as string | undefined) ?? null,
        email: (data.email as string | undefined) ?? null,
      });
    })
  );
  return map;
}

function attachOwner(
  order: ShopifyNormalizedOrder,
  owner: OwnerProfile
): AdminShopifyOrder {
  return {
    ...order,
    ownerUserId: owner.uid,
    ownerName: owner.name,
    ownerClientId: owner.clientId ?? null,
    ownerEmail: owner.email ?? null,
  };
}

function mergeOrdersById(
  cached: ShopifyNormalizedOrder[],
  live: ShopifyNormalizedOrder[]
): ShopifyNormalizedOrder[] {
  const byId = new Map<string, ShopifyNormalizedOrder>();
  for (const o of cached) {
    if (o.id) byId.set(o.id, o);
  }
  // Live sync wins for overlapping ids (fresher Shopify payload).
  for (const o of live) {
    if (o.id) byId.set(o.id, o);
  }
  return Array.from(byId.values()).sort((a, b) => {
    const aMs = a.createdAt ? Date.parse(a.createdAt) : 0;
    const bMs = b.createdAt ? Date.parse(b.createdAt) : 0;
    return (Number.isNaN(bMs) ? 0 : bMs) - (Number.isNaN(aMs) ? 0 : aMs);
  });
}

function sortAdminOrders(orders: AdminShopifyOrder[]): AdminShopifyOrder[] {
  return [...orders].sort((a, b) => {
    const aMs = a.createdAt ? Date.parse(a.createdAt) : 0;
    const bMs = b.createdAt ? Date.parse(b.createdAt) : 0;
    return bMs - aMs;
  });
}

export async function loadAdminShopifyOrdersFromCache(
  db: Firestore,
  options?: { userId?: string; limit?: number; allowedOwnerIds?: string[] }
): Promise<AdminShopifyOrder[]> {
  const limit = options?.limit ?? ADMIN_GLOBAL_ORDER_LIMIT;
  const ownerIds = await listShopifyOwnerIds(db, options?.userId, options?.allowedOwnerIds);
  if (ownerIds.length === 0) return [];

  const profiles = await loadOwnerProfiles(db, ownerIds);
  const orders: AdminShopifyOrder[] = [];

  // Load per-client shopifyOrders (not a global collectionGroup + limit).
  // A collectionGroup().limit() returns an arbitrary global slice first, then
  // owner filtering drops docs — so one client's orders (or recent ones) can
  // disappear from Admin → Shopify Orders until a live sync.
  await Promise.all(
    ownerIds.map(async (uid) => {
      const owner = profiles.get(uid);
      if (!owner) return;
      const cached = await loadUserShopifyOrdersFromFirestore(db, uid, {
        limit: ADMIN_PER_USER_ORDER_LIMIT,
      });
      for (const order of cached) {
        orders.push(attachOwner(order, owner));
      }
    })
  );

  return sortAdminOrders(orders).slice(0, limit);
}

export async function syncAdminShopifyOrdersLive(
  db: Firestore,
  options?: { userId?: string; allowedOwnerIds?: string[] }
): Promise<{ orders: AdminShopifyOrder[]; syncedUsers: number; errors: string[] }> {
  const ownerIds = await listShopifyOwnerIds(db, options?.userId, options?.allowedOwnerIds);
  if (ownerIds.length === 0) {
    return { orders: [], syncedUsers: 0, errors: [] };
  }

  const profiles = await loadOwnerProfiles(db, ownerIds);
  const allOrders: AdminShopifyOrder[] = [];
  const errors: string[] = [];
  let syncedUsers = 0;

  for (const uid of ownerIds) {
    try {
      const result = await syncShopifyOrdersForUser(db, uid, { persist: true });
      syncedUsers += 1;
      const owner = profiles.get(uid);
      if (!owner) continue;
      // Merge Firestore history so Unfulfilled / badges stay aligned with
      // orders that fall outside the live Shopify pull window.
      const cached = await loadUserShopifyOrdersFromFirestore(db, uid, {
        limit: ADMIN_PER_USER_ORDER_LIMIT,
      });
      for (const order of mergeOrdersById(cached, result.orders)) {
        allOrders.push(attachOwner(order, owner));
      }
    } catch (err) {
      const owner = profiles.get(uid);
      const label = owner?.name || uid;
      errors.push(`${label}: ${err instanceof Error ? err.message : "Sync failed"}`);
    }
  }

  return {
    orders: sortAdminOrders(allOrders).slice(0, ADMIN_GLOBAL_ORDER_LIMIT),
    syncedUsers,
    errors,
  };
}
