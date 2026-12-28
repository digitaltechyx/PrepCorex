"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { OrganizationsManagement } from "@/components/admin/organizations-management";
import { WhiteLabelApplicationsPanel } from "@/components/admin/white-label-applications-panel";
import type { OrganizationSetupPrefill } from "@/components/admin/organization-setup-wizard";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { listOrganizations } from "@/lib/organizations";

export function OrganizationsAdminTabs() {
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const [tab, setTab] = useState(searchParams.get("tab") === "applications" ? "applications" : "organizations");
  const [applicationPrefill, setApplicationPrefill] = useState<OrganizationSetupPrefill | null>(null);
  const [organizationCount, setOrganizationCount] = useState(0);
  const [applicationCount, setApplicationCount] = useState(0);

  useEffect(() => {
    if (searchParams.get("tab") === "applications") setTab("applications");
  }, [searchParams]);

  useEffect(() => {
    let cancelled = false;
    void listOrganizations()
      .then((rows) => {
        if (!cancelled) setOrganizationCount(rows.filter((org) => !org.isMaster).length);
      })
      .catch(() => {
        if (!cancelled) setOrganizationCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void user
      .getIdToken()
      .then((token) =>
        fetch("/api/admin/white-label-applications", {
          headers: { Authorization: `Bearer ${token}` },
        })
      )
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!cancelled && res.ok) {
          const rows = Array.isArray(data.applications) ? data.applications : [];
          setApplicationCount(rows.length);
        }
      })
      .catch(() => {
        if (!cancelled) setApplicationCount(0);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  return (
    <Tabs value={tab} onValueChange={setTab} className="space-y-4">
      <TabsList className="h-auto gap-2 bg-transparent p-0">
        <TabsTrigger
          value="organizations"
          className="gap-2 border border-sky-200 bg-sky-50 text-sky-900 data-[state=active]:bg-sky-600 data-[state=active]:text-white"
        >
          Organizations
          <span className="rounded-full bg-white/80 px-1.5 py-0.5 text-[11px] font-semibold text-sky-800 data-[state=active]:text-sky-900">
            {organizationCount}
          </span>
        </TabsTrigger>
        <TabsTrigger
          value="applications"
          className="gap-2 border border-amber-200 bg-amber-50 text-amber-900 data-[state=active]:bg-amber-600 data-[state=active]:text-white"
        >
          Partner applications
          <span className="rounded-full bg-white/80 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
            {applicationCount}
          </span>
        </TabsTrigger>
      </TabsList>
      <TabsContent value="organizations" className="mt-0">
        <OrganizationsManagement
          applicationPrefill={applicationPrefill}
          onApplicationPrefillConsumed={() => setApplicationPrefill(null)}
        />
      </TabsContent>
      <TabsContent value="applications" className="mt-0">
        <WhiteLabelApplicationsPanel
          onCreateOrganization={(prefill) => {
            setApplicationPrefill(prefill);
            setTab("organizations");
          }}
        />
      </TabsContent>
    </Tabs>
  );
}
