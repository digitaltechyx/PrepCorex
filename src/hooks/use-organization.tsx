"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { OrganizationBranding } from "@/types";
import { applyOrganizationTheme, resolveAppDisplayName } from "@/lib/organization-branding";

export type ClientOrganization = {
  id: string;
  name: string;
  model: "subscription" | "agency";
  status: "draft" | "active" | "suspended";
  primaryDomain: string | null;
  domainVerified: boolean;
  isMaster: boolean;
  branding: OrganizationBranding | null;
  warehouseOpsEnabled: boolean;
  host: string;
};

type OrganizationContextValue = {
  organization: ClientOrganization | null;
  loading: boolean;
  appName: string;
  logoUrl: string | null;
  loginTagline: string | null;
  supportEmail: string | null;
  isMaster: boolean;
  refresh: () => Promise<void>;
};

const OrganizationContext = createContext<OrganizationContextValue | null>(null);

const MASTER_FALLBACK: ClientOrganization = {
  id: "prepcorex",
  name: "PrepCorex",
  model: "subscription",
  status: "active",
  primaryDomain: "prepcorex.com",
  domainVerified: true,
  isMaster: true,
  branding: {
    appName: "PrepCorex",
    emailFromName: "PrepCorex",
    primaryColor: "#0f2744",
    logoUrl: null,
    faviconUrl: null,
    loginTagline: null,
    supportEmail: null,
  },
  warehouseOpsEnabled: true,
  host: typeof window !== "undefined" ? window.location.hostname : "prepcorex.com",
};

export function OrganizationProvider({ children }: { children: ReactNode }) {
  const [organization, setOrganization] = useState<ClientOrganization | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/organization/current", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.organization) {
        setOrganization(data.organization as ClientOrganization);
      } else {
        setOrganization(MASTER_FALLBACK);
      }
    } catch {
      setOrganization(MASTER_FALLBACK);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!organization) return;
    const title = resolveAppDisplayName(organization.branding, organization.name);
    if (typeof document !== "undefined") {
      document.title = organization.isMaster ? document.title || title : title;
      if (!organization.isMaster) {
        document.title = title;
      }
    }
    applyOrganizationTheme(
      organization.isMaster ? null : organization.branding
    );
    const favicon = organization.branding?.faviconUrl;
    if (favicon && typeof document !== "undefined") {
      let link = document.querySelector("link[rel='icon']") as HTMLLinkElement | null;
      if (!link) {
        link = document.createElement("link");
        link.rel = "icon";
        document.head.appendChild(link);
      }
      link.href = favicon;
    }
  }, [organization]);

  const value = useMemo<OrganizationContextValue>(() => {
    const org = organization;
    return {
      organization: org,
      loading,
      appName: resolveAppDisplayName(org?.branding, org?.name),
      logoUrl: org?.branding?.logoUrl || null,
      loginTagline: org?.branding?.loginTagline || null,
      supportEmail: org?.branding?.supportEmail || null,
      isMaster: org?.isMaster !== false,
      refresh,
    };
  }, [organization, loading, refresh]);

  return (
    <OrganizationContext.Provider value={value}>{children}</OrganizationContext.Provider>
  );
}

export function useOrganization(): OrganizationContextValue {
  const ctx = useContext(OrganizationContext);
  if (!ctx) {
    return {
      organization: MASTER_FALLBACK,
      loading: false,
      appName: "PrepCorex",
      logoUrl: null,
      loginTagline: null,
      supportEmail: null,
      isMaster: true,
      refresh: async () => undefined,
    };
  }
  return ctx;
}
