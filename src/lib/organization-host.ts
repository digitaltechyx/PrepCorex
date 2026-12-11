import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

/** Hostnames that always map to the PrepCorex master organization. */
export const MASTER_ORGANIZATION_HOSTS = new Set([
  "prepcorex.com",
  "www.prepcorex.com",
  "app.prepcorex.com",
  "localhost",
  "127.0.0.1",
]);

/**
 * Normalize a Host / X-Forwarded-Host value for org lookup.
 * Strips port, lowercases, removes trailing dot, optional www.
 */
export function normalizeAppHost(raw: string | null | undefined): string {
  let host = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");
  // "a.com, b.com" from some proxies — take the first.
  if (host.includes(",")) host = host.split(",")[0]!.trim();
  if (host.startsWith("www.")) host = host.slice(4);
  return host;
}

export function isMasterAppHost(host: string): boolean {
  const h = normalizeAppHost(host);
  if (!h) return true;
  if (MASTER_ORGANIZATION_HOSTS.has(h) || MASTER_ORGANIZATION_HOSTS.has(`www.${h}`)) {
    return true;
  }
  // Vercel preview / project URLs stay on PrepCorex branding.
  if (h.endsWith(".vercel.app")) return true;
  return false;
}

export function masterOrganizationRef() {
  return { organizationId: MASTER_ORGANIZATION_ID, isMasterHost: true as const };
}
