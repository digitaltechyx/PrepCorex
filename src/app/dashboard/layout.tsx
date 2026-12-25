"use client";

import { useEffect, useState } from "react";
import { useRouter, usePathname } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { Loader2, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ProfileDialog } from "@/components/dashboard/profile-dialog";
import { DashboardSidebar } from "@/components/dashboard/dashboard-sidebar";
import { DashboardHeader } from "@/components/dashboard/dashboard-header";
import { ClientFeatureGate } from "@/components/dashboard/client-feature-gate";
import { ClientAccountRestrictedOverlay } from "@/components/dashboard/client-account-restricted-overlay";
import { ClientInvoiceLateFeeNotice } from "@/components/dashboard/client-invoice-late-fee-notice";
import { LexiClientChat } from "@/components/dashboard/lexi/lexi-client-chat";
import { UserAuditActivityTracker } from "@/components/audit/user-audit-activity-tracker";
import { DashboardNavProvider } from "@/contexts/dashboard-nav-context";
import { hasRole, getUserRoles, isAccountActivated, hasFeature } from "@/lib/permissions";
import { CLIENT_ACTIVATE_ACCOUNT_PATH } from "@/lib/auth-redirect";
import { navigateWithRouter } from "@/lib/partner-navigation";
import { isClientDelegateProfile } from "@/lib/client-delegate";
import { isEmailVerificationSatisfied } from "@/lib/email-verification";
import { userRequiresEmailVerification } from "@/lib/email-verification";
import { loginPathWithNext } from "@/lib/safe-redirect";
import { useViewAsClient } from "@/contexts/view-as-client-context";
import {
  SidebarProvider,
  SidebarInset,
} from "@/components/ui/sidebar";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, userProfile, loading, signOut } = useAuth();
  const { isViewingAsClient, targetLoading, isViewAsPending, viewAsError, clearViewAs } =
    useViewAsClient();
  const router = useRouter();
  const pathname = usePathname();
  const [showProfile, setShowProfile] = useState(false);

  const handleProfileClick = () => {
    setShowProfile(!showProfile);
    // Also notify the page to toggle its Profile section
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('toggle-profile'));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  // Admin/sub_admin without a client role were linked to /dashboard/integrations (legacy) but the client
  // sidebar only lists items for "user" / "commission_agent", so nav appeared empty. Send them to the admin hub.
  useEffect(() => {
    if (loading || !user || !userProfile || !pathname) return;
    const hub =
      pathname === "/dashboard/integrations" || pathname === "/dashboard/integrations/";
    if (!hub) return;
    const hasAdminRole = hasRole(userProfile, "admin") || hasRole(userProfile, "sub_admin");
    const hasUserRole = hasRole(userProfile, "user");
    const hasAgentRole = hasRole(userProfile, "commission_agent");
    const canManageOrderIntegrations =
      hasFeature(userProfile, "manage_shopify_orders") ||
      hasFeature(userProfile, "manage_ebay_orders") ||
      hasFeature(userProfile, "manage_shipstation_orders") ||
      hasFeature(userProfile, "manage_veeqo_orders") ||
      hasFeature(userProfile, "manage_woocommerce_orders") ||
      hasFeature(userProfile, "manage_tiktok_orders") ||
      hasFeature(userProfile, "manage_etsy_orders") ||
      hasFeature(userProfile, "manage_amazon_orders");
    if (hasAdminRole && !hasUserRole && !hasAgentRole && canManageOrderIntegrations) {
      navigateWithRouter(router, "/admin/dashboard/integrations");
    }
  }, [loading, user, userProfile, pathname, router]);

  useEffect(() => {
    // Wait for both auth and profile to finish loading
    if (!loading && user) {
      // Wait for view-as bootstrap so we don't treat the admin as a normal
      // /dashboard visitor and bounce them to /admin (then later to /login).
      if (targetLoading || isViewAsPending) return;

      // A ?viewAs= preview failed: stay put and show the reason (see render below) instead of
      // treating the signed-in admin/partner as a normal /dashboard visitor.
      if (viewAsError) return;

      // If userProfile is still null but user exists, wait a bit more
      if (userProfile === null) {
        // User exists but profile not loaded yet - wait
        return;
      }

      // Admin previewing a client account — stay on client dashboard UI.
      if (isViewingAsClient) {
        return;
      }
      
      // Now we have both user and userProfile
      const userRoles = getUserRoles(userProfile);
      const hasAdminRole = hasRole(userProfile, "admin") || hasRole(userProfile, "sub_admin");
      const hasUserRole = hasRole(userProfile, "user");
      const hasAgentRole = hasRole(userProfile, "commission_agent");
      const isOnIntegrations =
        pathname === "/dashboard/integrations" || pathname?.startsWith("/dashboard/integrations/");
      const adminCanUseClientIntegrationsHub =
        isOnIntegrations &&
        hasAdminRole &&
        (hasFeature(userProfile, "manage_shopify_orders") ||
          hasFeature(userProfile, "manage_ebay_orders") ||
          hasFeature(userProfile, "manage_shipstation_orders") ||
          hasFeature(userProfile, "manage_veeqo_orders") ||
          hasFeature(userProfile, "manage_woocommerce_orders") ||
          hasFeature(userProfile, "manage_tiktok_orders") ||
          hasFeature(userProfile, "manage_etsy_orders") ||
          hasFeature(userProfile, "manage_amazon_orders"));

      // Check if user is trying to access agent dashboard
      const isOnAgentDashboard = pathname?.startsWith("/dashboard/agent");

      // Allow access to client dashboard if user has "user" role (even if they also have sub_admin)
      // Allow access to agent dashboard if user has "commission_agent" role (even if they also have sub_admin)
      // Admin/sub_admin without client role may open Integrations (linked from admin sidebar) when they have order features
      if (hasAdminRole && !hasUserRole && !hasAgentRole && !adminCanUseClientIntegrationsHub) {
        navigateWithRouter(router, "/admin/dashboard");
      } else if (isOnAgentDashboard && !hasAgentRole) {
        // User is trying to access agent dashboard but doesn't have agent role
        if (hasAdminRole) {
          navigateWithRouter(router, "/admin/dashboard");
        } else if (hasUserRole) {
          navigateWithRouter(router, "/dashboard");
        } else {
          navigateWithRouter(router, "/login");
        }
      } else if (!isOnAgentDashboard && !hasUserRole && !hasAgentRole && !adminCanUseClientIntegrationsHub) {
        // User is on client dashboard but doesn't have user or agent role
        if (hasAdminRole) {
          navigateWithRouter(router, "/admin/dashboard");
        } else {
          navigateWithRouter(router, "/login");
        }
      } else if (userRoles.length === 0) {
        // Unknown role, redirect to login
        navigateWithRouter(router, "/login");
      } else if (user && !isEmailVerificationSatisfied(userProfile, user)) {
      } else if (
        userRequiresEmailVerification(userProfile) &&
        user &&
        !user.emailVerified
      ) {
        navigateWithRouter(router, "/verify-email");
      } else if (userProfile.status === "pending") {
        // Redirect pending users to a waiting page
        navigateWithRouter(router, "/pending-approval");
      } else if (hasUserRole && !isAccountActivated(userProfile)) {
        // Clients must accept MSA before client dashboard routes (agent routes stay available).
        const isOnActivatePage =
          pathname === CLIENT_ACTIVATE_ACCOUNT_PATH ||
          pathname?.startsWith(`${CLIENT_ACTIVATE_ACCOUNT_PATH}/`);
        if (!isOnActivatePage && !isOnAgentDashboard) {
          // Full load: partner hosts can leave client router.replace stuck on the dashboard.
          window.location.replace(CLIENT_ACTIVATE_ACCOUNT_PATH);
        }
      } else if (userProfile.status === "deleted") {
        // Sign out deleted users
        signOut();
        navigateWithRouter(router, "/login");
      }
      // locked/disabled clients may sign in and see the restricted overlay (Option A)
    } else if (!loading && !user) {
      // Preserve deep link (e.g. invoice order URL) through login.
      const returnTo =
        typeof window !== "undefined"
          ? `${pathname || "/dashboard"}${window.location.search || ""}`
          : pathname || "/dashboard";
      navigateWithRouter(router, loginPathWithNext(returnTo));
    }
  }, [
    user,
    userProfile,
    loading,
    router,
    signOut,
    pathname,
    isViewingAsClient,
    targetLoading,
    isViewAsPending,
    viewAsError,
  ]);

  // Show loading while auth state is being determined
  if (loading || targetLoading || isViewAsPending) {
    return (
      <div className="flex h-screen w-full items-center justify-center">
        <Loader2 className="h-12 w-12 animate-spin text-primary" />
      </div>
    );
  }

  // "View as client" could not open the requested account — say so instead of silently
  // rendering the signed-in admin/partner's own dashboard (and its Unlock overlay).
  if (viewAsError) {
    return (
      <div className="flex h-screen w-full items-center justify-center p-4">
        <Card className="w-full max-w-md border-2 shadow-xl">
          <CardHeader>
            <CardTitle>Could not open client view</CardTitle>
            <CardDescription>{viewAsError}</CardDescription>
          </CardHeader>
          <CardContent className="flex justify-end">
            <Button onClick={() => clearViewAs()}>Back to admin</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // If no user, show loading (redirect will happen in useEffect)
  if (!user) {
    return (
      <div className="flex h-screen w-full items-center justify-center">
        <Loader2 className="h-12 w-12 animate-spin text-primary" />
      </div>
    );
  }

  // If user exists but profile not loaded yet, wait
  if (user && userProfile === null) {
    return (
      <div className="flex h-screen w-full items-center justify-center p-4">
        <Card className="w-full max-w-md border-2 shadow-xl">
          <CardHeader>
            <CardTitle>Could not open this account</CardTitle>
            <CardDescription>
              You are signed in, but this account profile could not be loaded. Sign out and try again.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex justify-end">
            <Button onClick={() => signOut()}>Sign out</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  // If profile loaded but user is not a regular user/agent or has invalid status, show loading (redirect will happen)
  const userRoles = userProfile ? getUserRoles(userProfile) : [];
  const isOnIntegrationsRoute =
    pathname === "/dashboard/integrations" || pathname?.startsWith("/dashboard/integrations/");
  const adminIntegrationsHubOk =
    !!userProfile &&
    isOnIntegrationsRoute &&
    (hasRole(userProfile, "admin") || hasRole(userProfile, "sub_admin")) &&
    (hasFeature(userProfile, "manage_shopify_orders") ||
      hasFeature(userProfile, "manage_ebay_orders") ||
      hasFeature(userProfile, "manage_shipstation_orders") ||
      hasFeature(userProfile, "manage_veeqo_orders") ||
      hasFeature(userProfile, "manage_woocommerce_orders") ||
      hasFeature(userProfile, "manage_tiktok_orders") ||
      hasFeature(userProfile, "manage_etsy_orders") ||
      hasFeature(userProfile, "manage_amazon_orders"));

  if (
    userProfile &&
    ((userRoles.length === 0 ||
      (!hasRole(userProfile, "user") && !hasRole(userProfile, "commission_agent") && !adminIntegrationsHubOk)) ||
      userProfile.status === "pending" ||
      userProfile.status === "deleted")
  ) {
    return (
      <div className="flex h-screen w-full items-center justify-center">
        <Loader2 className="h-12 w-12 animate-spin text-primary" />
      </div>
    );
  }

  const isOnActivatePage =
    pathname === CLIENT_ACTIVATE_ACCOUNT_PATH ||
    pathname?.startsWith(`${CLIENT_ACTIVATE_ACCOUNT_PATH}/`);
  const isOnAgentDashboard = pathname?.startsWith("/dashboard/agent");
  const needsClientActivation =
    !!userProfile && hasRole(userProfile, "user") && !isAccountActivated(userProfile);

  if (needsClientActivation && isOnActivatePage) {
    return (
      <>
        <UserAuditActivityTracker />
        <main className="min-h-screen w-full bg-background">{children}</main>
      </>
    );
  }

  // Do not paint the locked dashboard while the setup wizard redirect is in flight.
  if (needsClientActivation && !isOnAgentDashboard) {
    return (
      <div className="flex h-screen w-full flex-col items-center justify-center gap-4">
        <Loader2 className="h-12 w-12 animate-spin text-primary" />
        <Button
          type="button"
          variant="outline"
          className="gap-2"
          onClick={async () => {
            await signOut();
            navigateWithRouter(router, "/login");
          }}
        >
          <LogOut className="h-4 w-4" />
          Log out
        </Button>
      </div>
    );
  }

  return (
    <SidebarProvider>
      <UserAuditActivityTracker />
      <DashboardNavProvider>
        <div className="flex min-h-screen w-full">
          <DashboardSidebar />
          <SidebarInset className="flex flex-col flex-1 min-w-0 overflow-x-hidden">
            <DashboardHeader onProfileClick={handleProfileClick} />
          <ProfileDialog open={showProfile} onOpenChange={setShowProfile} />
          <main className="flex flex-1 flex-col gap-3 overflow-auto overflow-x-hidden p-3 sm:gap-6 sm:p-6 lg:p-8 w-full min-w-0 max-w-full">
            <div className="w-full min-w-0 max-w-full space-y-3 sm:space-y-4">
              <ClientInvoiceLateFeeNotice />
              {isClientDelegateProfile(userProfile) ? (
                <div className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900">
                  Signed in as {userProfile?.name || userProfile?.email || "team member"} on{" "}
                  {userProfile?.companyName || "this client account"}. You can use only the features granted to you.
                </div>
              ) : null}
              <ClientFeatureGate>{children}</ClientFeatureGate>
            </div>
          </main>
          <ClientAccountRestrictedOverlay />
          <LexiClientChat />
        </SidebarInset>
        </div>
      </DashboardNavProvider>
    </SidebarProvider>
  );
}

