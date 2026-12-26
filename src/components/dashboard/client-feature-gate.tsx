"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { hasRole, hasFeature } from "@/lib/permissions";
import { getRequiredFeatureForPath } from "@/lib/dashboard-routes";
import { canAccessIntegrationPath } from "@/lib/integration-permissions";
import { isClientDelegateProfile } from "@/lib/client-delegate";
import {
  FEATURE_RESTRICTED_TITLE,
  featureRestrictedDescription,
  whiteLabelTeamAccessDescription,
} from "@/lib/feature-restriction";
import { Lock } from "lucide-react";

/**
 * Crystal / frosted overlay: page UI stays visible underneath but cannot be used.
 */
export function RestrictedFeatureOverlay({
  title = FEATURE_RESTRICTED_TITLE,
  description,
  children,
}: {
  title?: string;
  description?: string;
  /** When set, rendered under the glass layer so the UI is visible. */
  children?: React.ReactNode;
} = {}) {
  const { toast } = useToast();
  const { userProfile } = useAuth();
  const pathname = usePathname();
  const resolvedDescription =
    description ?? featureRestrictedDescription(userProfile?.organizationId);

  useEffect(() => {
    toast({
      variant: "destructive",
      title,
      description: resolvedDescription,
    });
    // One toast per restricted path visit (not on every parent re-render).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toast intentionally once per path
  }, [pathname, title, resolvedDescription]);

  return (
    <div className="relative min-h-[60vh] w-full">
      {children ? (
        <div className="pointer-events-none select-none opacity-[0.98]" aria-hidden>
          {children}
        </div>
      ) : (
        <div
          className="absolute inset-0 min-h-[60vh] rounded-xl"
          aria-hidden
          style={{
            background:
              "radial-gradient(ellipse 80% 60% at 50% 40%, rgba(120, 119, 198, 0.08), transparent), radial-gradient(ellipse 60% 80% at 80% 20%, rgba(99, 102, 241, 0.05), transparent)",
          }}
        />
      )}

      <div
        className="absolute inset-0 z-20 flex items-center justify-center rounded-xl p-4 sm:p-6"
        role="dialog"
        aria-modal="true"
        aria-labelledby="restricted-feature-title"
        aria-describedby="restricted-feature-desc"
      >
        {/* Very light veil — page stays ~98% readable; clicks still blocked */}
        <div
          className="absolute inset-0 rounded-xl bg-white/[0.02] backdrop-blur-[1px] dark:bg-slate-950/[0.04]"
          aria-hidden
        />

        <div className="relative z-10 flex max-w-md flex-col items-center justify-center gap-5 rounded-2xl border border-white/60 bg-white/80 px-8 py-10 text-center shadow-2xl shadow-slate-900/15 backdrop-blur-md dark:border-white/15 dark:bg-slate-900/80 dark:shadow-none sm:px-10">
          <div className="flex h-20 w-20 items-center justify-center rounded-full border border-white/50 bg-white/70 shadow-inner dark:bg-white/10">
            <Lock className="h-9 w-9 text-muted-foreground" aria-hidden />
          </div>
          <div className="space-y-2">
            <p
              id="restricted-feature-title"
              className="text-xl font-semibold tracking-tight text-foreground"
            >
              {title}
            </p>
            <p
              id="restricted-feature-desc"
              className="max-w-sm text-sm leading-relaxed text-muted-foreground"
            >
              {resolvedDescription}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ClientFeatureGate({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { userProfile } = useAuth();

  const path = (pathname ?? "").replace(/\/$/, "") || "/";
  if (path === "/dashboard/team-access" && isClientDelegateProfile(userProfile)) {
    return (
      <RestrictedFeatureOverlay
        title="Team access is limited"
        description="Only the client account owner can create or change team logins."
      />
    );
  }
  if (
    path === "/dashboard/team-access" &&
    userProfile &&
    hasRole(userProfile, "user") &&
    !hasRole(userProfile, "admin") &&
    !hasFeature(userProfile, "team_access")
  ) {
    return (
      <RestrictedFeatureOverlay
        title="Team access is not enabled"
        description={whiteLabelTeamAccessDescription(userProfile?.organizationId)}
      />
    );
  }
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
    return <RestrictedFeatureOverlay>{children}</RestrictedFeatureOverlay>;
  }

  if (requiredFeature === "affiliate_dashboard") {
    if (userProfile && hasFeature(userProfile, "affiliate_dashboard")) {
      return <>{children}</>;
    }
    return <RestrictedFeatureOverlay>{children}</RestrictedFeatureOverlay>;
  }

  if (userProfile && hasFeature(userProfile, requiredFeature)) {
    return <>{children}</>;
  }

  return <RestrictedFeatureOverlay>{children}</RestrictedFeatureOverlay>;
}
