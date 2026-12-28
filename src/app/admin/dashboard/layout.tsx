"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { Loader2 } from "lucide-react";
import { AdminSidebar } from "@/components/admin/admin-sidebar";
import { AdminHeader } from "@/components/admin/admin-header";
import { AdminSidebarBadgesProvider } from "@/components/admin/admin-sidebar-badges-context";
import {
    SidebarProvider,
    SidebarInset,
} from "@/components/ui/sidebar";
import { canAccessAdminArea, hasFeature, isPlatformStaff } from "@/lib/permissions";
import { UserAuditActivityTracker } from "@/components/audit/user-audit-activity-tracker";
import { LexiFloatingChat } from "@/components/admin/lexi/lexi-floating-chat";
import { PartnerSetupGate } from "@/components/admin/partner-setup-gate";
import { AdminFeatureGate } from "@/components/admin/admin-feature-gate";
import { loginPathWithNext } from "@/lib/safe-redirect";
import { navigateWithRouter } from "@/lib/partner-navigation";

export default function AdminDashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { user, userProfile, loading } = useAuth();
  const router = useRouter();
  const [showProfile, setShowProfile] = useState(false);
  const canAccessAdmin = canAccessAdminArea(userProfile);

  const handleProfileClick = () => {
    setShowProfile(!showProfile);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('toggle-profile'));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  useEffect(() => {
    if (!loading) {
      // Allow both admin and sub_admin to access admin dashboard
      if (!user) {
        const returnTo =
          typeof window !== "undefined"
            ? `${window.location.pathname}${window.location.search || ""}`
            : "/admin/dashboard";
        navigateWithRouter(router, loginPathWithNext(returnTo));
        return;
      }
      if (!canAccessAdmin) {
        // Signed-in users without admin access stay in the app instead of looking logged out.
        navigateWithRouter(router, "/dashboard");
      }
    }
  }, [user, canAccessAdmin, loading, router]);

  if (loading || !user || !canAccessAdmin) {
    return (
      <div className="flex h-screen w-full items-center justify-center">
        <Loader2 className="h-12 w-12 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <PartnerSetupGate>
      <SidebarProvider>
        <AdminSidebarBadgesProvider>
          <UserAuditActivityTracker />
          <div className="flex min-h-screen w-full">
            <AdminSidebar />
            <SidebarInset className="flex flex-col flex-1 min-w-0 overflow-x-hidden">
              <AdminHeader onProfileClick={handleProfileClick} />
              <main className="flex flex-1 flex-col gap-4 sm:gap-6 p-4 sm:p-6 lg:p-8 overflow-auto overflow-x-hidden w-full min-w-0 max-w-full">
                <div className="w-full min-w-0 max-w-full">
                  <AdminFeatureGate>{children}</AdminFeatureGate>
                </div>
              </main>
            </SidebarInset>
          </div>
          {isPlatformStaff(userProfile) || hasFeature(userProfile, "lexi_assistant") ? (
            <LexiFloatingChat />
          ) : null}
        </AdminSidebarBadgesProvider>
      </SidebarProvider>
    </PartnerSetupGate>
  );
}
