import { Suspense } from "react";
import { OrganizationsAdminTabs } from "@/components/admin/organizations-admin-tabs";

export default function AdminOrganizationsPage() {
  return (
    <div className="container max-w-6xl py-6">
      <Suspense fallback={<div className="text-sm text-muted-foreground">Loading organizations…</div>}>
        <OrganizationsAdminTabs />
      </Suspense>
    </div>
  );
}
