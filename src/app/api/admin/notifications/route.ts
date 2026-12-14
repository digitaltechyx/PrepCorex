import { NextRequest, NextResponse } from "next/server";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import {
  isAdminLikeUserDoc,
  isPartnerOrgOperatorDoc,
} from "@/lib/api-admin-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

export const dynamic = "force-dynamic";

type NotifRow = {
  type: string;
  id: string;
  userId: string;
  status: string;
  createdAtMs: number;
  title: string;
  subtitle: string;
  productName?: string;
  quantity?: number;
  fulfillmentStatus?: string;
  inboundWorkflowVersion?: number;
  inventoryType?: string;
};

function toMs(v: unknown): number {
  if (!v) return 0;
  if (typeof v === "string") {
    const t = new Date(v).getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  if (typeof v === "object" && v !== null && "toMillis" in v && typeof (v as { toMillis: () => number }).toMillis === "function") {
    try {
      return (v as { toMillis: () => number }).toMillis();
    } catch {
      /* fall through */
    }
  }
  if (typeof v === "object" && v !== null && "seconds" in v) {
    return Number((v as { seconds: number }).seconds || 0) * 1000;
  }
  return 0;
}

/**
 * Org-scoped notifications for white-label partner admins (sub-admin style).
 * Uses Admin SDK so client collectionGroup rules cannot block the list.
 */
export async function GET(request: NextRequest) {
  try {
    const header = request.headers.get("authorization") || "";
    if (!header.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const token = header.slice("Bearer ".length).trim();
    const decoded = await adminAuth().verifyIdToken(token);
    const uid = decoded?.uid;
    if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const actorSnap = await adminDb().collection("users").doc(uid).get();
    const actor = actorSnap.exists ? actorSnap.data() || null : null;
    const isPlatform = isAdminLikeUserDoc(actor);
    const isPartner = isPartnerOrgOperatorDoc(actor);
    if (!isPlatform && !isPartner) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const actorOrg = String(actor?.organizationId || "").trim();
    if (isPartner && (!actorOrg || actorOrg === MASTER_ORGANIZATION_ID)) {
      return NextResponse.json(
        { error: "Partner admin is missing organizationId." },
        { status: 403 }
      );
    }

    let userIds: string[] = [];
    if (isPartner) {
      const usersSnap = await adminDb()
        .collection("users")
        .where("organizationId", "==", actorOrg)
        .limit(500)
        .get();
      userIds = usersSnap.docs.map((d) => d.id);
      if (!userIds.includes(uid)) userIds.push(uid);
    } else {
      // Platform staff: optional ?organizationId= filter for agency support.
      const orgFilter = String(request.nextUrl.searchParams.get("organizationId") || "").trim();
      if (orgFilter && orgFilter !== MASTER_ORGANIZATION_ID) {
        const usersSnap = await adminDb()
          .collection("users")
          .where("organizationId", "==", orgFilter)
          .limit(500)
          .get();
        userIds = usersSnap.docs.map((d) => d.id);
      } else {
        return NextResponse.json({
          error: "Platform staff should use the client collectionGroup path.",
          useClientPath: true,
        }, { status: 400 });
      }
    }

    const rows: NotifRow[] = [];

    await Promise.all(
      userIds.map(async (userId) => {
        const userRef = adminDb().collection("users").doc(userId);

        const [invSnap, shipSnap, retSnap, disposeSnap] = await Promise.all([
          userRef.collection("inventoryRequests").limit(200).get(),
          userRef.collection("shipmentRequests").limit(200).get(),
          userRef.collection("productReturns").limit(200).get(),
          userRef.collection("disposeRequests").limit(100).get(),
        ]);

        for (const d of invSnap.docs) {
          const data = d.data();
          const productName = String(data.productName || data.newProductName || "Inventory Request");
          const qty = data.quantity ?? data.requestedQuantity ?? "N/A";
          rows.push({
            type: "inventory_request",
            id: d.id,
            userId,
            status: String(data.status || ""),
            createdAtMs: toMs(data.requestedAt) || toMs(data.addDate),
            title: `Inventory Request • ${productName.substring(0, 50)}`,
            subtitle: `Qty: ${qty}`,
            productName,
            quantity: Number(data.quantity || data.requestedQuantity || 0) || undefined,
            fulfillmentStatus: data.fulfillmentStatus ? String(data.fulfillmentStatus) : undefined,
            inboundWorkflowVersion: Number(data.inboundWorkflowVersion || 0) || undefined,
            inventoryType: data.inventoryType ? String(data.inventoryType) : undefined,
          });
        }

        for (const d of shipSnap.docs) {
          const data = d.data();
          const shipTo = String(data.shipTo || "");
          rows.push({
            type: "shipment_request",
            id: d.id,
            userId,
            status: String(data.status || ""),
            createdAtMs: toMs(data.requestedAt) || toMs(data.date),
            title: `Shipment Request • ${shipTo ? shipTo.substring(0, 40) : "N/A"}`,
            subtitle: `Items: ${Array.isArray(data.shipments) ? data.shipments.length : 0}`,
          });
        }

        for (const d of retSnap.docs) {
          const data = d.data();
          const productName = String(data.productName || data.newProductName || "Product Return");
          rows.push({
            type: "product_return",
            id: d.id,
            userId,
            status: String(data.status || ""),
            createdAtMs: toMs(data.createdAt) || toMs(data.updatedAt),
            title: `Product Return • ${productName.substring(0, 50)}`,
            subtitle: `Req: ${data.requestedQuantity ?? "N/A"} | Rec: ${data.receivedQuantity ?? 0}`,
          });
        }

        for (const d of disposeSnap.docs) {
          const data = d.data();
          if (data.batchId) continue;
          rows.push({
            type: "dispose_request",
            id: d.id,
            userId,
            status: String(data.status || ""),
            createdAtMs: toMs(data.requestedAt),
            title: `Dispose Request • ${String(data.productName || "").substring(0, 40)}`,
            subtitle: `Qty: ${data.quantity ?? 0}`,
          });
        }
      })
    );

    rows.sort((a, b) => b.createdAtMs - a.createdAtMs);

    return NextResponse.json({
      success: true,
      organizationId: isPartner ? actorOrg : null,
      userIds,
      rows,
    });
  } catch (e) {
    console.error("[GET /api/admin/notifications]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load notifications." },
      { status: 500 }
    );
  }
}
