import { NextRequest, NextResponse } from 'next/server';
import { applyBuyLabelsMarkup } from '@/lib/buy-labels-markup';
import { adminDb } from '@/lib/firebase-admin';
import { resolveBuyLabelsRateOptions } from '@/lib/label-billing-admin';
import { verifyClientDataBearerToken } from "@/lib/client-delegate-server";
import {
  normalizeBuyLabelNote,
  shippoExtraFromLabelNote,
} from '@/lib/buy-label-note';
import { normalizeShippingAddressForShippo } from '@/lib/location-shipping-address';

const SHIPPO_API_BASE = 'https://api.goshippo.com';

function shippoDistanceUnit(raw: unknown): string {
  const value = String(raw || "in").trim().toLowerCase();
  if (value === "in" || value === "inch" || value === "inches") return "in";
  if (value === "ft" || value === "foot" || value === "feet") return "ft";
  if (value === "cm" || value === "centimeter" || value === "centimeters") return "cm";
  if (value === "m" || value === "meter" || value === "meters") return "m";
  return "in";
}

function shippoMassUnit(raw: unknown): string {
  const value = String(raw || "lb").trim().toLowerCase();
  if (value === "lb" || value === "lbs" || value === "pound" || value === "pounds") return "lb";
  if (value === "oz" || value === "ounce" || value === "ounces") return "oz";
  if (value === "kg" || value === "kilogram" || value === "kilograms") return "kg";
  if (value === "g" || value === "gram" || value === "grams") return "g";
  return "lb";
}

function formatShippoError(errorData: unknown): string {
  if (errorData == null) return "Unknown error";
  if (typeof errorData === "string") return errorData.trim() || "Unknown error";
  if (Array.isArray(errorData)) {
    const parts = errorData.map((item) => formatShippoError(item)).filter((item) => item !== "Unknown error");
    return parts.join("; ") || "Unknown error";
  }
  if (typeof errorData !== "object") return String(errorData);

  const record = errorData as Record<string, unknown>;
  if (typeof record.detail === "string" && record.detail.trim()) return record.detail.trim();
  if (typeof record.message === "string" && record.message.trim()) return record.message.trim();

  const parts: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (key === "messages") continue;
    if (typeof value === "string" && value.trim()) {
      parts.push(`${key}: ${value.trim()}`);
      continue;
    }
    if (Array.isArray(value) && value.length > 0) {
      parts.push(`${key}: ${value.map((item) => String(item)).join(", ")}`);
    }
  }
  return parts.join("; ") || "Unknown error";
}

const allowedOrigins = [
  "https://prepservicesfba.com",
  "https://www.prepservicesfba.com",
  "http://localhost:3000", // For local testing
];

function buildCorsHeaders(request: NextRequest) {
  const origin = request.headers.get("origin");
  const corsHeaders: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Credentials": "false",
  };

  // Allow requests from allowed origins or if origin matches prepservicesfba.com domain
  if (origin) {
    if (allowedOrigins.includes(origin) || origin.includes('prepservicesfba.com')) {
      corsHeaders["Access-Control-Allow-Origin"] = origin;
    }
  } else {
    // If no origin header (e.g., same-origin request), allow it
    corsHeaders["Access-Control-Allow-Origin"] = "*";
  }

  return corsHeaders;
}

export async function OPTIONS(request: NextRequest) {
  const corsHeaders = buildCorsHeaders(request);
  return NextResponse.json({}, { headers: corsHeaders });
}

