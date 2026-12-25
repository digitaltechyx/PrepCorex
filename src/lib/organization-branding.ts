import type { OrganizationBranding } from "@/types";

/** Partner branding upload limits (client + server share these). */
export type OrgBrandingAssetKind = "logo" | "favicon";

export const ORG_BRANDING_ASSET_LIMITS: Record<
  OrgBrandingAssetKind,
  { maxBytes: number; label: string; accept: string; mimeTypes: string[]; hint: string }
> = {
  logo: {
    maxBytes: 2 * 1024 * 1024,
    label: "2 MB",
    accept: "image/png,image/jpeg,image/webp,image/svg+xml",
    mimeTypes: ["image/png", "image/jpeg", "image/webp", "image/svg+xml"],
    hint: "PNG, JPG, WebP or SVG · max 2 MB · square (1:1) works best, e.g. 512×512 px.",
  },
  favicon: {
    maxBytes: 512 * 1024,
    label: "512 KB",
    accept: "image/png,image/x-icon,image/vnd.microsoft.icon,image/svg+xml,image/webp",
    mimeTypes: [
      "image/png",
      "image/x-icon",
      "image/vnd.microsoft.icon",
      "image/svg+xml",
      "image/webp",
    ],
    hint: "PNG, ICO, SVG or WebP · max 512 KB · square, 32–256 px (e.g. 64×64).",
  },
};

/** Returns an error message, or null when the file is acceptable. */
export function validateBrandingAssetFile(
  kind: OrgBrandingAssetKind,
  file: { size: number; type: string; name?: string }
): string | null {
  const limits = ORG_BRANDING_ASSET_LIMITS[kind];
  const type = String(file.type || "").toLowerCase();
  const name = String(file.name || "").toLowerCase();
  const icoByName = kind === "favicon" && name.endsWith(".ico");
  if (!limits.mimeTypes.includes(type) && !icoByName) {
    return `Unsupported file type. ${limits.hint}`;
  }
  if (file.size <= 0) return "The selected file is empty.";
  if (file.size > limits.maxBytes) {
    return `File is too large (${(file.size / 1024).toFixed(0)} KB). Max for ${kind} is ${limits.label}.`;
  }
  return null;
}

/** Convert #RRGGBB to space-separated HSL channels for shadcn CSS vars. */
export function hexToHslChannels(hex: string | null | undefined): string | null {
  const raw = String(hex || "").trim();
  const m = /^#?([0-9a-f]{6})$/i.exec(raw);
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
        break;
      case g:
        h = ((b - r) / d + 2) / 6;
        break;
      default:
        h = ((r - g) / d + 4) / 6;
        break;
    }
  }
  const H = Math.round(h * 360);
  const S = Math.round(s * 100);
  const L = Math.round(l * 100);
  return `${H} ${S}% ${L}%`;
}

export function resolveAppDisplayName(branding: OrganizationBranding | null | undefined, fallbackName?: string | null): string {
  return (
    String(branding?.appName || "").trim() ||
    String(fallbackName || "").trim() ||
    "PrepCorex"
  );
}

/** Accept a real image URL, including a pasted HTML image tag. */
export function normalizeBrandingAssetUrl(value: string | null | undefined): string | null {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const fromHtml = raw.match(/https?:\/\/[^\s"'<>]+/i);
  const candidate = (fromHtml ? fromHtml[0] : raw).replace(/&amp;/g, "&").trim();
  if (!candidate) return null;
  if (candidate.startsWith("/") && !candidate.startsWith("//")) return candidate;
  try {
    const url = new URL(candidate);
    if (url.protocol === "http:" || url.protocol === "https:") return url.toString();
  } catch {
    return null;
  }
  return null;
}

/** Prefer explicit favicon; fall back to logo so partner tabs are not PrepCorex. */
export function resolveFaviconUrl(
  branding: OrganizationBranding | null | undefined
): string | null {
  return (
    normalizeBrandingAssetUrl(branding?.faviconUrl) ||
    normalizeBrandingAssetUrl(branding?.logoUrl) ||
    null
  );
}

/** Update every browser icon link so Next.js metadata icons do not keep PrepCorex. */
export function applyDocumentFavicon(url: string | null | undefined): void {
  if (typeof document === "undefined") return;
  const href = normalizeBrandingAssetUrl(url);
  if (!href) return;

  const selectors = [
    "link[rel='icon']",
    "link[rel='shortcut icon']",
    "link[rel=\"shortcut icon\"]",
    "link[rel='apple-touch-icon']",
  ];
  const existing = document.querySelectorAll(selectors.join(","));
  existing.forEach((node) => {
    const el = node as HTMLLinkElement;
    // Drop Next's baked-in /favicon.ico hint so the partner URL wins.
    if ((el.getAttribute("href") || "").includes("favicon.ico")) {
      el.remove();
      return;
    }
    el.href = href;
    el.removeAttribute("sizes");
  });

  const stillHasIcon = document.querySelector("link[rel='icon'], link[rel='shortcut icon']");
  if (!stillHasIcon) {
    const link = document.createElement("link");
    link.rel = "icon";
    link.href = href;
    document.head.appendChild(link);
  }

  const apple = document.querySelector("link[rel='apple-touch-icon']") as HTMLLinkElement | null;
  if (apple) apple.href = href;
}

export function resolveEmailFromName(branding: OrganizationBranding | null | undefined, fallbackName?: string | null): string {
  return (
    String(branding?.emailFromName || "").trim() ||
    resolveAppDisplayName(branding, fallbackName)
  );
}

/** Apply (or clear) org theme on documentElement. */
export function applyOrganizationTheme(branding: OrganizationBranding | null | undefined): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const channels = hexToHslChannels(branding?.primaryColor || null);
  if (channels) {
    root.style.setProperty("--primary", channels);
    root.dataset.orgTheme = "1";
  } else if (root.dataset.orgTheme === "1") {
    root.style.removeProperty("--primary");
    delete root.dataset.orgTheme;
  }
}
