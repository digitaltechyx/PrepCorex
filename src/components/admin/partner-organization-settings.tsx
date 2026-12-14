"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import {
  BadgeCheck,
  CreditCard,
  FileSignature,
  Info,
  Loader2,
  Mail,
  Palette,
  Save,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useOrganization } from "@/hooks/use-organization";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  type BrandingDraft,
  PartnerBrandingForm,
  brandingDraftFrom,
  saveBrandingDraft,
} from "@/components/admin/partner-branding-form";
import { PartnerLegalDocumentsPanel } from "@/components/admin/partner-legal-documents-panel";
import { PartnerSmtpForm, type SmtpInitial } from "@/components/admin/partner-smtp-form";
import {
  isPartnerOrganizationOperator,
  isPlatformStaff,
} from "@/lib/permissions";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

type OrgSettings = {
  id: string;
  name: string;
  branding: {
    appName?: string | null;
    logoUrl?: string | null;
    faviconUrl?: string | null;
    primaryColor?: string | null;
    emailFromName?: string | null;
    loginTagline?: string | null;
    supportEmail?: string | null;
  } | null;
  partnerSetupCompletedAt?: string | null;
  stripeConnect?: { status?: string; chargesEnabled?: boolean } | null;
  connectors?: {
    smtp?: SmtpInitial;
  };
};

function SettingsSection({
  icon,
  title,
  description,
  badge,
  children,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card className="overflow-hidden border shadow-sm">
      <CardHeader className="border-b bg-gradient-to-r from-primary/5 via-transparent to-transparent p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              {icon}
            </div>
            <div>
              <CardTitle className="text-lg">{title}</CardTitle>
              <CardDescription className="mt-0.5">{description}</CardDescription>
            </div>
          </div>
          {badge}
        </div>
      </CardHeader>
      <CardContent className="p-4 sm:p-6">{children}</CardContent>
    </Card>
  );
}

