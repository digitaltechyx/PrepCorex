"use client";

import { useEffect, useState } from "react";
import { CheckCircle2, Loader2, Mail, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/hooks/use-toast";

export type SmtpInitial = {
  enabled?: boolean;
  host?: string;
  port?: number;
  user?: string;
  fromEmail?: string;
  fromName?: string;
  hasPassword?: boolean;
} | null;

/**
 * Partner SMTP connector form (shared by Organization settings and the setup wizard).
 * Owns its own field state; parent only supplies the saved values + org id.
 */
export function PartnerSmtpForm({
  organizationId,
  initial,
  defaultFromName,
  testRecipient,
  getToken,
  onSaved,
}: {
  organizationId: string;
  initial: SmtpInitial;
  defaultFromName?: string;
  testRecipient?: string;
  getToken: () => Promise<string>;
  onSaved?: () => void | Promise<void>;
}) {
  const { toast } = useToast();
  const [enabled, setEnabled] = useState(false);
  const [host, setHost] = useState("");
  const [port, setPort] = useState("587");
  const [smtpUser, setSmtpUser] = useState("");
  const [fromEmail, setFromEmail] = useState("");
  const [fromName, setFromName] = useState("");
  const [password, setPassword] = useState("");
  const [hasPassword, setHasPassword] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    setEnabled(Boolean(initial?.enabled));
    setHost(initial?.host || "");
    setPort(String(initial?.port || 587));
    setSmtpUser(initial?.user || "");
    setFromEmail(initial?.fromEmail || "");
    setFromName(initial?.fromName || defaultFromName || "");
    setHasPassword(Boolean(initial?.hasPassword));
    setPassword("");
  }, [initial, defaultFromName]);

  const connected = Boolean(initial?.enabled && initial?.host && initial?.hasPassword);

  async function authedPut(body: Record<string, unknown>) {
    const token = await getToken();
    const res = await fetch(`/api/organizations/${organizationId}/connectors`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  function payload() {
    return {
      enabled,
      host,
      port: Number(port) || 587,
      secure: Number(port) === 465,
      user: smtpUser,
      fromEmail,
      fromName,
    };
  }

  async function save() {
    setSaving(true);
    try {
      const data = await authedPut({ action: "save_smtp", ...payload(), password: password || null });
      const typed = Boolean(password.trim());
      setPassword("");
      setHasPassword(Boolean(data.smtp?.hasPassword) || hasPassword || typed);
      toast({
        title: "Email connector saved",
        description:
          data.smtp?.hasPassword || typed
            ? "Password stored securely (encrypted)."
            : "Saved. If Enabled is on, enter a password and save again.",
      });
      await onSaved?.();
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

  async function sendTest() {
    if (!password && !hasPassword) {
      toast({
        variant: "destructive",
        title: "Password required",
        description: "Type the mailbox password, then click Send test.",
      });
      return;
    }
    const to = String(testRecipient || fromEmail || smtpUser || "").trim();
    if (!to) {
      toast({ variant: "destructive", title: "Enter a From email to send the test to" });
      return;
    }
    setTesting(true);
    try {
      await authedPut({ action: "test_smtp", to, password: password || null, ...payload() });
      if (password) {
        setPassword("");
        setHasPassword(true);
      }
      toast({ title: "Test email sent", description: `Check the inbox for ${to}.` });
      await onSaved?.();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "SMTP test failed",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="rounded-xl border bg-muted/40 p-4 text-sm">
        <p className="font-medium">How to find your email settings</p>
        <p className="mt-2 text-muted-foreground">
          These boxes tell PrepCorex how to send mail from your company mailbox. Your email provider
          or website host already has these details.
        </p>
        <ol className="mt-3 list-decimal space-y-2.5 pl-5 text-muted-foreground">
          <li>
            Sign in to the account where you manage your email. This is usually your hosting
            dashboard, such as Hostinger, GoDaddy, Namecheap, or cPanel, or your email service, such
            as Google Workspace, Microsoft 365, or Zoho.
          </li>
          <li>
            Open the mailbox you want emails to come from, for example{" "}
            <span className="font-medium text-foreground">support@yourdomain.com</span>.
          </li>
          <li>
            Look for a page named <strong className="text-foreground">SMTP</strong>,{" "}
            <strong className="text-foreground">Outgoing mail</strong>,{" "}
            <strong className="text-foreground">Mail client settings</strong>, or{" "}
            <strong className="text-foreground">Connect apps and devices</strong>.
          </li>
          <li>
            Copy the <strong className="text-foreground">SMTP host</strong>,{" "}
            <strong className="text-foreground">port</strong>,{" "}
            <strong className="text-foreground">username</strong>, and{" "}
            <strong className="text-foreground">password</strong> into the boxes below.
          </li>
          <li>
            Username is usually the full email address. Password is the password for that mailbox.
            Some providers ask you to create an app password instead of the normal login password.
          </li>
          <li>
            From email is the address your clients will see. Use the same mailbox, or another
            address that this mailbox is allowed to send from. From name is your company name.
          </li>
          <li>
            Turn <strong className="text-foreground">Enabled</strong> on, type the password, click{" "}
            <strong className="text-foreground">Send test email</strong>, then click{" "}
            <strong className="text-foreground">Save email settings</strong>.
          </li>
        </ol>
        <p className="mt-3 text-muted-foreground">
          If you cannot find these details, contact your email provider or hosting company. Ask them
          for your outgoing SMTP settings: host, port, username, and whether to use port 587 or 465.
        </p>
        <div className="mt-3 rounded-lg border bg-background/70 p-3">
          <p className="font-medium text-foreground">Common examples</p>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-muted-foreground">
            <li>Hostinger: smtp.hostinger.com, port 465 or 587, username is the full email</li>
            <li>Google Workspace or Gmail: smtp.gmail.com, port 587</li>
            <li>Microsoft 365 or Outlook: smtp.office365.com, port 587</li>
            <li>Zoho Mail: smtp.zoho.com, port 465 or 587</li>
            <li>Many website hosts: mail.yourdomain.com, port 465 or 587</li>
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">
            Use your provider’s values when they are different from these examples.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-muted/30 px-4 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Mail className="h-4 w-4" />
          </div>
          <div>
            <p className="text-sm font-medium">Send emails from your own mailbox</p>
            <p className="text-xs text-muted-foreground">
              Verification, password reset, and notification emails use this SMTP account.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          {connected ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5" /> Configured
            </span>
          ) : null}
          <Label htmlFor="smtp-enabled" className="text-sm">
            Enabled
          </Label>
          <Switch id="smtp-enabled" checked={enabled} onCheckedChange={setEnabled} />
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="smtp-host">SMTP host</Label>
          <Input id="smtp-host" value={host} onChange={(e) => setHost(e.target.value)} placeholder="smtp.yourdomain.com" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="smtp-port">Port</Label>
          <Input id="smtp-port" value={port} onChange={(e) => setPort(e.target.value)} placeholder="587" inputMode="numeric" />
          <p className="text-xs text-muted-foreground">587 (STARTTLS) or 465 (SSL).</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="smtp-user">Username</Label>
          <Input id="smtp-user" value={smtpUser} onChange={(e) => setSmtpUser(e.target.value)} autoComplete="off" />
          <p className="text-xs text-muted-foreground">Usually the full mailbox email address.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="smtp-password">
            Password{" "}
            {hasPassword ? (
              <span className="font-normal text-emerald-700">(saved — leave blank to keep)</span>
            ) : (
              <span className="font-normal text-amber-700">(required when enabled)</span>
            )}
          </Label>
          <Input
            id="smtp-password"
            type="password"
            autoComplete="new-password"
            placeholder={hasPassword ? "••••••••" : "Mailbox password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="smtp-from-email">From email</Label>
          <Input id="smtp-from-email" value={fromEmail} onChange={(e) => setFromEmail(e.target.value)} placeholder="no-reply@yourdomain.com" />
          <p className="text-xs text-muted-foreground">The address clients see when they receive the email.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="smtp-from-name">From name</Label>
          <Input id="smtp-from-name" value={fromName} onChange={(e) => setFromName(e.target.value)} />
          <p className="text-xs text-muted-foreground">Your company name, shown next to the From email.</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => void save()} disabled={saving || testing}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          Save email settings
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={saving || testing || !enabled}
          onClick={() => void sendTest()}
        >
          {testing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
          Send test email
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Tip: type the password and click <strong>Send test</strong> first to verify credentials, then{" "}
        <strong>Save</strong>. Saving clears the password box on purpose — the stored copy is encrypted.
      </p>
    </div>
  );
}
