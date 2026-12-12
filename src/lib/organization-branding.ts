import type { OrganizationBranding } from "@/types";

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

/** Prefer explicit favicon; fall back to logo so partner tabs are not PrepCorex. */
export function resolveFaviconUrl(
  branding: OrganizationBranding | null | undefined
): string | null {
  return (
    String(branding?.faviconUrl || "").trim() ||
    String(branding?.logoUrl || "").trim() ||
    null
  );
}

/** Update every browser icon link so Next.js metadata icons do not keep PrepCorex. */
export function applyDocumentFavicon(url: string | null | undefined): void {
  if (typeof document === "undefined") return;
  const href = String(url || "").trim();
  if (!href) return;

  const selectors = [
    "link[rel='icon']",
    "link[rel='shortcut icon']",
    "link[rel=\"shortcut icon\"]",
    "link[rel='apple-touch-icon']",
  ];
  const existing = document.querySelectorAll(selectors.join(","));
  if (existing.length > 0) {
    existing.forEach((node) => {
      (node as HTMLLinkElement).href = href;
    });
    return;
  }

  const link = document.createElement("link");
  link.rel = "icon";
  link.href = href;
  document.head.appendChild(link);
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
