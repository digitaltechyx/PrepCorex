"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useOrganization } from "@/hooks/use-organization";
import { isMasterAppHost } from "@/lib/organization-host";

/**
 * When a partner domain is inactive/suspended, stop existing sessions.
 * Transient host-resolve failures do not sign the user out.
 * Uses the existing host resolve fetch; no extra polling.
 */
export function OrganizationUnavailableGate({ children }: { children: ReactNode }) {
  const { user, loading: authLoading, signOut } = useAuth();
  const { organization, loading: orgLoading, unresolved, unresolvedReason } = useOrganization();
  const [partnerHost, setPartnerHost] = useState(false);

  useEffect(() => {
    setPartnerHost(!isMasterAppHost(window.location.hostname));
  }, []);

  useEffect(() => {
    if (!partnerHost || orgLoading || authLoading || !user) return;
    if (!unresolved || unresolvedReason !== "suspended") return;
    void signOut();
  }, [partnerHost, orgLoading, authLoading, unresolved, unresolvedReason, user, signOut]);

  if (partnerHost && orgLoading && !organization) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader2 className="h-10 w-10 animate-spin text-primary" />
      </div>
    );
  }

  if (partnerHost && unresolved && !authLoading && !orgLoading) {
    const reasonLabel =
      unresolvedReason === "suspended"
        ? "This organization is inactive or suspended."
        : unresolvedReason === "unavailable"
          ? "This domain is not ready yet."
          : "This domain is not linked to an organization.";
    return (
      <div className="flex min-h-screen items-center justify-center p-6">
        <div className="mx-auto max-w-md space-y-3 text-center">
          <h1 className="text-2xl font-bold">Portal unavailable</h1>
          <p className="text-sm text-muted-foreground">{reasonLabel}</p>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
