import { collection, getDocs, query, where, writeBatch } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { isDefaultNj2Warehouse } from "@/lib/warehouse-display";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";
import { recordBelongsToViewerOrg } from "@/lib/org-warehouse-scope";

/**
 * Legacy seed for Mount Laurel NJ warehouse. Prefer `locations.isDefaultInbound`
 * once an admin sets a default in Roles & Permissions → Assign Location.
 */
export const DEFAULT_WAREHOUSE_SEED = {
  name: "NJ2",
  country: "United States",
  stateOrProvince: "New Jersey",
  shippingName: "",
  street1: "7000 Atrium Way",
  street2: "Unit B05",
  city: "Mount Laurel",
  state: "NJ",
  zip: "08054",
} as const;

function njStateRank(stateOrProvince: string | undefined): number {
  const s = (stateOrProvince ?? "").trim().toLowerCase();
  if (s === "new jersey" || s === "nj") return 0;
  if (!s) return 1;
  return 2;
}

let cachedDefaultWarehouseId: string | null | undefined;
let cachedAt = 0;
const CACHE_TTL_MS = 15_000;

export function invalidateDefaultWarehouseLocationCache(): void {
  cachedDefaultWarehouseId = undefined;
}

type LocRow = {
  id: string;
  name?: string;
  active?: boolean;
  stateOrProvince?: string;
  isDefaultInbound?: boolean;
  organizationId?: string | null;
};

export type DefaultWarehouseScope = {
  organizationId?: string | null;
  warehouseOpsEnabled?: boolean | null;
};

function pickDefaultFromRows(rows: LocRow[], partnerOrg = false): string | null {
  const active = rows.filter((l) => l.active !== false);
  const flagged = active.filter((l) => l.isDefaultInbound === true);
  if (flagged.length === 1) return flagged[0].id;
  if (flagged.length > 1) {
    return [...flagged].sort(
      (a, b) => njStateRank(a.stateOrProvince) - njStateRank(b.stateOrProvince)
    )[0].id;
  }
  if (partnerOrg) {
    return active[0]?.id ?? null;
  }
  // Legacy fallback: name normalizes to nj2 (NJ-02)
  const legacy = active.filter((l) => isDefaultNj2Warehouse(l.name));
  if (legacy.length === 0) return null;
  return [...legacy].sort(
    (a, b) => njStateRank(a.stateOrProvince) - njStateRank(b.stateOrProvince)
  )[0].id;
}

function scopeRows(rows: LocRow[], scope?: DefaultWarehouseScope): LocRow[] {
  const orgId = String(scope?.organizationId || "").trim();
  if (!orgId) return rows.filter((row) => recordBelongsToViewerOrg(row, "prepcorex"));
  return rows.filter((row) => recordBelongsToViewerOrg(row, orgId));
}

/**
 * Firestore id of the active default inbound warehouse.
 * Prefers `isDefaultInbound: true`, then legacy NJ-02 name match.
 */
export async function findDefaultWarehouseLocationId(
  scope?: DefaultWarehouseScope
): Promise<string | null> {
  const orgId = String(scope?.organizationId || "").trim();
  const partnerOrg = isWhiteLabelOrganizationId(orgId);
  if (partnerOrg && scope?.warehouseOpsEnabled !== true) {
    return null;
  }

  const cacheKey = partnerOrg ? orgId : "prepcorex";
  const now = Date.now();
  if (
    !partnerOrg &&
    cachedDefaultWarehouseId !== undefined &&
    now - cachedAt < CACHE_TTL_MS
  ) {
    return cachedDefaultWarehouseId ?? null;
  }
  let snap;
  try {
    snap = partnerOrg
      ? await getDocs(query(collection(db, "locations"), where("organizationId", "==", orgId)))
      : await getDocs(collection(db, "locations"));
  } catch (err: unknown) {
    const e = err as { code?: string; message?: string };
    if (e?.code === "permission-denied" || String(e?.message || "").includes("permission")) {
      if (!partnerOrg) {
        cachedDefaultWarehouseId = null;
        cachedAt = now;
      }
      return null;
    }
    throw err;
  }
  const rows: LocRow[] = scopeRows(
    snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        name: String(data.name ?? ""),
        active: data.active !== false,
        stateOrProvince: String(data.stateOrProvince ?? ""),
        isDefaultInbound: data.isDefaultInbound === true,
        organizationId: data.organizationId ? String(data.organizationId) : null,
      };
    }),
    partnerOrg ? { organizationId: orgId } : { organizationId: "prepcorex" }
  );
  const id = pickDefaultFromRows(rows, partnerOrg);
  if (!partnerOrg) {
    cachedDefaultWarehouseId = id;
    cachedAt = now;
  }
  return id;
}

/** Resolve default warehouse id from an in-memory list without an extra query. */
export function findDefaultWarehouseLocationIdInList(
  locations: {
    id: string;
    name?: string;
    active?: boolean;
    stateOrProvince?: string;
    isDefaultInbound?: boolean;
    organizationId?: string | null;
  }[],
  opts?: { partnerOrg?: boolean }
): string | undefined {
  return pickDefaultFromRows(locations, Boolean(opts?.partnerOrg)) ?? undefined;
}

/** Mark one location as the system default inbound warehouse (clears others in the same org). */
export async function setDefaultInboundLocation(
  locationId: string,
  scope?: DefaultWarehouseScope
): Promise<void> {
  const orgId = String(scope?.organizationId || "").trim();
  const partnerOrg = isWhiteLabelOrganizationId(orgId);
  const snap = partnerOrg
    ? await getDocs(query(collection(db, "locations"), where("organizationId", "==", orgId)))
    : await getDocs(collection(db, "locations"));
  const batch = writeBatch(db);
  let targetSeen = false;
  snap.docs.forEach((d) => {
    const data = d.data();
    if (!partnerOrg && !recordBelongsToViewerOrg(data as LocRow, "prepcorex")) return;
    const shouldBeDefault = d.id === locationId;
    if (shouldBeDefault) targetSeen = true;
    const currently = data.isDefaultInbound === true;
    if (shouldBeDefault !== currently) {
      batch.update(d.ref, { isDefaultInbound: shouldBeDefault });
    }
  });
  if (!targetSeen) {
    throw new Error("Location not found.");
  }
  await batch.commit();
  invalidateDefaultWarehouseLocationCache();
}

export function isLocationMarkedDefault(
  loc: { id: string; name?: string; isDefaultInbound?: boolean },
  defaultId: string | null | undefined
): boolean {
  if (defaultId && loc.id === defaultId) return true;
  if (loc.isDefaultInbound === true) return true;
  return false;
}
