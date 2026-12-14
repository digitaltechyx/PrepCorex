"use client";

import { useRef, useState } from "react";
import { ImageIcon, Loader2, Trash2, UploadCloud } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import {
  ORG_BRANDING_ASSET_LIMITS,
  type OrgBrandingAssetKind,
  validateBrandingAssetFile,
} from "@/lib/organization-branding";
import { cn } from "@/lib/utils";

/** Every branding field Super Admin can set — partners edit the same set. */
export type BrandingDraft = {
  appName: string;
  logoUrl: string;
  faviconUrl: string;
  primaryColor: string;
  emailFromName: string;
  loginTagline: string;
  supportEmail: string;
};

export const DEFAULT_PRIMARY_COLOR = "#0f2744";

export function brandingDraftFrom(
  branding:
    | {
        appName?: string | null;
        logoUrl?: string | null;
        faviconUrl?: string | null;
        primaryColor?: string | null;
        emailFromName?: string | null;
        loginTagline?: string | null;
        supportEmail?: string | null;
      }
    | null
    | undefined,
  orgName?: string | null
): BrandingDraft {
  return {
    appName: branding?.appName || orgName || "",
    logoUrl: branding?.logoUrl || "",
    faviconUrl: branding?.faviconUrl || "",
    primaryColor: branding?.primaryColor || DEFAULT_PRIMARY_COLOR,
    emailFromName: branding?.emailFromName || "",
    loginTagline: branding?.loginTagline || "",
    supportEmail: branding?.supportEmail || "",
  };
}

export async function saveBrandingDraft(
  organizationId: string,
  draft: BrandingDraft,
  token: string
): Promise<void> {
  const res = await fetch(`/api/organizations/${organizationId}/settings`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ branding: draft }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Save failed");
}

const COLOR_PRESETS = ["#0f2744", "#1d4ed8", "#0e7490", "#047857", "#b45309", "#be123c", "#6d28d9", "#111827"];

