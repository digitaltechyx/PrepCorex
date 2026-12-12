/**
 * Firebase Admin generate*Link returns a firebaseapp.com (or console action URL) link.
 * Rewrite it onto the current app origin so partner domains keep their branding on
 * /auth/action instead of bouncing through PrepCorex.
 */
export function rewriteFirebaseAuthLinkToAppOrigin(
  firebaseLink: string,
  appOrigin: string
): string {
  try {
    const src = new URL(firebaseLink);
    const origin = appOrigin.replace(/\/$/, "");
    const out = new URL("/auth/action", `${origin}/`);
    src.searchParams.forEach((value, key) => {
      out.searchParams.set(key, value);
    });
    return out.toString();
  } catch {
    return firebaseLink;
  }
}

export function requestOriginFromHost(
  request: { headers: Headers; nextUrl?: { protocol?: string } },
  host: string
): string {
  const proto =
    request.headers.get("x-forwarded-proto") ||
    (host.includes("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`.replace(/\/$/, "");
}
