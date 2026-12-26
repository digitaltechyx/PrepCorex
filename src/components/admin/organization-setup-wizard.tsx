"use client";

import { useEffect, useMemo, useState } from "react";
import type { User } from "firebase/auth";
import {
  createOrganization,
  defaultPartnerFeaturePack,
  updateOrganization,
} from "@/lib/organizations";
import type {
  Organization,
  OrganizationBranding,
  OrganizationModel,
  OrganizationStatus,
} from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Check, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

const STEPS = [
  { id: "basics", title: "Company", blurb: "Name and business model" },
  { id: "domain", title: "Domain", blurb: "Partner hostname" },
  { id: "branding", title: "Branding", blurb: "What clients see on login" },
  { id: "features", title: "Features", blurb: "What this partner can sell" },
  { id: "owner", title: "Owner", blurb: "First login account (optional)" },
  { id: "review", title: "Review", blurb: "Confirm and finish" },
] as const;

type StepId = (typeof STEPS)[number]["id"];

type WizardDraft = {
  name: string;
  model: OrganizationModel;
  notes: string;
  primaryDomain: string;
  domainVerified: boolean;
  warehouseOps: boolean;
  branding: OrganizationBranding;
  ownerName: string;
  ownerEmail: string;
  ownerPassword: string;
  createOwnerNow: boolean;
  markActiveOnFinish: boolean;
};

function emptyDraft(): WizardDraft {
  return {
    name: "",
    model: "subscription",
    notes: "",
    primaryDomain: "",
    domainVerified: false,
    warehouseOps: false,
    branding: {
      appName: "",
      logoUrl: "",
      faviconUrl: "",
      primaryColor: "",
      emailFromName: "",
      loginTagline: "",
      supportEmail: "",
    },
    ownerName: "",
    ownerEmail: "",
    ownerPassword: "",
    createOwnerNow: true,
    markActiveOnFinish: false,
  };
}

export type OrganizationSetupPrefill = {
  applicationId: string;
  name: string;
  notes: string;
  primaryDomain: string;
  brandName: string;
  supportEmail: string;
  ownerName: string;
  ownerEmail: string;
  ownerPassword: string;
};

function draftFromPrefill(prefill: OrganizationSetupPrefill): WizardDraft {
  const name = prefill.name.trim();
  const brand = prefill.brandName.trim() || name;
  return {
    ...emptyDraft(),
    name,
    notes: prefill.notes.trim(),
    primaryDomain: prefill.primaryDomain.trim(),
    branding: {
      ...emptyDraft().branding,
      appName: brand,
      emailFromName: brand,
      supportEmail: prefill.supportEmail.trim(),
    },
    ownerName: prefill.ownerName.trim(),
    ownerEmail: prefill.ownerEmail.trim(),
    ownerPassword: prefill.ownerPassword,
    createOwnerNow: true,
  };
}

function draftFromOrg(org: Organization): WizardDraft {
  return {
    name: org.name || "",
    model: org.model === "agency" ? "agency" : "subscription",
    notes: org.notes || "",
    primaryDomain: org.primaryDomain || "",
    domainVerified: Boolean(org.domainVerified),
    warehouseOps: Boolean(org.featurePack?.warehouseOpsEnabled),
    branding: {
      appName: org.branding?.appName || org.name || "",
      logoUrl: org.branding?.logoUrl || "",
      faviconUrl: org.branding?.faviconUrl || "",
      primaryColor: org.branding?.primaryColor || "",
      emailFromName: org.branding?.emailFromName || org.name || "",
      loginTagline: org.branding?.loginTagline || "",
      supportEmail: org.branding?.supportEmail || "",
    },
    ownerName: "",
    ownerEmail: org.ownerEmail || "",
    ownerPassword: "",
    createOwnerNow: !org.ownerUserId,
    markActiveOnFinish: org.status === "active",
  };
}

