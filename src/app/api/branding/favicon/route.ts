import { NextRequest, NextResponse } from "next/server";
import { normalizeBrandingAssetUrl, resolveFaviconUrl } from "@/lib/organization-branding";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";

export const dynamic = "force-dynamic";

const PREPCOREX_ICON = "/PCX%20Testing-11.svg";

/**
 * Host-aware favicon redirect. Used by partner metadata so we do not replace
 * Next.js `app/favicon.ico` file convention (that breaks production builds).
 */
export async function GET(request: NextRequest) {
  try {
    const host = readAppHostFromHeaders(request.headers);
    const resolved = await resolveOrganizationForHost(host);
    if (resolved.ok && !resolved.organization.isMaster) {
      const partnerIcon = normalizeBrandingAssetUrl(resolveFaviconUrl(resolved.organization.branding));
      if (partnerIcon) {
        return NextResponse.redirect(new URL(partnerIcon, request.url), 307);
      }
      // Partner host with no uploaded favicon or logo: do not serve PrepCorex.
      return new NextResponse(null, { status: 404 });
    }
    if (!resolved.ok) {
      return new NextResponse(null, { status: 404 });
    }
  } catch (e) {
    console.error("[api/branding/favicon] resolve failed", e);
    return new NextResponse(null, { status: 404 });
  }

  return NextResponse.redirect(new URL(PREPCOREX_ICON, request.url), 307);
}
