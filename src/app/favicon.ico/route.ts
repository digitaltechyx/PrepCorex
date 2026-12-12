import { NextRequest, NextResponse } from "next/server";
import { resolveFaviconUrl } from "@/lib/organization-branding";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";

export const dynamic = "force-dynamic";

const PREPCOREX_ICON = "/PCX%20Testing-11.svg";

/**
 * Host-aware favicon so partner domains do not keep the PrepCorex tab icon.
 * Browsers often request /favicon.ico even when <link rel="icon"> points elsewhere.
 */
export async function GET(request: NextRequest) {
  try {
    const host = readAppHostFromHeaders(request.headers);
    const resolved = await resolveOrganizationForHost(host);
    if (resolved.ok && !resolved.organization.isMaster) {
      const partnerIcon = resolveFaviconUrl(resolved.organization.branding);
      if (partnerIcon) {
        return NextResponse.redirect(partnerIcon, 307);
      }
    }
  } catch (e) {
    console.error("[favicon.ico] resolve failed", e);
  }

  return NextResponse.redirect(new URL(PREPCOREX_ICON, request.url), 307);
}
