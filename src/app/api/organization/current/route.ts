import { NextRequest, NextResponse } from "next/server";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";

export const dynamic = "force-dynamic";

/**
 * Public org branding for the current request host.
 * Cached server-side 60 seconds per host (see resolveOrganizationForHost).
 * Fail-closed: unknown / draft / suspended / unverified partner hosts do not fall back to PrepCorex.
 */
export async function GET(request: NextRequest) {
  try {
    const host = readAppHostFromHeaders(request.headers);
    const result = await resolveOrganizationForHost(host);
    if (!result.ok) {
      return NextResponse.json(
        {
          success: false,
          error: "Organization unavailable for this domain.",
          reason: result.reason,
          host: result.host,
        },
        { status: 404 }
      );
    }
    return NextResponse.json({
      success: true,
      organization: result.organization,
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
