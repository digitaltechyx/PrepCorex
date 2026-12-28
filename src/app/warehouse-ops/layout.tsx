"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { hasWarehouseOpsAccess } from "@/lib/warehouse-ops-permissions";
import { canAccessAdminArea, isPartnerOrganizationOperator } from "@/lib/permissions";
import { WarehouseOpsSidebar } from "@/components/warehouse-ops/warehouse-ops-sidebar";
import { WarehouseOpsProvider } from "@/components/warehouse-ops/warehouse-ops-provider";
import { WarehouseOpsLiveProvider } from "@/components/warehouse-ops/warehouse-ops-live-provider";
import { WarehouseOpsTopbar } from "@/components/warehouse-ops/warehouse-ops-topbar";
import { WarehouseOpsMobileBottomNav } from "@/components/warehouse-ops/warehouse-ops-mobile-bottom-nav";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { navigateWithRouter } from "@/lib/partner-navigation";

export default function WarehouseOpsLayout({ children }: { children: React.ReactNode }) {
  const { user, userProfile, loading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!loading) {
      if (!user) {
        navigateWithRouter(router, "/login");
        return;
      }
      if (!hasWarehouseOpsAccess(userProfile)) {
        // Signed-in users without Warehouse Ops stay in the app. Sending them to
        // /login looked like a logout when Operations opened this route.
        // Partners without the Warehouse Ops pack see restricted Operations.
        navigateWithRouter(
          router,
          isPartnerOrganizationOperator(userProfile)
            ? "/admin/dashboard/warehouses"
            : canAccessAdminArea(userProfile)
              ? "/admin/dashboard"
              : "/dashboard"
        );
      }
    }
  }, [user, userProfile, loading, router]);

  if (loading || !user || !hasWarehouseOpsAccess(userProfile)) {
    return (
      <div className="flex h-screen w-full items-center justify-center bg-background">
        <Loader2 className="h-12 w-12 animate-spin text-orange-600" />
      </div>
    );
  }

  return (
    <WarehouseOpsProvider>
      <WarehouseOpsLiveProvider>
        <SidebarProvider defaultOpen>
        <div className="flex min-h-screen w-full">
          <WarehouseOpsSidebar />
          <SidebarInset className="flex min-w-0 flex-1 flex-col">
            <WarehouseOpsTopbar />
            <main className="flex-1 overflow-auto p-3 pb-24 sm:p-6 sm:pb-24 md:pb-6 lg:p-8">
              {children}
            </main>
            <WarehouseOpsMobileBottomNav />
          </SidebarInset>
        </div>
        </SidebarProvider>
      </WarehouseOpsLiveProvider>
    </WarehouseOpsProvider>
  );
}
