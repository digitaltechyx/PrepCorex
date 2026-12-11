/**
 * White-label Phase 8 — Option A shared integrations host.
 *
 * Product UI stays on the partner domain. OAuth redirects and webhook
 * registration URLs use INTEGRATIONS_PUBLIC_URL (or NEXT_PUBLIC_INTEGRATIONS_HOST)
 * so developer portals only need one stable callback host.
 *
 * After OAuth, bounce the user back to the partner return host carried in state.
 */

function stripTrailingSlash(url: string): string {
  return url.replace(/\/$/, "");
}

/** Public base for OAuth redirects + webhook endpoints (Option A). */
export function getIntegrationsBaseUrl(): string {
  const fromEnv =
    process.env.INTEGRATIONS_PUBLIC_URL?.trim() ||
    process.env.NEXT_PUBLIC_INTEGRATIONS_HOST?.trim() ||
    "";
  if (fromEnv) return stripTrailingSlash(fromEnv);

  // Fallback: same app URL (dev / single-host deployments).
  const app =
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    process.env.VERCEL_URL?.trim() ||
    "";
  if (!app) return "";
  if (app.startsWith("http://") || app.startsWith("https://")) {
    return stripTrailingSlash(app);
  }
  return stripTrailingSlash(`https://${app}`);
}

/** Absolute URL on the integrations host. */
export function integrationsAbsoluteUrl(path: string): string {
  const base = getIntegrationsBaseUrl();
  if (!base) {
    throw new Error(
      "Integrations base URL not configured. Set INTEGRATIONS_PUBLIC_URL or NEXT_PUBLIC_APP_URL."
    );
  }
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${base}${p}`;
}

/**
 * Prefer integrations host for OAuth/webhooks; allow explicit override
 * (tests / legacy callers that pass a base).
 */
export function resolveOAuthBaseUrl(override?: string | null): string {
  const explicit = String(override || "").trim();
  if (explicit) return stripTrailingSlash(explicit);
  const integrations = getIntegrationsBaseUrl();
  if (integrations) return integrations;
  throw new Error(
    "App base URL not configured. Set INTEGRATIONS_PUBLIC_URL or NEXT_PUBLIC_APP_URL."
  );
}

/** Normalize a hostname or URL to hostname only (lowercase, no port). */
export function normalizeReturnHost(hostOrUrl: string | null | undefined): string | null {
  const raw = String(hostOrUrl || "").trim();
  if (!raw) return null;
  try {
    const withProto = raw.includes("://") ? raw : `https://${raw}`;
    const u = new URL(withProto);
    return u.hostname.toLowerCase() || null;
  } catch {
    return raw.replace(/^https?:\/\//i, "").split("/")[0]?.toLowerCase() || null;
  }
}

/**
 * Build a safe https return URL on the partner host after OAuth completes.
 * Only http(s) absolute paths on the given host — never open redirects to other hosts.
 */
export function buildPartnerReturnUrl(input: {
  returnHost?: string | null;
  path?: string | null;
  query?: Record<string, string | undefined | null>;
}): string | null {
  const host = normalizeReturnHost(input.returnHost);
  if (!host) return null;
  const path = String(input.path || "/dashboard/integrations").startsWith("/")
    ? String(input.path || "/dashboard/integrations")
    : `/${input.path}`;
  const url = new URL(`https://${host}${path}`);
  if (input.query) {
    for (const [k, v] of Object.entries(input.query)) {
      if (v != null && String(v).trim()) url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

/** Encode opaque OAuth state payload (base64url JSON). */
export function encodeIntegrationsOAuthState(payload: Record<string, unknown>): string {
  const json = JSON.stringify(payload);
  return Buffer.from(json, "utf8").toString("base64url");
}

export function decodeIntegrationsOAuthState(
  state: string | null | undefined
): Record<string, unknown> | null {
  const raw = String(state || "").trim();
  if (!raw) return null;
  try {
    const json = Buffer.from(raw, "base64url").toString("utf8");
    const data = JSON.parse(json);
    return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
