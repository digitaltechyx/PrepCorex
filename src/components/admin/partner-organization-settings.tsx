"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useOrganization } from "@/hooks/use-organization";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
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
  stripeConnect?: { status?: string; chargesEnabled?: boolean } | null;
  connectors?: {
    smtp?: {
      enabled?: boolean;
      host?: string;
      port?: number;
      secure?: boolean;
      user?: string;
      fromEmail?: string;
      fromName?: string;
      hasPassword?: boolean;
    } | null;
    googleDrive?: { connected?: boolean; email?: string | null } | null;
  };
};

export function PartnerOrganizationSettings() {
  const { user, userProfile } = useAuth();
  const { refresh: refreshHostOrg } = useOrganization();
  const { toast } = useToast();
  const searchParams = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [org, setOrg] = useState<OrgSettings | null>(null);
  const [appName, setAppName] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [faviconUrl, setFaviconUrl] = useState("");
  const [primaryColor, setPrimaryColor] = useState("#0f2744");
  const [emailFromName, setEmailFromName] = useState("");
  const [loginTagline, setLoginTagline] = useState("");
  const [supportEmail, setSupportEmail] = useState("");
  const [smtpEnabled, setSmtpEnabled] = useState(false);
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpFromEmail, setSmtpFromEmail] = useState("");
  const [smtpFromName, setSmtpFromName] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [smtpHasPassword, setSmtpHasPassword] = useState(false);
  const [testingSmtp, setTestingSmtp] = useState(false);

  const organizationId = String(userProfile?.organizationId || "").trim();
  const canUse =
    Boolean(organizationId) &&
    organizationId !== MASTER_ORGANIZATION_ID &&
    (isPartnerOrganizationOperator(userProfile) || isPlatformStaff(userProfile));

  const authHeaders = useCallback(async () => {
    const token = await user?.getIdToken();
    return {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };
  }, [user]);

  const load = useCallback(async () => {
    if (!canUse || !organizationId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/organizations/${organizationId}/settings`, { headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to load settings");
      const next = data.organization as OrgSettings;
      setOrg(next);
      setAppName(next.branding?.appName || next.name || "");
      setLogoUrl(next.branding?.logoUrl || "");
      setFaviconUrl(next.branding?.faviconUrl || "");
      setPrimaryColor(next.branding?.primaryColor || "#0f2744");
      setEmailFromName(next.branding?.emailFromName || "");
      setLoginTagline(next.branding?.loginTagline || "");
      setSupportEmail(next.branding?.supportEmail || "");
      const smtp = next.connectors?.smtp;
      setSmtpEnabled(Boolean(smtp?.enabled));
      setSmtpHost(smtp?.host || "");
      setSmtpPort(String(smtp?.port || 587));
      setSmtpUser(smtp?.user || "");
      setSmtpFromEmail(smtp?.fromEmail || "");
      setSmtpFromName(smtp?.fromName || "");
      setSmtpHasPassword(Boolean(smtp?.hasPassword));
      setSmtpPassword("");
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
    setSaving(true);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/organizations/${organizationId}/settings`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          branding: {
            appName,
            logoUrl,
            faviconUrl,
            primaryColor,
            emailFromName,
            loginTagline,
            supportEmail,
          },
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Save failed");
      toast({ title: "Branding saved" });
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

  async function saveSmtp() {
    if (!organizationId) return;
    setSaving(true);
    try {
      const headers = await authHeaders();
      const res = await fetch(`/api/organizations/${organizationId}/connectors`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          action: "save_smtp",
          enabled: smtpEnabled,
          host: smtpHost,
          port: Number(smtpPort) || 587,
          secure: Number(smtpPort) === 465,
          user: smtpUser,
          fromEmail: smtpFromEmail,
          fromName: smtpFromName,
          password: smtpPassword || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "SMTP save failed");
      const hadTypedPassword = Boolean(smtpPassword.trim());
      setSmtpPassword("");
      setSmtpHasPassword(
        Boolean(data.smtp?.hasPassword) || smtpHasPassword || hadTypedPassword
      );
      toast({
        title: "Email connector saved",
        description: data.smtp?.hasPassword || hadTypedPassword
          ? "Password stored securely. The box clears on purpose — Send test can use the saved password."
          : "Saved. If Enabled is on, enter a password and save again.",
      });
      await load();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "SMTP save failed",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setSaving(false);
    }
  }

  async function testSmtp() {
    if (!organizationId) return;
    const typedPassword = smtpPassword.trim();
    if (!typedPassword && !smtpHasPassword) {
      toast({
        variant: "destructive",
        title: "SMTP password required",
        description:
          "No password is saved yet. Type the mailbox password, click Save, then Send test.",
      });
      return;
    }
    setTestingSmtp(true);
    try {
      const headers = await authHeaders();
      const to =
        String(user?.email || smtpFromEmail || smtpUser || "").trim() || "";
      const res = await fetch(`/api/organizations/${organizationId}/connectors`, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          action: "test_smtp",
          to,
          ...(typedPassword ? { password: typedPassword } : {}),
          enabled: smtpEnabled,
          host: smtpHost,
          port: Number(smtpPort) || 587,
          secure: Number(smtpPort) === 465,
          user: smtpUser,
          fromEmail: smtpFromEmail,
          fromName: smtpFromName,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "SMTP test failed");
      if (smtpPassword) {
        setSmtpPassword("");
        setSmtpHasPassword(true);
      }
      toast({
        title: "Test email sent",
        description: `Check inbox for ${to}. From address should be your SMTP From email, not info@prepservicesfba.com.`,
      });
    } catch (e) {
      toast({
        variant: "destructive",
        title: "SMTP test failed",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setTestingSmtp(false);
    }
  }

  async function startStripe() {
    if (!organizationId) return;
    setSaving(true);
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
      setSaving(false);
    }
  }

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

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Organization settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Branding, email, Drive, and Stripe for {org?.name || "your organization"}.
        </p>
      </div>

      <section className="space-y-4 rounded-lg border p-5">
        <h2 className="text-lg font-medium">Branding</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>App name</Label>
            <Input value={appName} onChange={(e) => setAppName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Support email</Label>
            <Input value={supportEmail} onChange={(e) => setSupportEmail(e.target.value)} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label>Logo URL</Label>
            <Input value={logoUrl} onChange={(e) => setLogoUrl(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Favicon URL</Label>
            <Input
              value={faviconUrl}
              onChange={(e) => setFaviconUrl(e.target.value)}
              placeholder="Optional — uses logo if empty"
            />
            <p className="text-xs text-muted-foreground">
              Browser tab icon. Leave blank to use the logo URL.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label>Primary color</Label>
            <Input value={primaryColor} onChange={(e) => setPrimaryColor(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Email from name</Label>
            <Input value={emailFromName} onChange={(e) => setEmailFromName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Login tagline</Label>
            <Input value={loginTagline} onChange={(e) => setLoginTagline(e.target.value)} />
          </div>
        </div>
        <Button onClick={() => void saveBranding()} disabled={saving}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          Save branding
        </Button>
      </section>

      <section className="space-y-4 rounded-lg border p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-medium">Email (SMTP)</h2>
          <div className="flex items-center gap-2">
            <Label htmlFor="smtp-enabled">Enabled</Label>
            <Switch id="smtp-enabled" checked={smtpEnabled} onCheckedChange={setSmtpEnabled} />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Host</Label>
            <Input value={smtpHost} onChange={(e) => setSmtpHost(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Port</Label>
            <Input value={smtpPort} onChange={(e) => setSmtpPort(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>Username</Label>
            <Input value={smtpUser} onChange={(e) => setSmtpUser(e.target.value)} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label>
              Password{" "}
              {smtpHasPassword ? (
                <span className="font-normal text-emerald-700">(saved — leave blank to keep)</span>
              ) : (
                <span className="font-normal text-amber-700">(required when Enabled)</span>
              )}
            </Label>
            <Input
              type="password"
              autoComplete="new-password"
              placeholder={
                smtpHasPassword
                  ? "Saved — type only to replace"
                  : "Enter mailbox password"
              }
              value={smtpPassword}
              onChange={(e) => setSmtpPassword(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              After Save, this box clears on purpose (password is stored encrypted). Send test uses
              the saved password; type again only to replace it.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label>From email</Label>
            <Input value={smtpFromEmail} onChange={(e) => setSmtpFromEmail(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label>From name</Label>
            <Input value={smtpFromName} onChange={(e) => setSmtpFromName(e.target.value)} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => void saveSmtp()} disabled={saving} variant="secondary">
            Save email connector
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={saving || testingSmtp || !smtpEnabled}
            onClick={() => void testSmtp()}
          >
            {testingSmtp ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Send test email
          </Button>
        </div>
      </section>

      <section className="space-y-3 rounded-lg border p-5">
        <h2 className="text-lg font-medium">Google Drive</h2>
        <p className="text-sm text-muted-foreground">
          {org?.connectors?.googleDrive?.connected
            ? `Connected${org.connectors.googleDrive.email ? ` as ${org.connectors.googleDrive.email}` : ""}.`
            : "Connect a Google Drive account for warehouse camera clip uploads."}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={saving || !organizationId}
            onClick={() => {
              void (async () => {
                if (!organizationId) return;
                setSaving(true);
                try {
                  const headers = await authHeaders();
                  const res = await fetch(
                    `/api/drive/auth?organizationId=${encodeURIComponent(organizationId)}`,
                    { headers }
                  );
                  const data = await res.json().catch(() => ({}));
                  if (!res.ok) throw new Error(data.error || "Could not start Drive connect");
                  if (!data.authUrl) throw new Error("Missing auth URL");
                  const popup = window.open(
                    data.authUrl,
                    "google-drive-oauth",
                    "width=560,height=720"
                  );
                  if (!popup) {
                    window.location.href = data.authUrl;
                    return;
                  }
                  const onMsg = (event: MessageEvent) => {
                    if (event.origin !== window.location.origin) return;
                    if (event.data?.type !== "google-drive-connected") return;
                    window.removeEventListener("message", onMsg);
                    toast({ title: "Google Drive connected" });
                    void load();
                  };
                  window.addEventListener("message", onMsg);
                } catch (e) {
                  toast({
                    variant: "destructive",
                    title: "Drive connect failed",
                    description: e instanceof Error ? e.message : "Unknown error",
                  });
                } finally {
                  setSaving(false);
                }
              })();
            }}
          >
            {org?.connectors?.googleDrive?.connected ? "Reconnect Drive" : "Connect Google Drive"}
          </Button>
          {org?.connectors?.googleDrive?.connected ? (
            <Button
              variant="outline"
              disabled={saving}
              onClick={() => {
                void (async () => {
                  if (!organizationId) return;
                  setSaving(true);
                  try {
                    const headers = await authHeaders();
                    const res = await fetch(`/api/organizations/${organizationId}/connectors`, {
                      method: "PUT",
                      headers,
                      body: JSON.stringify({ action: "disconnect_drive" }),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) throw new Error(data.error || "Disconnect failed");
                    toast({ title: "Google Drive disconnected" });
                    await load();
                  } catch (e) {
                    toast({
                      variant: "destructive",
                      title: "Disconnect failed",
                      description: e instanceof Error ? e.message : "Unknown error",
                    });
                  } finally {
                    setSaving(false);
                  }
                })();
              }}
            >
              Disconnect
            </Button>
          ) : null}
        </div>
      </section>

      <section className="space-y-3 rounded-lg border p-5">
        <h2 className="text-lg font-medium">Stripe Connect</h2>
        <p className="text-sm text-muted-foreground">
          Status: {org?.stripeConnect?.status || "not started"}
          {org?.stripeConnect?.chargesEnabled ? " · charges enabled" : ""}
        </p>
        <Button onClick={() => void startStripe()} disabled={saving}>
          {org?.stripeConnect?.status ? "Continue Stripe onboarding" : "Connect Stripe"}
        </Button>
      </section>
    </div>
  );
}
