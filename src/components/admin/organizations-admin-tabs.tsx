"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { OrganizationsManagement } from "@/components/admin/organizations-management";
import { WhiteLabelApplicationsPanel } from "@/components/admin/white-label-applications-panel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export function OrganizationsAdminTabs() {
  const searchParams = useSearchParams();
  const [tab, setTab] = useState(searchParams.get("tab") === "applications" ? "applications" : "organizations");

  useEffect(() => {
    if (searchParams.get("tab") === "applications") setTab("applications");
  }, [searchParams]);

  return (
    <Tabs value={tab} onValueChange={setTab} className="space-y-4">
      <TabsList>
        <TabsTrigger value="organizations">Organizations</TabsTrigger>
        <TabsTrigger value="applications">Partner applications</TabsTrigger>
      </TabsList>
      <TabsContent value="organizations" className="mt-0">
        <OrganizationsManagement />
      </TabsContent>
      <TabsContent value="applications" className="mt-0">
        <WhiteLabelApplicationsPanel
          onSetupCreated={() => {
            setTab("organizations");
          }}
        />
      </TabsContent>
    </Tabs>
  );
}
