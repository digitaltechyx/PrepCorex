import { NextRequest, NextResponse } from "next/server";
import {
  assertProofOfDeliveryClientAccess,
  listProofOfDeliveryFiles,
  requireProofOfDeliveryAuth,
} from "@/lib/proof-of-delivery-server";

export const dynamic = "force-dynamic";

/** List proof-of-delivery files for a shipped order (admin, partner, or owning client). */
export async function GET(request: NextRequest) {
  const access = await requireProofOfDeliveryAuth(request);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }

  const clientUserId = String(
    request.nextUrl.searchParams.get("clientUserId") || ""
  ).trim();
  const shipmentRequestId = String(
    request.nextUrl.searchParams.get("shipmentRequestId") || ""
  ).trim();
  const shippedId = String(request.nextUrl.searchParams.get("shippedId") || "").trim();
  const inventoryRequestId = String(
    request.nextUrl.searchParams.get("inventoryRequestId") || ""
  ).trim();
  const inventoryItemId = String(
    request.nextUrl.searchParams.get("inventoryItemId") || ""
  ).trim();
  const inboundBatchId = String(
    request.nextUrl.searchParams.get("inboundBatchId") || ""
  ).trim();

  if (!clientUserId) {
    return NextResponse.json({ error: "clientUserId is required" }, { status: 400 });
  }
  const clientAccess = await assertProofOfDeliveryClientAccess(access.auth, clientUserId);
  if (!clientAccess.ok) {
    return NextResponse.json({ error: clientAccess.error }, { status: clientAccess.status });
  }
  if (
    !shipmentRequestId &&
    !shippedId &&
    !inventoryRequestId &&
    !inventoryItemId &&
    !inboundBatchId
  ) {
    return NextResponse.json(
      {
        error:
          "shipmentRequestId, shippedId, inventoryRequestId, inventoryItemId, or inboundBatchId is required",
      },
      { status: 400 }
    );
  }

  try {
    const files = await listProofOfDeliveryFiles({
      clientUserId,
      shipmentRequestId: shipmentRequestId || null,
      shippedId: shippedId || null,
      inventoryRequestId: inventoryRequestId || null,
      inventoryItemId: inventoryItemId || null,
      inboundBatchId: inboundBatchId || null,
    });
    // Platform/partner admins see uploading/failed rows; clients only ready files.
    const visible = access.auth.isAdmin
      ? files
      : files.filter((f) => f.status === "ready");
    return NextResponse.json({ files: visible });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not list files" },
      { status: 500 }
    );
  }
}