export function OrganizationSetupWizard({
  open,
  onOpenChange,
  mode,
  organization,
  prefill,
  user,
  onComplete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "create" | "continue";
  organization?: Organization | null;
  prefill?: OrganizationSetupPrefill | null;
  user: User | null;
  onComplete: (org: Organization) => void | Promise<void>;
}) {
  const [stepIndex, setStepIndex] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<WizardDraft>(emptyDraft);

  useEffect(() => {
    if (!open) return;
    setStepIndex(0);
    setError(null);
    if (mode === "continue" && organization) {
      setDraft(draftFromOrg(organization));
      return;
    }
    setDraft(prefill ? draftFromPrefill(prefill) : emptyDraft());
  }, [open, mode, organization, prefill]);

  const step = STEPS[stepIndex];
  const isLast = stepIndex === STEPS.length - 1;
  const isFirst = stepIndex === 0;

  const canNext = useMemo(() => {
    if (step.id === "basics") return draft.name.trim().length > 1;
    if (step.id === "domain") return true;
    if (step.id === "owner") {
      if (!draft.createOwnerNow) return true;
      return (
        draft.ownerName.trim().length > 0 &&
        draft.ownerEmail.trim().includes("@") &&
        draft.ownerPassword.length >= 6
      );
    }
    return true;
  }, [step.id, draft]);

  function patchDraft(partial: Partial<WizardDraft>) {
    setDraft((prev) => ({ ...prev, ...partial }));
  }

  function patchBranding(partial: Partial<OrganizationBranding>) {
    setDraft((prev) => ({
      ...prev,
      branding: { ...(prev.branding || {}), ...partial },
    }));
  }

  async function createOwnerAccount(orgId: string) {
    if (!user || !draft.createOwnerNow) return;
    const token = await user.getIdToken();
    const res = await fetch(`/api/organizations/${encodeURIComponent(orgId)}/users`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: draft.ownerName.trim(),
        email: draft.ownerEmail.trim(),
        password: draft.ownerPassword,
        companyName: draft.name.trim(),
        organizationRole: "org_owner",
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(String(data.error || "Owner account could not be created"));
    }
  }

  async function finish() {
    if (!user || saving) return;
    setSaving(true);
    setError(null);
    try {
      const branding: OrganizationBranding = {
        appName: (draft.branding.appName || draft.name).trim() || draft.name.trim(),
        emailFromName: (draft.branding.emailFromName || draft.name).trim() || draft.name.trim(),
        logoUrl: draft.branding.logoUrl?.trim() || null,
        faviconUrl: draft.branding.faviconUrl?.trim() || null,
        primaryColor: draft.branding.primaryColor?.trim() || null,
        loginTagline: draft.branding.loginTagline?.trim() || null,
        supportEmail: draft.branding.supportEmail?.trim() || null,
      };

      let org: Organization;
      if (mode === "create") {
        org = await createOrganization({
          name: draft.name.trim(),
          model: draft.model,
          ownerEmail: draft.ownerEmail.trim() || null,
          primaryDomain: draft.primaryDomain.trim() || null,
          warehouseOpsEnabled: draft.warehouseOps,
          notes: draft.notes.trim() || null,
          createdBy: user.uid,
        });
        await updateOrganization(org.id, {
          domainVerified: draft.domainVerified,
          branding,
          featurePack: defaultPartnerFeaturePack({
            warehouseOpsEnabled: draft.warehouseOps,
          }),
          ownerEmail: draft.ownerEmail.trim() || null,
          status: draft.markActiveOnFinish ? "active" : "draft",
        });
      } else {
        if (!organization) throw new Error("Missing organization");
        const nextStatus: OrganizationStatus = draft.markActiveOnFinish
          ? "active"
          : organization.status === "suspended"
            ? "suspended"
            : "draft";
        await updateOrganization(organization.id, {
          name: draft.name.trim(),
          model: draft.model,
          primaryDomain: draft.primaryDomain.trim() || null,
          domainVerified: draft.domainVerified,
          ownerEmail: draft.ownerEmail.trim() || null,
          notes: draft.notes.trim() || null,
          branding,
          featurePack: defaultPartnerFeaturePack({
            warehouseOpsEnabled: draft.warehouseOps,
          }),
          status: organization.isMaster ? organization.status : nextStatus,
        });
        org = {
          ...organization,
          name: draft.name.trim(),
          model: draft.model,
          primaryDomain: draft.primaryDomain.trim() || null,
          domainVerified: draft.domainVerified,
          ownerEmail: draft.ownerEmail.trim() || null,
          notes: draft.notes.trim() || null,
          branding,
          status: organization.isMaster ? organization.status : nextStatus,
        };
      }

      if (draft.createOwnerNow && draft.ownerEmail.trim() && draft.ownerPassword.length >= 6) {
        await createOwnerAccount(org.id);
      }

      if (mode === "create" && prefill?.applicationId) {
        const token = await user.getIdToken();
        const linkRes = await fetch(
          `/api/admin/white-label-applications/${encodeURIComponent(prefill.applicationId)}/link-organization`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ organizationId: org.id }),
          }
        );
        const linkData = await linkRes.json().catch(() => ({}));
        if (!linkRes.ok) {
          throw new Error(String(linkData.error || "Organization created, but the application could not be linked."));
        }
      }

      await onComplete(org);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Setup failed");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {mode === "create" ? "Set up partner organization" : "Continue organization setup"}
          </DialogTitle>
          <DialogDescription>
            Step {stepIndex + 1} of {STEPS.length}: {step.blurb}
          </DialogDescription>
        </DialogHeader>

        <ol className="flex flex-wrap gap-1.5 py-1">
          {STEPS.map((s, i) => {
            const done = i < stepIndex;
            const current = i === stepIndex;
            return (
              <li key={s.id}>
                <button
                  type="button"
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                    current && "border-primary bg-primary/10 text-primary",
                    done && "border-emerald-200 bg-emerald-50 text-emerald-800",
                    !current && !done && "border-border text-muted-foreground"
                  )}
                  onClick={() => {
                    if (i <= stepIndex) setStepIndex(i);
                  }}
                >
                  {done ? <Check className="h-3 w-3" /> : <span>{i + 1}</span>}
                  {s.title}
                </button>
              </li>
            );
          })}
        </ol>

        <div className="space-y-3 py-2 min-h-[220px]">
          {step.id === "basics" ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="wiz-name">Company name</Label>
                <Input
                  id="wiz-name"
                  value={draft.name}
                  onChange={(e) => {
                    const name = e.target.value;
                    patchDraft({
                      name,
                      branding: {
                        ...draft.branding,
                        appName: draft.branding.appName || name,
                        emailFromName: draft.branding.emailFromName || name,
                      },
                    });
                  }}
                  placeholder="Partner Company LLC"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Model</Label>
                <Select
                  value={draft.model}
                  onValueChange={(v) => patchDraft({ model: v as OrganizationModel })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="subscription">Subscription (partner runs ops)</SelectItem>
                    <SelectItem value="agency">Agency (PrepCorex can co-manage)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wiz-notes">Internal notes</Label>
                <Input
                  id="wiz-notes"
                  value={draft.notes}
                  onChange={(e) => patchDraft({ notes: e.target.value })}
                  placeholder="Deal notes, CSM owner…"
                />
              </div>
            </>
          ) : null}

          {step.id === "domain" ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="wiz-domain">Partner domain</Label>
                <Input
                  id="wiz-domain"
                  value={draft.primaryDomain}
                  onChange={(e) => patchDraft({ primaryDomain: e.target.value })}
                  placeholder="app.partnercompany.com"
                />
                <p className="text-xs text-muted-foreground">
                  Point DNS/SSL at the same Vercel app, then add this host in Firebase Auth authorized
                  domains.
                </p>
              </div>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={draft.domainVerified}
                  onCheckedChange={(v) => patchDraft({ domainVerified: v === true })}
                />
                <span>
                  Domain verified (HTTPS works)
                  <span className="block text-xs text-muted-foreground">
                    Leave unchecked until DNS is live.
                  </span>
                </span>
              </label>
            </>
          ) : null}

          {step.id === "branding" ? (
            <>
              <div className="space-y-1.5">
                <Label>App display name</Label>
                <Input
                  value={draft.branding.appName || ""}
                  onChange={(e) => patchBranding({ appName: e.target.value })}
                  placeholder={draft.name || "Partner App"}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Logo URL</Label>
                <Input
                  value={draft.branding.logoUrl || ""}
                  onChange={(e) => patchBranding({ logoUrl: e.target.value })}
                  placeholder="https://…/logo.png"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Favicon URL (optional)</Label>
                <Input
                  value={draft.branding.faviconUrl || ""}
                  onChange={(e) => patchBranding({ faviconUrl: e.target.value })}
                  placeholder="https://…/favicon.ico — defaults to logo"
                />
                <p className="text-xs text-muted-foreground">
                  Browser tab icon. If empty, the logo URL is used.
                </p>
              </div>
              <div className="space-y-1.5">
                <Label>Primary color (hex)</Label>
                <div className="flex gap-2">
                  <Input
                    value={draft.branding.primaryColor || ""}
                    onChange={(e) => patchBranding({ primaryColor: e.target.value })}
                    placeholder="#0f2744"
                    className="font-mono"
                  />
                  <input
                    type="color"
                    aria-label="Pick primary color"
                    className="h-10 w-12 cursor-pointer rounded border bg-transparent p-1"
                    value={
                      /^#[0-9A-Fa-f]{6}$/.test(draft.branding.primaryColor || "")
                        ? (draft.branding.primaryColor as string)
                        : "#0f2744"
                    }
                    onChange={(e) => patchBranding({ primaryColor: e.target.value })}
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Login tagline</Label>
                <Input
                  value={draft.branding.loginTagline || ""}
                  onChange={(e) => patchBranding({ loginTagline: e.target.value })}
                  placeholder="Warehouse ops for your brand"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Support email</Label>
                <Input
                  value={draft.branding.supportEmail || ""}
                  onChange={(e) => patchBranding({ supportEmail: e.target.value })}
                  placeholder="support@partnercompany.com"
                />
              </div>
            </>
          ) : null}

          {step.id === "features" ? (
            <>
              <p className="text-sm text-muted-foreground">
                Starts from the default partner pack. You can fine-tune features later from Admin
                actions → Feature pack.
              </p>
              <label className="flex items-start gap-2 rounded-md border p-3 text-sm">
                <Checkbox
                  checked={draft.warehouseOps}
                  onCheckedChange={(v) => patchDraft({ warehouseOps: v === true })}
                />
                <span>
                  Include Warehouse Ops
                  <span className="block text-xs text-muted-foreground">
                    Receive / pick / pack screens for this partner.
                  </span>
                </span>
              </label>
              <div className="rounded-md bg-muted/40 p-3 text-xs text-muted-foreground">
                Core partner-admin access always includes dashboard, users, and notifications. Client
                features follow the sold pack.
              </div>
            </>
          ) : null}

          {step.id === "owner" ? (
            <>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={draft.createOwnerNow}
                  onCheckedChange={(v) => patchDraft({ createOwnerNow: v === true })}
                />
                <span>Create Owner login now</span>
              </label>
              {draft.createOwnerNow ? (
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label>Owner full name</Label>
                    <Input
                      value={draft.ownerName}
                      onChange={(e) => patchDraft({ ownerName: e.target.value })}
                      placeholder="Alex Partner"
                      autoComplete="off"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Owner email (sign-in)</Label>
                    <Input
                      type="email"
                      value={draft.ownerEmail}
                      onChange={(e) => patchDraft({ ownerEmail: e.target.value })}
                      placeholder="owner@partnercompany.com"
                      autoComplete="off"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label>Temporary password</Label>
                    <Input
                      type="text"
                      value={draft.ownerPassword}
                      onChange={(e) => patchDraft({ ownerPassword: e.target.value })}
                      placeholder="Min 6 characters"
                      autoComplete="new-password"
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Owner stays <span className="font-mono">role=user</span> with{" "}
                    <span className="font-mono">org_owner</span> — never platform admin.
                  </p>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  You can create the Owner later from Admin actions → Create user.
                </p>
              )}
            </>
          ) : null}

          {step.id === "review" ? (
            <div className="space-y-3 text-sm">
              <div className="rounded-md border p-3 space-y-2">
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Company</span>
                  <span className="font-medium text-right">{draft.name || "—"}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Model</span>
                  <Badge variant="outline" className="capitalize">
                    {draft.model}
                  </Badge>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Domain</span>
                  <span className="text-right">{draft.primaryDomain || "Not set"}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Branding</span>
                  <span className="text-right">
                    {draft.branding.appName || draft.name || "—"}
                    {draft.branding.primaryColor ? ` · ${draft.branding.primaryColor}` : ""}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Warehouse Ops</span>
                  <span>{draft.warehouseOps ? "On" : "Off"}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Owner account</span>
                  <span className="text-right">
                    {draft.createOwnerNow ? draft.ownerEmail || "Incomplete" : "Skip for now"}
                  </span>
                </div>
              </div>
              <label className="flex items-start gap-2 rounded-md border p-3">
                <Checkbox
                  checked={draft.markActiveOnFinish}
                  onCheckedChange={(v) => patchDraft({ markActiveOnFinish: v === true })}
                />
                <span>
                  Mark <strong>Active</strong> when finished
                  <span className="block text-xs text-muted-foreground">
                    Leave off to keep Draft until DNS and smoke tests pass. Activate anytime from
                    Admin actions.
                  </span>
                </span>
              </label>
            </div>
          ) : null}

          {error ? (
            <p className="text-sm text-destructive border border-destructive/30 rounded-md px-3 py-2">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <div className="flex-1" />
          {!isFirst ? (
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => {
                setError(null);
                setStepIndex((i) => Math.max(0, i - 1));
              }}
            >
              <ChevronLeft className="h-4 w-4 mr-1" />
              Back
            </Button>
          ) : null}
          {!isLast ? (
            <Button
              type="button"
              disabled={!canNext || saving}
              onClick={() => {
                setError(null);
                setStepIndex((i) => Math.min(STEPS.length - 1, i + 1));
              }}
            >
              Next
              <ChevronRight className="h-4 w-4 ml-1" />
            </Button>
          ) : (
            <Button type="button" disabled={saving || !draft.name.trim()} onClick={() => void finish()}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              {mode === "create" ? "Create organization" : "Save setup"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
