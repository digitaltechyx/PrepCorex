"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { PartnerSetupWizard } from "@/components/admin/partner-setup-wizard";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { isPlatformStaff } from "@/lib/permissions";
import type { PartnerSetupStatus } from "@/lib/partner-setup-server";

const storageKey = (orgId: string) => `partnerSetupDone:${orgId}`;

/**
 * Blocks the admin shell for partner org_owner / org_admin until first-login setup is finished.
 * One status request per admin page load (no polling); completion is cached in localStorage.
 * Fails open if the status call errors so a network blip never locks partners out.
 */
export function PartnerSetupGate({ children }: { children: ReactNode }) {
  const { user, userProfile } = useAuth();
  const organizationId = String(userProfile?.organizationId || "").trim();
  const role = userProfile?.organizationRole;
  const applies =
    Boolean(user) &&
    Boolean(organizationId) &&
    organizationId !== MASTER_ORGANIZATION_ID &&
    (role === "org_owner" || role === "org_admin") &&
    !isPlatformStaff(userProfile);

  const [state, setState] = useState<"checking" | "required" | "done">(applies ? "checking" : "done");
  const [status, setStatus] = useState<PartnerSetupStatus | null>(null);

  useEffect(() => {
    if (!applies || !user) {
      setState("done");
      return;
    }
    try {
      if (window.localStorage.getItem(storageKey(organizationId)) === "1") {
        setState("done");
        return;
      }
    } catch {
      // ignore storage errors
    }

    let cancelled = false;
    (async () => {
      try {
        const token = await user.getIdToken();
        const res = await fetch(`/api/organizations/${organizationId}/partner-setup`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok || !data.status) {
          setState("done");
          return;
        }
        const next = data.status as PartnerSetupStatus;
        setStatus(next);
        if (next.completed) {
          try {
            window.localStorage.setItem(storageKey(organizationId), "1");
          } catch {
            // ignore
          }
          setState("done");
        } else {
          setState("required");
        }
      } catch {
        if (!cancelled) setState("done");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applies, organizationId, user]);

  if (state === "checking") {
    return (
      <div className="flex h-screen w-full items-center justify-center">
        <Loader2 className="h-12 w-12 animate-spin text-primary" />
      </div>
    );
  }

  if (state === "required") {
    return (
      <PartnerSetupWizard
        organizationId={organizationId}
        initialStatus={status}
        onCompleted={() => {
          try {
            window.localStorage.setItem(storageKey(organizationId), "1");
          } catch {
            // ignore
          }
          setState("done");
        }}
      />
    );
  }

  return <>{children}</>;
}
