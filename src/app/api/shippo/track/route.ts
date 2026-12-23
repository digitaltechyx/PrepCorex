import { NextRequest, NextResponse } from "next/server";
import { detectCarrier } from "@/lib/carrier-detect";
import {
  fetchCarrierTracking,
  type CarrierTrackFetchResult,
} from "@/lib/carrier-tracking-fetch";
import { adminAuth } from "@/lib/firebase-admin";
import { verifyClientDataIdToken } from "@/lib/client-delegate-server";

const allowedOrigins = [
  "https://prepservicesfba.com",
  "https://www.prepservicesfba.com",
  "http://localhost:3000",
];

function buildCorsHeaders(request: NextRequest) {
  const origin = request.headers.get("origin");
  const corsHeaders: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };

  if (origin && allowedOrigins.includes(origin)) {
    corsHeaders["Access-Control-Allow-Origin"] = origin;
  }

  return corsHeaders;
}

function resolveCarrierHint(trackingNumber: string, carrier?: string | null): string {
  const raw = String(carrier || "").trim().toLowerCase();
  if (raw === "gofo") return "GOFO";
  if (raw === "amazon") return "Amazon Logistics";
  if (raw === "usps") return "USPS";
  if (raw === "ups") return "UPS";
  if (raw === "fedex") return "FedEx";
  if (raw === "dhl") return "DHL";

  // other / unknown / empty → detect from number, else USPS (legacy Track Shipment default)
  const detected = detectCarrier(trackingNumber);
  return detected || "USPS";
}

function splitLocation(location?: string | null): Record<string, string> {
  const text = String(location || "").trim();
  if (!text) return {};
  const parts = text.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return { city: text };
  if (parts.length === 1) return { city: parts[0] };
  if (parts.length === 2) return { city: parts[0], state: parts[1] };
  return { city: parts[0], state: parts[1], zip: parts.slice(2).join(" ") };
}

/** Normalize router result into the Shippo-shaped object Track Shipment UI already expects. */
function toShippoCompatibleTracking(
  trackingNumber: string,
  carrierHint: string,
  result: CarrierTrackFetchResult
): Record<string, unknown> {
  const history = (result.history || []).map((ev) => ({
    status: ev.status || ev.statusLabel || null,
    status_details: ev.statusDetails || null,
    status_date: ev.statusDate || null,
    location: splitLocation(ev.location),
  }));

  const latest = result.history?.[0];
  return {
    tracking_number: trackingNumber,
    carrier: carrierHint,
    provider: result.provider,
    track_url: result.trackUrl || null,
    tracking_status: {
      status: result.status || (result.isUnknown ? "UNKNOWN" : "IN_TRANSIT"),
      status_details: result.statusDetails || result.error || null,
      location: splitLocation(latest?.location),
    },
    tracking_history: history,
  };
}

export async function OPTIONS(request: NextRequest) {
  const corsHeaders = buildCorsHeaders(request);
  return NextResponse.json({}, { headers: corsHeaders });
}

export async function POST(request: NextRequest) {
  const corsHeaders = buildCorsHeaders(request);

  try {
    const body = await request.json();
    const trackingNumber = String(body.trackingNumber || "").trim();
    const carrier = body.carrier != null ? String(body.carrier) : null;

    if (!trackingNumber) {
      return NextResponse.json(
        { error: "Missing required field: trackingNumber" },
        { status: 400, headers: corsHeaders }
      );
    }

    const carrierHint = resolveCarrierHint(trackingNumber, carrier);

    let clientUserId: string | null = null;
    const authHeader = request.headers.get("authorization");
    if (authHeader?.startsWith("Bearer ")) {
      try {
        const decoded = await verifyClientDataIdToken(authHeader.slice(7).trim());
        clientUserId = decoded.uid;
      } catch {
        clientUserId = null;
      }
    }

    const result = await fetchCarrierTracking({
      trackingNumber,
      carrier: carrierHint,
      clientUserId,
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          success: false,
          error: "Failed to get tracking information",
          details: result.error || "Unknown error",
          trackUrl: result.trackUrl || null,
          provider: result.provider,
          tracking: toShippoCompatibleTracking(trackingNumber, carrierHint, result),
        },
        { status: 200, headers: corsHeaders }
      );
    }

    return NextResponse.json(
      {
        success: true,
        provider: result.provider,
        trackUrl: result.trackUrl || null,
        tracking: toShippoCompatibleTracking(trackingNumber, carrierHint, result),
      },
      { headers: corsHeaders }
    );
  } catch (error: unknown) {
    console.error("Error getting tracking info:", error);
    return NextResponse.json(
      {
        error: "Failed to get tracking information",
        details: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500, headers: corsHeaders }
    );
  }
}
