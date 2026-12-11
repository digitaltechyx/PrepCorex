import { NextRequest, NextResponse } from "next/server";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";

export const dynamic = "force-dynamic";

/**
 * Public org branding for the current request host.
 * Cached server-side 5 min per host (see resolveOrganizationForHost).
 */
export async function GET(request: NextRequest) {
  try {
    const host = readAppHostFromHeaders(request.headers);
    const org = await resolveOrganizationForHost(host);
    return NextResponse.json({
      success: true,
      organization: org,
    });
  } catch (e) {
    return NextResponse.json(
      {
        error: e instanceof Error ? e.message : "Failed to resolve organization",
      },
      { status: 500 }
    );
  }
}
