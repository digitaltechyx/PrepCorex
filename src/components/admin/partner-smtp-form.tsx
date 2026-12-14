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
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="smtp-from-name">From name</Label>
          <Input id="smtp-from-name" value={fromName} onChange={(e) => setFromName(e.target.value)} />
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
