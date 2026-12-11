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
  const { organization, loading: orgLoading, appName, isMaster } = useOrganization();
  const router = useRouter();

  useEffect(() => {
    if (loading || !user) return;
    router.replace(userProfile ? getPostLoginPath(userProfile) : "/login");
  }, [loading, router, user, userProfile]);

  // Partner domains: no PrepCorex marketing site — login only.
  useEffect(() => {
    if (loading || orgLoading || user) return;
    if (organization && !isMaster) {
      router.replace("/login");
    }
  }, [loading, orgLoading, user, organization, isMaster, router]);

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

  if (orgLoading) {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-[#fffaf5]">
        <Loader2 className="h-10 w-10 animate-spin text-primary" />
      </div>
    );
  }

  return <MarketingLandingPage />;
}
