import { isMasterAppHost } from "@/lib/organization-host";

type AppRouter = {
  push: (href: string) => void;
  replace: (href: string) => void;
};

/** Partner custom domains can update the URL without swapping the page on client navigation. */
export function partnerHostNeedsFullNavigation(): boolean {
  if (typeof window === "undefined") return false;
  return !isMasterAppHost(window.location.hostname);
}

export function navigateWithRouter(
  router: AppRouter,
  href: string,
  mode: "push" | "replace" = "push"
): void {
  if (partnerHostNeedsFullNavigation()) {
    if (mode === "replace") window.location.replace(href);
    else window.location.assign(href);
    return;
  }
  if (mode === "replace") router.replace(href);
  else router.push(href);
}
