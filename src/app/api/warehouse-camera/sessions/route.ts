import { NextRequest, NextResponse } from "next/server";
import { adminDb, adminFieldValue } from "@/lib/firebase-admin";
import { hasFeature } from "@/lib/permissions";
import {
  WAREHOUSE_CAMERA_SESSIONS_COLLECTION,
  canAccessCameraSession,
  canOperateCameraInWarehouse,
  cleanCameraLabel,
  createWarehouseCameraToken,
  livekitConfigured,
  requireWarehouseCameraAuth,
  serializeCameraSession,
  summarizeWarehouseCameraRequest,
  summarizeWarehouseCameraShipment,
  warehouseCameraRequestLabel,
} from "@/lib/warehouse-camera-server";
import {
  normalizeWarehouseCameraJobType,
  warehouseCameraSessionMatchesProduct,
  type WarehouseCameraJobType,
  type WarehouseCameraRequestSummary,
  type WarehouseCameraSession,
} from "@/lib/warehouse-camera-types";

export const dynamic = "force-dynamic";

function canOperateJobType(
  auth: { isAdmin: boolean; profile: Parameters<typeof hasFeature>[0] },
  jobType: WarehouseCameraJobType
): boolean {
  if (auth.isAdmin) return true;
  if (jobType === "receive") return hasFeature(auth.profile, "ops_receive");
  if (jobType === "return") return hasFeature(auth.profile, "manage_product_returns");
  if (jobType === "pick") return hasFeature(auth.profile, "ops_pick");
  return hasFeature(auth.profile, "ops_pack");
}

export async function GET(request: NextRequest) {
  const result = await requireWarehouseCameraAuth(request);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  const { auth } = result;
  const requestId = request.nextUrl.searchParams.get("requestId")?.trim() || "";
  const shipmentRequestId =
    request.nextUrl.searchParams.get("shipmentRequestId")?.trim() || "";
  const jobTypeFilter = request.nextUrl.searchParams.get("jobType")?.trim() || "";
  const productReturnId =
    request.nextUrl.searchParams.get("productReturnId")?.trim() || "";
  const productName = request.nextUrl.searchParams.get("productName")?.trim() || "";
  const productSku = request.nextUrl.searchParams.get("sku")?.trim() || "";
  const requestedClientId =
    request.nextUrl.searchParams.get("clientUserId")?.trim() || "";
  const activeOnly = request.nextUrl.searchParams.get("mode") === "active";
  const clientUserId = auth.canOperate ? requestedClientId : auth.uid;

  if (!clientUserId) {
    return NextResponse.json(
      { error: "clientUserId is required for warehouse/admin session lookup" },
      { status: 400 }
    );
  }

  const sessionsRef = adminDb().collection(WAREHOUSE_CAMERA_SESSIONS_COLLECTION);
  // Frequent live-state polls only read the small global set of live/paused
  // sessions. History remains client-scoped and is loaded separately on demand.
  // Keeping active mode to one indexed field avoids requiring a new composite
  // index; client access is enforced again below before serialization.
  const snap = activeOnly
    ? await sessionsRef.where("status", "in", ["live", "paused"]).limit(100).get()
    : await sessionsRef.where("clientUserId", "==", clientUserId).limit(100).get();
  const sessions: WarehouseCameraSession[] = snap.docs
    .map((doc: FirebaseFirestore.QueryDocumentSnapshot): WarehouseCameraSession =>
      serializeCameraSession(doc.id, doc.data())
    )
    .filter(
      (session: WarehouseCameraSession) => session.clientUserId === clientUserId
    )
    .filter((session: WarehouseCameraSession) => canAccessCameraSession(auth, session))
    .filter((session: WarehouseCameraSession) => {
      if (jobTypeFilter) {
        return session.jobType === normalizeWarehouseCameraJobType(jobTypeFilter);
      }
      return true;
    })
    .filter((session: WarehouseCameraSession) => {
      if (productReturnId) {
        return session.productReturnId === productReturnId;
      }
      if (shipmentRequestId) {
        return session.shipmentRequestIds.includes(shipmentRequestId);
      }
      if (requestId) {
        const byRequest =
          session.inventoryRequestIds.includes(requestId) ||
          session.shipmentRequestIds.includes(requestId);
        if (byRequest) return true;
        // Fallback: same product as this inbound when request id wasn't stored on older clips.
        if (productName || productSku) {
          return warehouseCameraSessionMatchesProduct(session, {
            productName,
            sku: productSku,
          });
        }
        return false;
      }
      if (productName || productSku) {
        return warehouseCameraSessionMatchesProduct(session, {
          productName,
          sku: productSku,
        });
      }
      // Client/user side: never dump every receive clip without a product/request scope.
      if (!auth.canOperate && jobTypeFilter === "receive") {
        return false;
      }
      return true;
    })
    .sort(
      (a: WarehouseCameraSession, b: WarehouseCameraSession) =>
        new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime()
    )
    .map((session: WarehouseCameraSession): WarehouseCameraSession =>
      auth.canOperate || !session.driveFile
        ? session
        : {
            ...session,
            driveFile: {
              ...session.driveFile,
              fileId: "",
              webViewLink: null,
              storagePath: "",
            },
          }
    );

  return NextResponse.json({
    sessions,
    livekitConfigured: livekitConfigured(),
  });
}