function readImageSize(file: File): Promise<{ width: number; height: number } | null> {
  if (file.type === "image/svg+xml" || file.name.toLowerCase().endsWith(".ico")) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new window.Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      resolve(null);
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

function BrandingImageField({
  kind,
  label,
  value,
  onChange,
  organizationId,
  getToken,
  placeholder,
  previewClassName,
}: {
  kind: OrgBrandingAssetKind;
  label: string;
  value: string;
  onChange: (url: string) => void;
  organizationId: string;
  getToken: () => Promise<string>;
  placeholder: string;
  previewClassName?: string;
}) {
  const { toast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const [justUploaded, setJustUploaded] = useState(false);
  const limits = ORG_BRANDING_ASSET_LIMITS[kind];

  async function handleFile(file: File | undefined) {
    if (!file) return;
    setWarning(null);
    const problem = validateBrandingAssetFile(kind, file);
    if (problem) {
      toast({ variant: "destructive", title: "Cannot upload file", description: problem });
      return;
    }

    const size = await readImageSize(file);
    if (size) {
      const square = Math.abs(size.width - size.height) <= Math.max(2, size.width * 0.05);
      if (kind === "favicon") {
        const inRange = size.width >= 32 && size.width <= 256 && size.height >= 32 && size.height <= 256;
        if (!square || !inRange) {
          setWarning(
            `Image is ${size.width}×${size.height}px. Favicons look best square and between 32 and 256 px.`
          );
        }
      } else if (!square) {
        setWarning(
          `Logo is ${size.width}×${size.height}px (not square). A square logo (e.g. 512×512) displays best.`
        );
      }
    }

    setUploading(true);
    try {
      const token = await getToken();
      const form = new FormData();
      form.append("kind", kind);
      form.append("file", file);
      const res = await fetch(`/api/organizations/${organizationId}/branding-upload`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Upload failed");
      onChange(String(data.url || ""));
      setJustUploaded(true);
      toast({ title: `${label} uploaded`, description: "Save branding to apply it everywhere." });
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Upload failed",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex items-start gap-4">
        <div
          className={cn(
            "flex shrink-0 items-center justify-center overflow-hidden rounded-xl border-2 border-dashed bg-muted/40",
            previewClassName || "h-20 w-20"
          )}
        >
          {value ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={value} alt={`${label} preview`} className="h-full w-full object-contain p-1" />
          ) : (
            <ImageIcon className="h-7 w-7 text-muted-foreground/60" />
          )}
        </div>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label className="text-sm font-semibold">{label}</Label>
            <div className="flex gap-2">
              <input
                ref={inputRef}
                type="file"
                accept={limits.accept}
                className="hidden"
                onChange={(e) => void handleFile(e.target.files?.[0])}
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={uploading}
                onClick={() => inputRef.current?.click()}
              >
                {uploading ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <UploadCloud className="mr-1.5 h-3.5 w-3.5" />
                )}
                Upload file
              </Button>
              {value ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground"
                  onClick={() => {
                    onChange("");
                    setJustUploaded(false);
                    setWarning(null);
                  }}
                >
                  <Trash2 className="mr-1 h-3.5 w-3.5" />
                  Clear
                </Button>
              ) : null}
            </div>
          </div>
          <Input
            value={value}
            onChange={(e) => {
              onChange(e.target.value);
              setJustUploaded(false);
            }}
            placeholder={placeholder}
            inputMode="url"
          />
          <p className="text-xs text-muted-foreground">{limits.hint}</p>
          {warning ? <p className="text-xs font-medium text-amber-700">{warning}</p> : null}
          {justUploaded ? (
            <p className="text-xs font-medium text-emerald-700">
              Uploaded to secure storage — click Save to apply.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function PartnerBrandingForm({
  organizationId,
  value,
  onChange,
  getToken,
}: {
  organizationId: string;
  value: BrandingDraft;
  onChange: (next: BrandingDraft) => void;
  getToken: () => Promise<string>;
}) {
  const set = (patch: Partial<BrandingDraft>) => onChange({ ...value, ...patch });
  const hexOk = /^#[0-9a-fA-F]{6}$/.test(value.primaryColor);
  const color = hexOk ? value.primaryColor : DEFAULT_PRIMARY_COLOR;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
      <div className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="brand-app-name">
              App name <span className="text-destructive">*</span>
            </Label>
            <Input
              id="brand-app-name"
              value={value.appName}
              onChange={(e) => set({ appName: e.target.value })}
              placeholder="Acme Fulfillment"
            />
            <p className="text-xs text-muted-foreground">Shown in the browser tab, header, and emails.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="brand-support-email">Support email</Label>
            <Input
              id="brand-support-email"
              type="email"
              value={value.supportEmail}
              onChange={(e) => set({ supportEmail: e.target.value })}
              placeholder="support@yourdomain.com"
            />
            <p className="text-xs text-muted-foreground">Displayed on login and registration screens.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="brand-email-from">Email from name</Label>
            <Input
              id="brand-email-from"
              value={value.emailFromName}
              onChange={(e) => set({ emailFromName: e.target.value })}
              placeholder="Acme Fulfillment"
            />
            <p className="text-xs text-muted-foreground">Sender name clients see on notification emails.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="brand-tagline">Login tagline</Label>
            <Input
              id="brand-tagline"
              value={value.loginTagline}
              onChange={(e) => set({ loginTagline: e.target.value })}
              placeholder="Your trusted prep & fulfillment partner"
            />
            <p className="text-xs text-muted-foreground">Short line under the logo on the login page.</p>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <BrandingImageField
            kind="logo"
            label="Logo"
            value={value.logoUrl}
            onChange={(logoUrl) => set({ logoUrl })}
            organizationId={organizationId}
            getToken={getToken}
            placeholder="https://… or upload a file"
          />
          <BrandingImageField
            kind="favicon"
            label="Favicon"
            value={value.faviconUrl}
            onChange={(faviconUrl) => set({ faviconUrl })}
            organizationId={organizationId}
            getToken={getToken}
            placeholder="Optional — uses logo if empty"
            previewClassName="h-16 w-16"
          />
        </div>

        <div className="space-y-3 rounded-xl border bg-card p-4">
          <Label className="text-sm font-semibold">Primary color</Label>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="color"
              aria-label="Pick primary color"
              value={color}
              onChange={(e) => set({ primaryColor: e.target.value })}
              className="h-10 w-14 cursor-pointer rounded-md border bg-transparent p-1"
            />
            <Input
              value={value.primaryColor}
              onChange={(e) => set({ primaryColor: e.target.value })}
              className="w-32 font-mono"
              placeholder="#0f2744"
              maxLength={7}
            />
            <div className="flex flex-wrap gap-1.5">
              {COLOR_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  title={preset}
                  onClick={() => set({ primaryColor: preset })}
                  className={cn(
                    "h-7 w-7 rounded-full border-2 transition-transform hover:scale-110",
                    value.primaryColor.toLowerCase() === preset ? "border-foreground" : "border-white shadow"
                  )}
                  style={{ backgroundColor: preset }}
                />
              ))}
            </div>
          </div>
          {!hexOk && value.primaryColor ? (
            <p className="text-xs text-amber-700">Use a 6-digit hex value like #0f2744.</p>
          ) : null}
        </div>
      </div>

      {/* Live preview */}
      <aside className="lg:sticky lg:top-4 lg:self-start">
        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Login preview
        </p>
        <div className="overflow-hidden rounded-2xl border bg-background shadow-sm">
          <div className="h-1.5 w-full" style={{ backgroundColor: color }} />
          <div className="flex flex-col items-center gap-2 px-5 py-6 text-center">
            {value.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={value.logoUrl} alt="" className="h-14 w-14 object-contain" />
            ) : (
              <div
                className="flex h-14 w-14 items-center justify-center rounded-xl text-xl font-bold text-white"
                style={{ backgroundColor: color }}
              >
                {(value.appName || "A").charAt(0).toUpperCase()}
              </div>
            )}
            <p className="text-base font-semibold">{value.appName || "Your app name"}</p>
            <p className="text-xs text-muted-foreground">
              {value.loginTagline || "Your login tagline appears here"}
            </p>
            <div className="mt-2 w-full space-y-2">
              <div className="h-8 rounded-md border bg-muted/40" />
              <div className="h-8 rounded-md border bg-muted/40" />
              <div
                className="flex h-9 items-center justify-center rounded-md text-sm font-medium text-white"
                style={{ backgroundColor: color }}
              >
                Sign in
              </div>
            </div>
            {value.supportEmail ? (
              <p className="pt-1 text-[11px] text-muted-foreground">{value.supportEmail}</p>
            ) : null}
          </div>
        </div>
      </aside>
    </div>
  );
}
