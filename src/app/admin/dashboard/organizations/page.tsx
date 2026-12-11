import { Suspense } from "react";
import { OrganizationsManagement } from "@/components/admin/organizations-management";

export default function AdminOrganizationsPage() {
  return (
    <div className="container max-w-6xl py-6">
      <Suspense fallback={<div className="text-sm text-muted-foreground">Loading organizations…</div>}>
        <OrganizationsManagement />
      </Suspense>
    </div>
  );
}