export async function POST(request: NextRequest) {
  const result = await requireWarehouseCameraAuth(request);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
  const { auth } = result;
  if (!auth.canOperate) {
    return NextResponse.json({ error: "Warehouse camera access required" }, { status: 403 });
  }

  const body = await request.json().catch(() => ({}));
  const fileImport = String(body.source || "").trim() === "file_import";
  if (!fileImport && !livekitConfigured()) {
    return NextResponse.json({ error: "LiveKit is not configured" }, { status: 503 });
  }

  const jobType = normalizeWarehouseCameraJobType(body.jobType);
  if (!canOperateJobType(auth, jobType)) {
    return NextResponse.json(
      { error: `You do not have permission to record ${jobType} video` },
      { status: 403 }
    );
  }

  const clientUserId = String(body.clientUserId || "").trim();
  const inventoryRequestIds = (
    Array.isArray(body.inventoryRequestIds)
      ? body.inventoryRequestIds.map((id: unknown) => String(id).trim()).filter(Boolean)
      : []
  )
    .filter((id: string, index: number, all: string[]) => all.indexOf(id) === index)
    .slice(0, 20) as string[];
  const shipmentRequestIds = (
    Array.isArray(body.shipmentRequestIds)
      ? body.shipmentRequestIds.map((id: unknown) => String(id).trim()).filter(Boolean)
      : []
  )
    .filter((id: string, index: number, all: string[]) => all.indexOf(id) === index)
    .slice(0, 20) as string[];
  const warehouseId = String(body.warehouseId || "").trim();
  if (!clientUserId || !warehouseId) {
    return NextResponse.json(
      { error: "Client and warehouse are required" },
      { status: 400 }
    );
  }
  const productReturnId = String(body.productReturnId || "").trim();
  const returnArrivalId = String(body.returnArrivalId || "").trim();
  if (jobType === "return" && !productReturnId) {
    return NextResponse.json(
      { error: "Product return is required for return recording" },
      { status: 400 }
    );
  }
  // Ops receive still needs an inbound request; admins may start ad-hoc live evidence
  // sessions from Inventory without a pending inbound (requestSummaries supplied).
  if (jobType === "receive" && inventoryRequestIds.length === 0 && !auth.isAdmin) {
    return NextResponse.json(
      { error: "Inbound request is required for receive recording" },
      { status: 400 }
    );
  }
  if (jobType !== "receive" && jobType !== "return" && shipmentRequestIds.length === 0) {
    return NextResponse.json(
      { error: "Shipment request is required for outbound recording" },
      { status: 400 }
    );
  }
  if (!canOperateCameraInWarehouse(auth, warehouseId)) {
    return NextResponse.json(
      { error: "You are not assigned to this warehouse" },
      { status: 403 }
    );
  }

  let inventoryRequestSummaries: WarehouseCameraRequestSummary[] = [];
  let inventoryRequestLabels: string[] = [];

  if (jobType === "return") {
    const returnSnap = await adminDb()
      .collection("users")
      .doc(clientUserId)
      .collection("productReturns")
      .doc(productReturnId)
      .get();
    if (!returnSnap.exists) {
      return NextResponse.json({ error: "Product return was not found for this client" }, { status: 404 });
    }
    const returnData = returnSnap.data() ?? {};
    const productName = String(returnData.productName || returnData.newProductName || "Product return");
    const sku = String(returnData.sku || returnData.newProductSku || "").trim() || null;
    inventoryRequestSummaries = [
      {
        id: productReturnId,
        productName,
        sku,
        quantity: Math.max(0, Number(returnData.requestedQuantity) || 0),
      },
    ];
    inventoryRequestLabels = inventoryRequestSummaries.map(warehouseCameraRequestLabel);
  } else if (jobType === "receive") {
    if (inventoryRequestIds.length === 0) {
      const clientSummaries = Array.isArray(body.requestSummaries)
        ? (body.requestSummaries as WarehouseCameraRequestSummary[])
        : [];
      inventoryRequestSummaries =
        clientSummaries.length > 0
          ? clientSummaries.map((row, index) =>
              summarizeWarehouseCameraRequest(row, String(row?.id || `admin-evidence-${index}`))
            )
          : [
              summarizeWarehouseCameraRequest(
                {
                  id: "admin-evidence",
                  productName: String(body.clientDisplayName || "Inbound evidence"),
                  sku: null,
                  quantity: 0,
                },
                "admin-evidence"
              ),
            ];
      inventoryRequestLabels = inventoryRequestSummaries.map(warehouseCameraRequestLabel);
    } else {
      const requestSnaps = await Promise.all(
        inventoryRequestIds.map((id) =>
          adminDb().collection("users").doc(clientUserId).collection("inventoryRequests").doc(id).get()
        )
      );
      if (requestSnaps.some((snap) => !snap.exists)) {
        return NextResponse.json(
          { error: "One or more inbound requests were not found for this client" },
          { status: 404 }
        );
      }
      inventoryRequestSummaries = requestSnaps.map((snap, index) =>
        summarizeWarehouseCameraRequest(
          { id: inventoryRequestIds[index], ...(snap.data() ?? {}) },
          inventoryRequestIds[index]
        )
      );
      inventoryRequestLabels = inventoryRequestSummaries.map(warehouseCameraRequestLabel);
    }
  } else {
    const shipmentSnaps = await Promise.all(
      shipmentRequestIds.map((id) =>
        adminDb().collection("users").doc(clientUserId).collection("shipmentRequests").doc(id).get()
      )
    );
    if (shipmentSnaps.some((snap) => !snap.exists)) {
      return NextResponse.json(
        { error: "One or more outbound shipments were not found for this client" },
        { status: 404 }
      );
    }
    const clientSummaries = Array.isArray(body.requestSummaries)
      ? (body.requestSummaries as WarehouseCameraRequestSummary[])
      : [];
    inventoryRequestSummaries =
      clientSummaries.length > 0
        ? clientSummaries.map((row, index) =>
            summarizeWarehouseCameraRequest(row, String(row?.id || `line-${index}`))
          )
        : shipmentSnaps.flatMap((snap, index) =>
            summarizeWarehouseCameraShipment(snap.data() ?? {}, shipmentRequestIds[index])
          );
    inventoryRequestLabels = inventoryRequestSummaries.map(warehouseCameraRequestLabel);
  }

  const ref = adminDb().collection(WAREHOUSE_CAMERA_SESSIONS_COLLECTION).doc();
  const roomName = `prepcorex-${jobType}-${ref.id}`;
  const now = adminFieldValue().serverTimestamp();
  const { fetchOrganizationIdForUserAdmin } = await import("@/lib/organization-tenancy-server");
  const organizationId = await fetchOrganizationIdForUserAdmin(clientUserId);
  const importMimeType = fileImport
    ? String(body.mimeType || "video/webm").slice(0, 100)
    : null;
  const importSizeBytes = fileImport
    ? Math.max(0, Math.floor(Number(body.sizeBytes) || 0))
    : null;
  const payload = {
    roomName,
    clientUserId,
    organizationId,
    clientDisplayName: cleanCameraLabel(body.clientDisplayName, "Client"),
    inventoryRequestIds: jobType === "receive" ? inventoryRequestIds : [],
    shipmentRequestIds: jobType === "receive" || jobType === "return" ? [] : shipmentRequestIds,
    productReturnId: jobType === "return" ? productReturnId : "",
    returnArrivalId: jobType === "return" ? returnArrivalId : "",
    jobType,
    inventoryRequestLabels,
    inventoryRequestSummaries,
    warehouseId,
    warehouseLabel: cleanCameraLabel(body.warehouseLabel, warehouseId),
    operatorId: auth.uid,
    operatorName: cleanCameraLabel(auth.name, "Warehouse"),
    status: fileImport ? "stopped" : "live",
    clipNumber: Math.max(1, Math.floor(Number(body.clipNumber) || 1)),
    mimeType: importMimeType,
    durationMs: fileImport ? 0 : null,
    sizeBytes: importSizeBytes,
    startedAt: now,
    pausedAt: null,
    resumedAt: null,
    endedAt: fileImport ? now : null,
    updatedAt: now,
    uploadError: null,
    driveFile: null,
    ...(fileImport ? { source: "file_import" } : {}),
  };
  await ref.set(payload);

  const serialized = serializeCameraSession(ref.id, {
    ...payload,
    startedAt: new Date(),
    updatedAt: new Date(),
    ...(fileImport ? { endedAt: new Date() } : {}),
  });

  if (fileImport) {
    return NextResponse.json({ session: serialized }, { status: 201 });
  }

  const token = await createWarehouseCameraToken({
    identity: `warehouse-${auth.uid}-${ref.id}`,
    name: auth.name,
    roomName,
    canPublish: true,
  });

  return NextResponse.json(
    {
      session: serialized,
      token,
      url: process.env.LIVEKIT_URL,
      roomName,
    },
    { status: 201 }
  );
}
