import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { verifyClientDataBearerToken } from "@/lib/client-delegate-server";
import { MASTER_ORGANIZATION_ID, isWhiteLabelOrganizationId } from "@/lib/organization-constants";
import {
  clientUsesWarehouseOps,
  recordBelongsToViewerOrg,
  viewerOrganizationId,
} from "@/lib/org-warehouse-scope";

export const dynamic = "force-dynamic";

type FromLocation = {
  id: string;
  name: string;
  shippingName: string;
  street1: string;
  street2: string;
  city: string;
  state: string;
  stateOrProvince: string;
  zip: string;
  country: string;
  active: boolean;
  isDefaultInbound: boolean;
  organizationId: string | null;
};

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Buy Labels From warehouses for the signed-in account.
 * Uses Admin SDK so partner clients can load PrepCorex warehouses when
 * Warehouse Ops is off, even if the browser cannot list the locations collection.
 */
export async function GET(request: NextRequest) {
  try {
    const decoded = await verifyClientDataBearerToken(request);
    if (!decoded?.uid) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const db = adminDb();
    const userSnap = await db.collection("users").doc(decoded.uid).get();
    const profile = (userSnap.data() || {}) as Record<string, unknown>;
    const orgId = viewerOrganizationId({
      organizationId: asString(profile.organizationId) || null,
    });

    let warehouseOpsEnabled =
      typeof profile.organizationWarehouseOpsEnabled === "boolean"
        ? profile.organizationWarehouseOpsEnabled
        : null;
    if (isWhiteLabelOrganizationId(orgId) && warehouseOpsEnabled !== true) {
      const orgSnap = await db.collection("organizations").doc(orgId).get();
      warehouseOpsEnabled = orgSnap.data()?.warehouseOpsEnabled === true;
    }

    const usesPartnerWarehouses =
      isWhiteLabelOrganizationId(orgId) &&
      clientUsesWarehouseOps({
        organizationId: orgId,
        organizationWarehouseOpsEnabled: warehouseOpsEnabled === true,
      });
    const viewerOrgId = usesPartnerWarehouses ? orgId : MASTER_ORGANIZATION_ID;

    const snap = await db.collection("locations").get();
    const locations: FromLocation[] = [];
    snap.docs.forEach((doc: { id: string; data: () => Record<string, unknown> }) => {
      const data = doc.data() || {};
      if (data.active === false) return;
      const organizationId = asString(data.organizationId) || null;
      if (!recordBelongsToViewerOrg({ organizationId }, viewerOrgId)) return;
      locations.push({
        id: doc.id,
        name: asString(data.name),
        shippingName: asString(data.shippingName),
        street1: asString(data.street1),
        street2: asString(data.street2),
        city: asString(data.city),
        state: asString(data.state),
        stateOrProvince: asString(data.stateOrProvince) || asString(data.state),
        zip: asString(data.zip),
        country: asString(data.country),
        active: true,
        isDefaultInbound: data.isDefaultInbound === true,
        organizationId,
      });
    });

    return NextResponse.json({ locations });
  } catch (error: unknown) {
    console.error("Buy Labels from-locations error:", error);
    return NextResponse.json(
      { error: "Failed to load warehouse addresses" },
      { status: 500 }
    );
  }
}
