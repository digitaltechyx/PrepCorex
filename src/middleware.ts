import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { normalizeAppHost } from "@/lib/organization-host";

/**
 * White-label Phase 2: stamp normalized host on every request so server
 * code can resolve organization without re-parsing proxy headers.
 *
 * Also rewrite `/favicon.ico` through the host-aware branding API. Browsers
 * still request the static file convention (PrepCorex ICO) even when metadata
 * links point at the partner logo — without this rewrite the tab icon stays PrepCorex.
 */
export function middleware(request: NextRequest) {
  const raw =
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    "";
  const host = normalizeAppHost(raw);
  const requestHeaders = new Headers(request.headers);
  if (host) requestHeaders.set("x-app-host", host);

  if (request.nextUrl.pathname === "/favicon.ico") {
    const url = request.nextUrl.clone();
    url.pathname = "/api/branding/favicon";
    return NextResponse.rewrite(url, {
      request: { headers: requestHeaders },
    });
  }

  return NextResponse.next({
    request: { headers: requestHeaders },
  });
}

export const config = {
  matcher: [
    "/favicon.ico",
    /*
     * Run on app routes; skip other static assets and Next internals.
     */
    "/((?!_next/static|_next/image|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml|webmanifest)$).*)",
  ],
};
