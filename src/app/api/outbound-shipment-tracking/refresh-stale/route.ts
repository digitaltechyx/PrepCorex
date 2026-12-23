import { NextRequest, NextResponse } from "next/server";
import { adminAuth } from "@/lib/firebase-admin";
import { refreshStaleOutboundShipmentTrackingsForUser } from "@/lib/outbound-shipment-tracking-service";
import { verifyClientDataIdToken } from "@/lib/client-delegate-server";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const REFRESH_COOLDOWN_MS = 15 * 60 * 1000;
const refreshJobs = new Map<string, Promise<number>>();
const lastRefreshAt = new Map<string, number>();

async function refreshUserOnce(userId: string): Promise<{
  refreshedDocs: number;
  cached: boolean;
}> {
  const last = lastRefreshAt.get(userId) ?? 0;
  if (Date.now() - last < REFRESH_COOLDOWN_MS) {
    return { refreshedDocs: 0, cached: true };
  }

  const existing = refreshJobs.get(userId);
  if (existing) {
    return { refreshedDocs: await existing, cached: true };
  }

  const job = refreshStaleOutboundShipmentTrackingsForUser(userId);
  refreshJobs.set(userId, job);
  try {
    const refreshedDocs = await job;
    lastRefreshAt.set(userId, Date.now());
    return { refreshedDocs, cached: false };
  } finally {
    refreshJobs.delete(userId);
  }
}

/** Client Shipped Orders page-load refresh (throttled). Same pattern as inbound. */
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
    if (userId !== decoded.uid) {
      const { adminDb } = await import("@/lib/firebase-admin");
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

    const { refreshedDocs, cached } = await refreshUserOnce(userId);
    return NextResponse.json({
      success: true,
      refreshedDocs,
      cached,
      message:
        refreshedDocs > 0
          ? `Refreshed tracking for ${refreshedDocs} shipment(s).`
          : "All outbound trackings are up to date.",
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Refresh failed" },
      { status: 500 }
    );
  }
}
