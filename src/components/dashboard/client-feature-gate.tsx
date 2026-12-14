"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { hasRole, hasFeature } from "@/lib/permissions";
import { getRequiredFeatureForPath } from "@/lib/dashboard-routes";
import { canAccessIntegrationPath } from "@/lib/integration-permissions";
import {
  FEATURE_RESTRICTED_DESCRIPTION,
  FEATURE_RESTRICTED_TITLE,
} from "@/lib/feature-restriction";
import { Lock } from "lucide-react";

export function RestrictedFeatureOverlay({
  title = FEATURE_RESTRICTED_TITLE,
  description = FEATURE_RESTRICTED_DESCRIPTION,
}: {
  title?: string;
  description?: string;
} = {}) {
  const { toast } = useToast();
  const pathname = usePathname();

  useEffect(() => {
    toast({
      variant: "destructive",
      title,
      description,
    });
    // One toast per restricted path visit (not on every parent re-render).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toast intentionally once per path
  }, [pathname, title, description]);

  return (
    <div className="relative flex min-h-[60vh] w-full flex-col items-center justify-center overflow-hidden rounded-xl p-6">
      <div
        className="absolute inset-0 rounded-xl"
        aria-hidden
        style={{
          background:
            "radial-gradient(ellipse 80% 60% at 50% 40%, rgba(120, 119, 198, 0.12), transparent), radial-gradient(ellipse 60% 80% at 80% 20%, rgba(99, 102, 241, 0.08), transparent), radial-gradient(ellipse 50% 50% at 20% 80%, rgba(139, 92, 246, 0.06), transparent)",
        }}
      />
      <div className="relative flex flex-col items-center justify-center gap-5 rounded-2xl border border-white/20 bg-white/70 px-10 py-10 text-center shadow-xl shadow-black/5 backdrop-blur-xl dark:border-white/10 dark:bg-white/10 dark:shadow-none">
        <div className="flex h-20 w-20 items-center justify-center rounded-full border border-white/30 bg-white/50 shadow-inner backdrop-blur-sm dark:bg-white/5">
          <Lock className="h-9 w-9 text-muted-foreground" aria-hidden />
        </div>
        <div className="space-y-2">
          <p className="text-xl font-semibold tracking-tight text-foreground">{title}</p>
          <p className="max-w-sm text-sm leading-relaxed text-muted-foreground">{description}</p>
        </div>
      </div>
    </div>
  );
}

export function ClientFeatureGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { userProfile } = useAuth();

  const path = (pathname ?? "").replace(/\/$/, "") || "/";
  const requiredFeature = getRequiredFeatureForPath(path);

  if (!requiredFeature) {
    return <>{children}</>;
  }

  const isSuperAdmin = userProfile && hasRole(userProfile, "admin");
  if (isSuperAdmin) {
    return <>{children}</>;
  }

  const isIntegrationsHubPath =
    path === "/dashboard/integrations" || path.startsWith("/dashboard/integrations/");
  if (
    isIntegrationsHubPath &&
    userProfile &&
    hasRole(userProfile, "sub_admin") &&
    (hasFeature(userProfile, "manage_shopify_orders") ||
      hasFeature(userProfile, "manage_ebay_orders") ||
      hasFeature(userProfile, "manage_shipstation_orders") ||
      hasFeature(userProfile, "manage_veeqo_orders") ||
      hasFeature(userProfile, "manage_woocommerce_orders") ||
      hasFeature(userProfile, "manage_tiktok_orders") ||
      hasFeature(userProfile, "manage_etsy_orders") ||
      hasFeature(userProfile, "manage_amazon_orders"))
  ) {
    return <>{children}</>;
  }

  const integrationAccess = canAccessIntegrationPath(userProfile, path);
  if (integrationAccess !== null) {
    if (integrationAccess) {
      return <>{children}</>;
    }
    return <RestrictedFeatureOverlay />;
  }

  if (requiredFeature === "affiliate_dashboard") {
    if (userProfile && hasFeature(userProfile, "affiliate_dashboard")) {
      return <>{children}</>;
    }
    return <RestrictedFeatureOverlay />;
  }

  if (userProfile && hasFeature(userProfile, requiredFeature)) {
    return <>{children}</>;
  }

  return <RestrictedFeatureOverlay />;
}