export function PartnerOrganizationSettings() {
  const { user, userProfile } = useAuth();
  const { refresh: refreshHostOrg } = useOrganization();
  const { toast } = useToast();
  const searchParams = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [org, setOrg] = useState<OrgSettings | null>(null);
  const [branding, setBranding] = useState<BrandingDraft>(() => brandingDraftFrom(null, ""));
  const [stripeBusy, setStripeBusy] = useState(false);

  const organizationId = String(userProfile?.organizationId || "").trim();
  const canUse =
    Boolean(organizationId) &&
    organizationId !== MASTER_ORGANIZATION_ID &&
    (isPartnerOrganizationOperator(userProfile) || isPlatformStaff(userProfile));

  const getToken = useCallback(async () => {
    const token = await user?.getIdToken();
    if (!token) throw new Error("You are signed out. Please sign in again.");
    return token;
  }, [user]);

  const authHeaders = useCallback(async () => {
    return { Authorization: `Bearer ${await getToken()}`, "Content-Type": "application/json" };
  }, [getToken]);

  /** `syncBranding: false` keeps unsaved branding edits when refreshing after SMTP / documents. */
  const load = useCallback(async (opts?: { syncBranding?: boolean }) => {
    if (!canUse || !organizationId) {
      setLoading(false);
      return;
    }
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/organizations/${organizationId}/settings`, { headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to load settings");
      const next = data.organization as OrgSettings;
      setOrg(next);
      if (opts?.syncBranding !== false) {
        setBranding(brandingDraftFrom(next.branding, next.name));
      }
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Could not load settings",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setLoading(false);
    }
  }, [authHeaders, canUse, organizationId, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const flag = searchParams.get("stripeConnect");
    if (!flag || !organizationId || !canUse) return;
    (async () => {
      try {
        const headers = await authHeaders();
        await fetch(`/api/organizations/${organizationId}/stripe-connect/status`, { headers });
        toast({ title: "Stripe Connect updated" });
        await load();
      } catch {
        toast({ variant: "destructive", title: "Stripe Connect sync failed" });
      }
    })();
  }, [authHeaders, canUse, load, organizationId, searchParams, toast]);

  async function saveBranding() {
    if (!organizationId) return;
    if (!branding.appName.trim()) {
      toast({ variant: "destructive", title: "App name is required" });
      return;
    }
    setSaving(true);
    try {
      await saveBrandingDraft(organizationId, branding, await getToken());
      toast({ title: "Branding saved", description: "Your login page and emails now use these settings." });
      await refreshHostOrg();
      await load();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Save failed",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setSaving(false);
    }
  }

  async function startStripe() {
    if (!organizationId) return;
    setStripeBusy(true);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/organizations/${organizationId}/stripe-connect/start`, {
        method: "POST",
        headers,
        body: "{}",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not start Stripe Connect");
      if (data.url) {
        window.location.href = data.url;
        return;
      }
      toast({ title: "Stripe Connect ready" });
      await load();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Stripe Connect failed",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setStripeBusy(false);
    }
  }

  const smtpInitial = useMemo<SmtpInitial>(() => org?.connectors?.smtp ?? null, [org]);

  if (!canUse) {
    return (
      <div className="rounded-lg border p-6 text-sm text-muted-foreground">
        Organization settings are available for white-label partner operators on their own domain.
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  const smtpConfigured = Boolean(smtpInitial?.enabled && smtpInitial?.host && smtpInitial?.hasPassword);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      {/* Page header */}
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border bg-gradient-to-br from-primary/10 via-background to-background p-5 sm:p-6">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-primary">Partner workspace</p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight sm:text-3xl">Organization settings</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Branding, email, legal documents, and payments for{" "}
            <span className="font-medium text-foreground">{org?.name || "your organization"}</span>.
          </p>
        </div>
        {org?.partnerSetupCompletedAt ? (
          <Badge variant="outline" className="gap-1 border-emerald-300 bg-emerald-50 text-emerald-800">
            <BadgeCheck className="h-3.5 w-3.5" />
            Setup completed
          </Badge>
        ) : (
          <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">
            Setup in progress
          </Badge>
        )}
      </div>

      {/* Branding */}
      <SettingsSection
        icon={<Palette className="h-5 w-5" />}
        title="Branding"
        description="Name, logo, favicon, colors, and the text clients see on your login page."
      >
        <div className="space-y-6">
          <PartnerBrandingForm
            organizationId={organizationId}
            value={branding}
            onChange={setBranding}
            getToken={getToken}
          />
          <div className="flex items-center justify-end border-t pt-4">
            <Button onClick={() => void saveBranding()} disabled={saving}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              Save branding
            </Button>
          </div>
        </div>
      </SettingsSection>

      {/* Email */}
      <SettingsSection
        icon={<Mail className="h-5 w-5" />}
        title="Email (SMTP)"
        description="Send verification, password reset, and notification emails from your own domain."
        badge={
          smtpConfigured ? (
            <Badge variant="outline" className="border-emerald-300 bg-emerald-50 text-emerald-800">
              Connected
            </Badge>
          ) : (
            <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-800">
              Not connected
            </Badge>
          )
        }
      >
        <PartnerSmtpForm
          organizationId={organizationId}
          initial={smtpInitial}
          defaultFromName={branding.emailFromName || branding.appName}
          testRecipient={user?.email || undefined}
          getToken={getToken}
          onSaved={() => load({ syncBranding: false })}
        />
      </SettingsSection>

      {/* Legal documents */}
      <SettingsSection
        icon={<FileSignature className="h-5 w-5" />}
        title="Legal documents"
        description="Terms of Service, Privacy Policy, and Master Service Agreement shown to your clients."
      >
        <PartnerLegalDocumentsPanel
          organizationId={organizationId}
          getToken={getToken}
          onChanged={() => void load({ syncBranding: false })}
        />
      </SettingsSection>

      {/* Payments */}
      <SettingsSection
        icon={<CreditCard className="h-5 w-5" />}
        title="Payments (Stripe Connect)"
        description="Optional — for future partner payouts and other Stripe features."
        badge={
          <Badge variant="outline" className="capitalize">
            {org?.stripeConnect?.status?.replace(/_/g, " ") || "not started"}
            {org?.stripeConnect?.chargesEnabled ? " · charges enabled" : ""}
          </Badge>
        }
      >
        <div className="space-y-4">
          <div className="flex gap-3 rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm text-sky-900">
            <Info className="mt-0.5 h-4 w-4 shrink-0" />
            <p>
              <strong>Buy Labels payments are collected by PrepCorex.</strong> Your clients pay PrepCorex
              for label purchases, so you do not need Stripe Connect for Buy Labels. You can still connect
              Stripe now for other payment features we add later.
            </p>
          </div>
          <Button variant="outline" onClick={() => void startStripe()} disabled={stripeBusy}>
            {stripeBusy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {org?.stripeConnect?.status ? "Continue Stripe onboarding" : "Connect Stripe (optional)"}
          </Button>
        </div>
      </SettingsSection>
    </div>
  );
}
