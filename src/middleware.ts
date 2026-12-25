import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

/**
 * White-label Phase 2: rewrite `/favicon.ico` through the host-aware branding API.
 * Browsers still request the static file convention even when metadata links point
 * at the partner logo.
 *
 * Do not override request headers here. Copying headers into
 * `NextResponse.next({ request: { headers } })` can break App Router client
 * navigation: the address bar changes and the previous page stays on screen.
 * Host resolution already reads `x-forwarded-host` / `host`.
 */
export function middleware(request: NextRequest) {
  if (request.nextUrl.pathname === "/favicon.ico") {
    const url = request.nextUrl.clone();
    url.pathname = "/api/branding/favicon";
    return NextResponse.rewrite(url);
  }

  return NextResponse.next();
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
