"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { OrganizationBranding, UserFeature } from "@/types";
import {
  applyDocumentFavicon,
  applyOrganizationTheme,
  resolveAppDisplayName,
  resolveFaviconUrl,
  normalizeBrandingAssetUrl,
  resolvePartnerLogoUrl,
} from "@/lib/organization-branding";
import { isMasterAppHost } from "@/lib/organization-host";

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
  allowedFeatures: UserFeature[] | null;
  host: string;
};

type OrganizationContextValue = {
  organization: ClientOrganization | null;
  loading: boolean;
  unresolved: boolean;
  unresolvedReason: string | null;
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
  allowedFeatures: null,
  host: typeof window !== "undefined" ? window.location.hostname : "prepcorex.com",
};

export function OrganizationProvider({ children }: { children: ReactNode }) {
  const [organization, setOrganization] = useState<ClientOrganization | null>(null);
  const [loading, setLoading] = useState(true);
  const [unresolved, setUnresolved] = useState(false);
  const [unresolvedReason, setUnresolvedReason] = useState<string | null>(null);
  const hasResolvedOnce = useRef(false);

  const refresh = useCallback(async () => {
    // Keep the current portal mounted on later refreshes (branding save, etc.).
    // Flipping loading back to true remounts partner pages and resets wizards.
    if (!hasResolvedOnce.current) setLoading(true);
    try {
      const res = await fetch("/api/organization/current", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.organization) {
        setOrganization(data.organization as ClientOrganization);
        setUnresolved(false);
        setUnresolvedReason(null);
      } else if (res.status === 404) {
        // Fail-closed: do not fall back to PrepCorex on unknown partner hosts.
        setOrganization(null);
        setUnresolved(true);
        setUnresolvedReason(String(data.reason || "unknown_host"));
      } else if (typeof window !== "undefined" && !isMasterAppHost(window.location.hostname)) {
        setOrganization(null);
        setUnresolved(true);
        setUnresolvedReason("unavailable");
      } else {
        setOrganization(MASTER_FALLBACK);
        setUnresolved(false);
        setUnresolvedReason(null);
      }
    } catch {
      if (typeof window !== "undefined" && !isMasterAppHost(window.location.hostname)) {
        setOrganization(null);
        setUnresolved(true);
        setUnresolvedReason("unavailable");
      } else {
        setOrganization(MASTER_FALLBACK);
        setUnresolved(false);
        setUnresolvedReason(null);
      }
    } finally {
      hasResolvedOnce.current = true;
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
      document.title = title;
    }
    applyOrganizationTheme(
      organization.isMaster ? null : organization.branding
    );
    if (!organization.isMaster) {
      applyDocumentFavicon(resolveFaviconUrl(organization.branding));
    }
  }, [organization]);

  useEffect(() => {
    if (organization || loading) return;
    if (typeof window === "undefined" || isMasterAppHost(window.location.hostname)) return;
    applyDocumentFavicon(null);
  }, [organization, loading]);

  const value = useMemo<OrganizationContextValue>(() => {
    const org = organization;
    return {
      organization: org,
      loading,
      unresolved,
      unresolvedReason,
      appName: org
        ? resolveAppDisplayName(
            org.branding,
            org.isMaster ? org.name : org.branding?.appName || org.name
          )
        : "",
      logoUrl: org?.isMaster
        ? normalizeBrandingAssetUrl(org.branding?.logoUrl)
        : resolvePartnerLogoUrl(org?.branding),
      loginTagline: org?.branding?.loginTagline || null,
      supportEmail: org?.branding?.supportEmail || null,
      // Partner hosts never count as PrepCorex. Master hosts keep PrepCorex while branding loads.
      isMaster: org
        ? Boolean(org.isMaster) && !unresolved
        : loading &&
          typeof window !== "undefined" &&
          isMasterAppHost(window.location.hostname),
      refresh,
    };
  }, [organization, loading, unresolved, unresolvedReason, refresh]);

  return (
    <OrganizationContext.Provider value={value}>{children}</OrganizationContext.Provider>
  );
}

export function useOrganization(): OrganizationContextValue {
  const ctx = useContext(OrganizationContext);
  if (!ctx) {
    const masterHost =
      typeof window === "undefined" || isMasterAppHost(window.location.hostname);
    return {
      organization: masterHost ? MASTER_FALLBACK : null,
      loading: false,
      unresolved: !masterHost,
      unresolvedReason: masterHost ? null : "unavailable",
      appName: masterHost ? "PrepCorex" : "",
      logoUrl: null,
      loginTagline: null,
      supportEmail: null,
      isMaster: masterHost,
      refresh: async () => undefined,
    };
  }
  return ctx;
}
