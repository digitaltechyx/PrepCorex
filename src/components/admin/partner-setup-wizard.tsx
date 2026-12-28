"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  FileSignature,
  Loader2,
  LogOut,
  Mail,
  Palette,
  Rocket,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useOrganization } from "@/hooks/use-organization";
import { useToast } from "@/hooks/use-toast";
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
import type { PartnerSetupStatus } from "@/lib/partner-setup-server";
import { cn } from "@/lib/utils";

const STEPS = [
  { key: "branding", label: "Branding", icon: Palette },
  { key: "email", label: "Email", icon: Mail },
  { key: "documents", label: "Legal documents", icon: FileSignature },
] as const;

type SetupOrg = {
  name: string;
  branding: Parameters<typeof brandingDraftFrom>[0];
  connectors?: { smtp?: SmtpInitial };
};

/**
 * First-login setup for partner owners/admins. Cannot be dismissed until
 * branding + Terms + Privacy + MSA are done (SMTP can be skipped and finished later).
 */
export function PartnerSetupWizard({
  organizationId,
  initialStatus,
  onCompleted,
}: {
  organizationId: string;
  initialStatus?: PartnerSetupStatus | null;
  onCompleted: () => void;
}) {
  const { user, signOut } = useAuth();
  const { refresh: refreshHostOrg } = useOrganization();
  const router = useRouter();
  const { toast } = useToast();
  const [step, setStep] = useState(0);
  const [stepReady, setStepReady] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [org, setOrg] = useState<SetupOrg | null>(null);
  const [branding, setBranding] = useState<BrandingDraft>(() => brandingDraftFrom(null, ""));
  const [status, setStatus] = useState<PartnerSetupStatus | null>(initialStatus ?? null);

  const getToken = useCallback(async () => {
    const token = await user?.getIdToken();
    if (!token) throw new Error("You are signed out. Please sign in again.");
    return token;
  }, [user]);

  const refreshStatus = useCallback(async () => {
    try {
      const token = await getToken();
      const res = await fetch(`/api/organizations/${organizationId}/partner-setup`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.status) setStatus(data.status as PartnerSetupStatus);
    } catch {
      // Non-fatal: finish button re-validates on the server.
    }
  }, [getToken, organizationId]);

  const loadOrg = useCallback(async () => {
    try {
      const token = await getToken();
      const res = await fetch(`/api/organizations/${organizationId}/settings`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to load organization");
      const next = data.organization as SetupOrg;
      setOrg(next);
      setBranding(brandingDraftFrom(next.branding, next.name));
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Could not load your organization",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setLoading(false);
    }
  }, [getToken, organizationId, toast]);

  useEffect(() => {
    void loadOrg();
    void refreshStatus();
  }, [loadOrg, refreshStatus]);

  useEffect(() => {
    try {
      const saved = Number(window.sessionStorage.getItem(`partnerSetupStep:${organizationId}`));
      if (saved === 1 || saved === 2) setStep(saved);
    } catch {
      // ignore storage errors
    } finally {
      setStepReady(true);
    }
  }, [organizationId]);

  useEffect(() => {
    if (!stepReady) return;
    try {
      window.sessionStorage.setItem(`partnerSetupStep:${organizationId}`, String(step));
    } catch {
      // ignore storage errors
    }
  }, [organizationId, step, stepReady]);

  const smtpInitial = useMemo<SmtpInitial>(() => org?.connectors?.smtp ?? null, [org]);

  async function saveBrandingAndContinue() {
    if (!branding.appName.trim()) {
      toast({ variant: "destructive", title: "App name is required" });
      return;
    }
    setBusy(true);
    try {
      await saveBrandingDraft(organizationId, branding, await getToken());
      setStep(1);
      void refreshHostOrg();
      void refreshStatus();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Could not save branding",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    setBusy(true);
    try {
      const token = await getToken();
      const res = await fetch(`/api/organizations/${organizationId}/partner-setup`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "complete" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not finish setup");
      toast({ title: "Setup complete", description: "Your workspace is ready." });
      try {
        window.sessionStorage.removeItem(`partnerSetupStep:${organizationId}`);
      } catch {
        // ignore storage errors
      }
      onCompleted();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Cannot finish yet",
        description: e instanceof Error ? e.message : "Unknown error",
      });
      await refreshStatus();
    } finally {
      setBusy(false);
    }
  }

  const docsDone = Boolean(status?.requirements.documentsComplete);
  const smtpDone = Boolean(status?.requirements.smtp);

  return (
    <div className="min-h-screen bg-gradient-to-b from-primary/5 via-background to-background">
      <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-8 sm:px-6">
        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-primary">Welcome</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight sm:text-3xl">
              Set up {org?.name || "your workspace"}
            </h1>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              Three quick steps before you start: brand your portal, connect your email, and publish the
              legal documents your clients will accept. You only do this once.
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            onClick={async () => {
              await signOut();
              router.push("/login");
            }}
          >
            <LogOut className="mr-1.5 h-4 w-4" />
            Sign out
          </Button>
        </div>

        {/* Stepper */}
        <ol className="grid grid-cols-3 gap-2 sm:gap-4">
          {STEPS.map((s, index) => {
            const Icon = s.icon;
            const done = index < step;
            const active = index === step;
            return (
              <li
                key={s.key}
                className={cn(
                  "flex items-center gap-2 rounded-xl border p-3 text-sm transition-colors sm:gap-3 sm:p-4",
                  active ? "border-primary bg-primary/5 shadow-sm" : "bg-card",
                  done && !active ? "border-emerald-300 bg-emerald-50/60" : ""
                )}
              >
                <span
                  className={cn(
                    "flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold sm:h-9 sm:w-9",
                    active
                      ? "bg-primary text-primary-foreground"
                      : done
                        ? "bg-emerald-600 text-white"
                        : "bg-muted text-muted-foreground"
                  )}
                >
                  {done && !active ? <Check className="h-4 w-4" /> : <Icon className="h-4 w-4" />}
                </span>
                <span className="min-w-0">
                  <span className="block text-[11px] uppercase tracking-wide text-muted-foreground">
                    Step {index + 1}
                  </span>
                  <span className={cn("block truncate font-medium", active ? "text-foreground" : "")}>
                    {s.label}
                  </span>
                </span>
              </li>
            );
          })}
        </ol>

        {loading ? (
          <div className="flex min-h-[30vh] items-center justify-center">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        ) : (
          <>
            {step === 0 && (
              <Card className="shadow-sm">
                <CardHeader>
                  <CardTitle>Brand your portal</CardTitle>
                  <CardDescription>
                    Your app name, logo, favicon, and colors appear on your login page, dashboard, and
                    client emails.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  <PartnerBrandingForm
                    organizationId={organizationId}
                    value={branding}
                    onChange={setBranding}
                    getToken={getToken}
                  />
                  <div className="flex justify-end border-t pt-4">
                    <Button onClick={() => void saveBrandingAndContinue()} disabled={busy}>
                      {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                      Save &amp; continue
                      <ArrowRight className="ml-2 h-4 w-4" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}

            {step === 1 && (
              <Card className="shadow-sm">
                <CardHeader>
                  <CardTitle>Connect your email</CardTitle>
                  <CardDescription>
                    Add your SMTP mailbox so account emails come from your domain. You can skip this and
                    finish it later in Organization settings.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  <PartnerSmtpForm
                    organizationId={organizationId}
                    initial={smtpInitial}
                    defaultFromName={branding.emailFromName || branding.appName}
                    testRecipient={user?.email || undefined}
                    getToken={getToken}
                    onSaved={async () => {
                      await loadOrg();
                      await refreshStatus();
                    }}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                    <Button variant="ghost" onClick={() => setStep(0)}>
                      <ArrowLeft className="mr-2 h-4 w-4" />
                      Back
                    </Button>
                    <div className="flex items-center gap-3">
                      {!smtpDone ? (
                        <span className="hidden text-xs text-amber-700 sm:inline">
                          Email not connected — emails use the platform sender until you finish this.
                        </span>
                      ) : null}
                      <Button onClick={() => setStep(2)}>
                        {smtpDone ? "Continue" : "Skip for now"}
                        <ArrowRight className="ml-2 h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}

            {step === 2 && (
              <Card className="shadow-sm">
                <CardHeader>
                  <CardTitle>Publish your legal documents</CardTitle>
                  <CardDescription>
                    Your clients will accept your company’s Terms of Service, Privacy Policy, and Master
                    Service Agreement. Add each document by uploading a PDF or writing it in the editor.
                    Setup cannot continue until all three are published.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                  <PartnerLegalDocumentsPanel
                    organizationId={organizationId}
                    getToken={getToken}
                    onChanged={() => void refreshStatus()}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                    <Button variant="ghost" onClick={() => setStep(1)}>
                      <ArrowLeft className="mr-2 h-4 w-4" />
                      Back
                    </Button>
                    <div className="flex items-center gap-3">
                      {!docsDone ? (
                        <span className="text-xs text-amber-700">
                          Publish all three documents to finish.
                        </span>
                      ) : null}
                      <Button onClick={() => void finish()} disabled={busy || !docsDone}>
                        {busy ? (
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        ) : (
                          <Rocket className="mr-2 h-4 w-4" />
                        )}
                        Finish setup
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}
          </>
        )}
      </div>
    </div>
  );
}
