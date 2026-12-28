import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { auth, db } from "@/lib/firebase";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";
import {
  filterRecordsForViewerOrg,
  viewerOrganizationId,
} from "@/lib/org-warehouse-scope";
import type { UserProfile, WarehouseDoc } from "@/types";

export async function loadViewerWarehouseScope(): Promise<{
  organizationId: string;
  warehouseOpsEnabled: boolean | null;
  profile: UserProfile | null;
}> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    return { organizationId: "prepcorex", warehouseOpsEnabled: null, profile: null };
  }
  const snap = await getDoc(doc(db, "users", uid));
  const profile = snap.exists() ? ({ uid, ...snap.data() } as UserProfile) : null;
  return {
    organizationId: viewerOrganizationId(profile),
    warehouseOpsEnabled:
      typeof profile?.organizationWarehouseOpsEnabled === "boolean"
        ? profile.organizationWarehouseOpsEnabled
        : null,
    profile,
  };
}

export async function loadScopedWarehousesForCurrentUser(): Promise<WarehouseDoc[]> {
  const scope = await loadViewerWarehouseScope();
  const partner = isWhiteLabelOrganizationId(scope.organizationId);
  const snap = partner
    ? await getDocs(
        query(collection(db, "warehouses"), where("organizationId", "==", scope.organizationId))
      )
    : await getDocs(collection(db, "warehouses"));
  const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as WarehouseDoc);
  return partner ? rows : filterRecordsForViewerOrg(rows, scope.organizationId);
}
