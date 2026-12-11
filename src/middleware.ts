import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { normalizeAppHost } from "@/lib/organization-host";

/**
 * White-label Phase 2: stamp normalized host on every request so server
 * code can resolve organization without re-parsing proxy headers.
 */
export function middleware(request: NextRequest) {
  const raw =
    request.headers.get("x-forwarded-host") ||
    request.headers.get("host") ||
    "";
  const host = normalizeAppHost(raw);
  const requestHeaders = new Headers(request.headers);
  if (host) requestHeaders.set("x-app-host", host);

  return NextResponse.next({
    request: { headers: requestHeaders },
  });
}

export const config = {
  matcher: [
    /*
     * Run on app routes; skip static assets and Next internals.
     */
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml|webmanifest)$).*)",
  ],
};
