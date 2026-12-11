import { Suspense } from "react";
import { Loader2 } from "lucide-react";
import { PartnerOrganizationSettings } from "@/components/admin/partner-organization-settings";

export default function OrganizationSettingsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-[40vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      }
    >
      <PartnerOrganizationSettings />
    </Suspense>
  );
}
