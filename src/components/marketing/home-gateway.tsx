"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useOrganization } from "@/hooks/use-organization";
import { getPostLoginPath } from "@/lib/auth-redirect";
import { MarketingLandingPage } from "@/components/marketing/marketing-landing-page";

export function HomeGateway() {
  const { user, loading, userProfile } = useAuth();
  const {
    organization,
    loading: orgLoading,
    appName,
    isMaster,
    unresolved,
    unresolvedReason,
  } = useOrganization();
  const router = useRouter();

  useEffect(() => {
    if (loading || orgLoading || unresolved || !user) return;
    router.replace(userProfile ? getPostLoginPath(userProfile) : "/login");
  }, [loading, orgLoading, unresolved, router, user, userProfile]);

  // Partner domains: no PrepCorex marketing site — login only.
  useEffect(() => {
    if (loading || orgLoading || unresolved || user) return;
    if (organization && !isMaster) {
      window.location.replace("/login");
    }
  }, [loading, orgLoading, unresolved, user, organization, isMaster, router]);

  if (orgLoading) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[#fffaf5]">
        <Loader2 className="h-10 w-10 animate-spin text-primary" />
      </div>
    );
  }

  if (unresolved) {
    const reasonLabel =
      unresolvedReason === "suspended"
        ? "This organization is inactive or suspended."
        : unresolvedReason === "unavailable"
          ? "This domain is not ready yet."
          : "This domain is not linked to an organization.";
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[#fffaf5] p-6">
        <div className="mx-auto max-w-md space-y-3 text-center">
          <h1 className="text-2xl font-semibold text-slate-900">Portal unavailable</h1>
          <p className="text-sm text-slate-600">{reasonLabel}</p>
        </div>
      </div>
    );
  }

  if (user || (!isMaster && !orgLoading)) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[#fffaf5]">
        <div className="text-center">
          <Loader2 className="mx-auto h-10 w-10 animate-spin text-primary" />
          <p className="mt-3 text-sm font-medium text-slate-600">
            {user ? `Opening ${appName}…` : `Opening ${appName} login…`}
          </p>
        </div>
      </div>
    );
  }

  return <MarketingLandingPage />;
}