export async function POST(request: NextRequest) {
  const corsHeaders = buildCorsHeaders(request);
  try {
    const body = await request.json();
    const { fromAddress, toAddress, parcel } = body;
    const labelNote = normalizeBuyLabelNote(body.labelNote ?? body.note ?? body.reference);
    const shippoExtra = shippoExtraFromLabelNote(labelNote);

    // Validate required fields
    if (!fromAddress || !toAddress || !parcel) {
      return NextResponse.json(
        { error: 'Missing required fields: fromAddress, toAddress, parcel' },
        { status: 400, headers: corsHeaders }
      );
    }

    const decoded = await verifyClientDataBearerToken(request);
    const rateOpts = await resolveBuyLabelsRateOptions(adminDb(), decoded?.uid);
    if (!rateOpts.allowShippo) {
      return NextResponse.json(
        { error: 'Shippo rates are not enabled for this account.' },
        { status: 403, headers: corsHeaders }
      );
    }

    if (!process.env.SHIPPO_API_KEY) {
      return NextResponse.json(
        { 
          error: 'Shippo API key not configured',
          hint: 'Please add SHIPPO_API_KEY to your environment variables'
        },
        { status: 500, headers: corsHeaders }
      );
    }

    const normalizedFrom = normalizeShippingAddressForShippo(fromAddress);
    const normalizedTo = normalizeShippingAddressForShippo(toAddress);

    // Prepare Shippo address format
    const shippoFromAddress = {
      name: normalizedFrom.name,
      street1: normalizedFrom.street1,
      street2: normalizedFrom.street2 || '',
      city: normalizedFrom.city,
      state: normalizedFrom.state,
      zip: normalizedFrom.zip,
      country: normalizedFrom.country,
      phone: normalizedFrom.phone || '',
      email: normalizedFrom.email || '',
    };

    const shippoToAddress = {
      name: normalizedTo.name,
      street1: normalizedTo.street1,
      street2: normalizedTo.street2 || '',
      city: normalizedTo.city,
      state: normalizedTo.state,
      zip: normalizedTo.zip,
      country: normalizedTo.country,
      phone: normalizedTo.phone || '',
      email: normalizedTo.email || '',
    };

    // Prepare parcel dimensions
    const shippoParcel = {
      length: String(parcel.length ?? ""),
      width: String(parcel.width ?? ""),
      height: String(parcel.height ?? ""),
      distance_unit: shippoDistanceUnit(parcel.distanceUnit),
      weight: String(parcel.weight ?? ""),
      mass_unit: shippoMassUnit(parcel.weightUnit),
    };

    // Create shipment in Shippo
    const shipmentResponse = await fetch(`${SHIPPO_API_BASE}/shipments/`, {
      method: 'POST',
      headers: {
        'Authorization': `ShippoToken ${process.env.SHIPPO_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        address_from: shippoFromAddress,
        address_to: shippoToAddress,
        parcels: [shippoParcel],
        async: false,
        ...(shippoExtra.reference_1 || shippoExtra.metadata
          ? {
              extra: {
                ...(shippoExtra.reference_1
                  ? { reference_1: shippoExtra.reference_1 }
                  : {}),
                ...(shippoExtra.reference_2
                  ? { reference_2: shippoExtra.reference_2 }
                  : {}),
              },
              ...(shippoExtra.metadata ? { metadata: shippoExtra.metadata } : {}),
            }
          : {}),
      }),
    });

    if (!shipmentResponse.ok) {
      const errorData = await shipmentResponse.json();
      console.error('Shippo shipment creation error:', errorData);
      return NextResponse.json(
        { 
          error: 'Failed to create shipment',
          details: formatShippoError(errorData)
        },
        { status: shipmentResponse.status, headers: corsHeaders }
      );
    }

    const shipment = await shipmentResponse.json();

    // Get rates for the shipment
    const ratesResponse = await fetch(`${SHIPPO_API_BASE}/shipments/${shipment.object_id}/rates/`, {
      method: 'GET',
      headers: {
        'Authorization': `ShippoToken ${process.env.SHIPPO_API_KEY}`,
        'Content-Type': 'application/json',
      },
    });

    if (!ratesResponse.ok) {
      const errorData = await ratesResponse.json();
      console.error('Shippo rates error:', errorData);
      return NextResponse.json(
        { 
          error: 'Failed to get rates',
          details: formatShippoError(errorData)
        },
        { status: ratesResponse.status, headers: corsHeaders }
      );
    }

    const ratesData = await ratesResponse.json();
    const rates = Array.isArray(ratesData.results) ? ratesData.results : ratesData;

    // Format rates for frontend and add per-client (or default) admin markup
    const formattedRates = rates.map((rate: any) => {
      const baseAmount = parseFloat(rate.amount) || 0;
      const markedUpAmount = applyBuyLabelsMarkup(baseAmount, rateOpts.markupDollars);
      
      return {
        object_id: rate.object_id,
        amount: markedUpAmount,
        originalAmount: rate.amount,
        currency: rate.currency,
        provider: rate.provider,
        servicelevel: {
          name: rate.servicelevel?.name || rate.servicelevel_name || 'Standard',
          token: rate.servicelevel?.token || rate.servicelevel_token || '',
        },
        estimated_days: rate.estimated_days,
        shipment: shipment.object_id,
        labelProvider: 'shippo' as const,
      };
    });

    return NextResponse.json({
      rates: formattedRates,
      shipment_id: shipment.object_id,
    }, { headers: corsHeaders });

  } catch (error: any) {
    console.error('Error getting shipping rates:', error);
    return NextResponse.json(
      { 
        error: 'Failed to get shipping rates',
        details: error.message 
      },
      { status: 500, headers: corsHeaders }
    );
  }
}


