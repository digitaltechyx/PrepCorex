import { NextRequest, NextResponse } from "next/server";
import { adminAuth } from "@/lib/firebase-admin";
import { loadEffectiveClientProfile } from "@/lib/client-delegate-server";

export const dynamic = "force-dynamic";

function jsonSafe(value: unknown): unknown {
  if (value == null) return value;
  if (typeof value === "object" && value !== null && "toDate" in value && typeof (value as { toDate?: unknown }).toDate === "function") {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (key === "password") continue;
      out[key] = jsonSafe(nested);
    }
    return out;
  }
  return value;
}

export async function GET(request: NextRequest) {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const token = header.slice("Bearer ".length).trim();
  if (!token) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const decoded = await adminAuth().verifyIdToken(token);
    const profile = await loadEffectiveClientProfile(decoded.uid);
    if (!profile?.isClientDelegate || !profile.clientAccountOwnerUid) {
      return NextResponse.json({ error: "Team login is required." }, { status: 403 });
    }
    return NextResponse.json({ profile: jsonSafe(profile) });
  } catch (error) {
    console.error("[GET /api/account/delegate-owner]", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load client account." },
      { status: 500 }
    );
  }
}
