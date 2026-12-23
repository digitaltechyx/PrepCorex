import { NextRequest, NextResponse } from "next/server";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { refreshOutboundShipmentTrackingsForShipment } from "@/lib/outbound-shipment-tracking-service";
import { verifyClientDataIdToken } from "@/lib/client-delegate-server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Per-doc cooldown so Refresh spam does not burn Shippo / Firestore. */
const DOC_COOLDOWN_MS = 30 * 1000;
const lastDocRefreshAt = new Map<string, number>();

/**
 * Force-refresh carrier status for one shipped / shipment request doc.
 * Client Outbound tracking dialog Refresh button.
 */
export async function POST(request: NextRequest) {
  try {
    const authHeader = request.headers.get("authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const token = authHeader.slice(7).trim();
    const decoded = await verifyClientDataIdToken(token);

    const body = await request.json().catch(() => ({}));
    let userId = String(body.userId || decoded.uid).trim();
    const shippedId = String(body.shippedId || "").trim() || null;
    const shipmentRequestId = String(body.shipmentRequestId || "").trim() || null;

    if (!shippedId && !shipmentRequestId) {
      return NextResponse.json(
        { error: "shippedId or shipmentRequestId is required" },
        { status: 400 }
      );
    }

    if (userId !== decoded.uid) {
      const snap = await adminDb().collection("users").doc(decoded.uid).get();
      const role = snap.data()?.role;
      const roles = snap.data()?.roles;
      const isAdmin =
        role === "admin" ||
        role === "sub_admin" ||
        (Array.isArray(roles) && roles.includes("admin"));
      if (!isAdmin) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    const cooldownKey = `${userId}:${shippedId || ""}:${shipmentRequestId || ""}`;
    const last = lastDocRefreshAt.get(cooldownKey) ?? 0;
    if (Date.now() - last < DOC_COOLDOWN_MS) {
      return NextResponse.json(
        {
          error: "Please wait a few seconds before refreshing again.",
          cached: true,
        },
        { status: 429 }
      );
    }

    const trackings = await refreshOutboundShipmentTrackingsForShipment({
      userId,
      shippedId,
      shipmentRequestId,
    });
    lastDocRefreshAt.set(cooldownKey, Date.now());

    return NextResponse.json({
      success: true,
      trackings,
      message:
        trackings.length > 0
          ? "Tracking status updated."
          : "No tracking numbers on file.",
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Refresh failed" },
      { status: 500 }
    );
  }
}
