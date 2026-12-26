"use client";

import { useEffect, useState } from "react";
import { ExternalLink, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import type { OrganizationStripeApiConnector } from "@/types";

function maskPublishableKey(key: string | null | undefined): string {
  const value = String(key || "").trim();
  if (value.length < 12) return value;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

export function PartnerStripeKeysForm({
  organizationId,
  initial,
  getToken,
  onSaved,
}: {
  organizationId: string;
  initial?: OrganizationStripeApiConnector | null;
  getToken: () => Promise<string>;
  onSaved?: () => void | Promise<void>;
}) {
  const { toast } = useToast();
  const [publishableKey, setPublishableKey] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  useEffect(() => {
    setPublishableKey(initial?.publishableKey || "");
    setSecretKey("");
  }, [initial]);

  async function connect() {
    if (!publishableKey.trim()) {
      toast({ variant: "destructive", title: "Publishable key is required" });
      return;
    }
    if (!secretKey.trim() && !initial?.hasSecretKey) {
      toast({ variant: "destructive", title: "Secret key is required" });
      return;
    }
    setSaving(true);
    try {
      const token = await getToken();
      const res = await fetch(`/api/organizations/${organizationId}/stripe-keys`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          publishableKey: publishableKey.trim(),
          secretKey: secretKey.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not connect Stripe.");
      toast({
        title: "Stripe connected",
        description: data.stripe?.accountName
          ? `Connected to ${data.stripe.accountName}.`
          : "Your Stripe API keys were saved.",
      });
      setSecretKey("");
      await onSaved?.();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Stripe connection failed",
        description: e instanceof Error ? e.message : "Please check the keys and try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function testKeys() {
    setTesting(true);
    try {
      const token = await getToken();
      const res = await fetch(`/api/organizations/${organizationId}/stripe-keys`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not test Stripe keys.");
      toast({
        title: "Stripe keys are working",
        description: data.stripe?.accountName
          ? `Connected to ${data.stripe.accountName}.`
          : "Your saved Stripe keys were verified.",
      });
      await onSaved?.();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Stripe test failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setTesting(false);
    }
  }

  async function disconnect() {
    setDisconnecting(true);
    try {
      const token = await getToken();
      const res = await fetch(`/api/organizations/${organizationId}/stripe-keys`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not disconnect Stripe.");
      toast({ title: "Stripe disconnected" });
      setPublishableKey("");
      setSecretKey("");
      await onSaved?.();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Disconnect failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setDisconnecting(false);
    }
  }

  const busy = saving || testing || disconnecting;

  return (
    <div className="space-y-5">
      <div className="rounded-xl border bg-muted/40 p-4 text-sm">
        <p className="font-medium">How to connect your Stripe account</p>
        <ol className="mt-3 list-decimal space-y-2.5 pl-5 text-muted-foreground">
          <li>
            Open{" "}
            <a
              href="https://dashboard.stripe.com/login"
              target="_blank"
              rel="noreferrer"
              className="font-medium text-foreground underline underline-offset-2"
            >
              Stripe
            </a>{" "}
            and sign in. If you do not have an account yet, create one first, then come back here.
          </li>
          <li>
            In Stripe, look at the top of the page. Turn <strong>Test mode</strong> on while you are
            setting up. Turn it off later when you want live payments.
          </li>
          <li>
            Open{" "}
            <a
              href="https://dashboard.stripe.com/apikeys"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2"
            >
              Developers → API keys
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            . You can also click Developers in the left menu, then API keys.
          </li>
          <li>
            Copy the <strong>Publishable key</strong>. It starts with <code>pk_test_</code> in test
            mode, or <code>pk_live_</code> in live mode. Paste it in the Publishable key box below.
          </li>
          <li>
            Next to <strong>Secret key</strong>, click <strong>Reveal live key</strong> or{" "}
            <strong>Reveal test key</strong>. Copy the full secret key. It starts with{" "}
            <code>sk_test_</code> or <code>sk_live_</code>. Paste it in the Secret key box below.
          </li>
          <li>
            Both keys must match: either both test, or both live. Then click <strong>Connect Stripe</strong>.
            We check the keys with Stripe before saving.
          </li>
          <li>
            Keep the secret key private. Do not email it or put it on your website. After it is saved,
            we do not show it again.
          </li>
        </ol>
      </div>

      {initial?.connected ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
          Connected{initial.accountName ? ` to ${initial.accountName}` : ""}.
          {initial.mode ? ` Mode: ${initial.mode}.` : ""} Publishable key:{" "}
          {maskPublishableKey(initial.publishableKey)}. The secret key is stored securely and is not
          shown again.
        </div>
      ) : null}

      <div className="space-y-2">
        <Label htmlFor="stripe-publishable-key">Publishable key</Label>
        <Input
          id="stripe-publishable-key"
          value={publishableKey}
          onChange={(e) => setPublishableKey(e.target.value)}
          placeholder="pk_test_... or pk_live_..."
          autoComplete="off"
          spellCheck={false}
        />
        <p className="text-xs text-muted-foreground">Starts with pk_test_ or pk_live_.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="stripe-secret-key">Secret key</Label>
        <Input
          id="stripe-secret-key"
          type="password"
          value={secretKey}
          onChange={(e) => setSecretKey(e.target.value)}
          placeholder={
            initial?.hasSecretKey ? "Leave blank to keep the saved secret key" : "sk_test_... or sk_live_..."
          }
          autoComplete="off"
          spellCheck={false}
        />
        <p className="text-xs text-muted-foreground">
          Starts with sk_test_ or sk_live_. Required the first time you connect.
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => void connect()} disabled={busy}>
          {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          {initial?.connected ? "Update Stripe keys" : "Connect Stripe"}
        </Button>
        {initial?.connected ? (
          <Button type="button" variant="outline" onClick={() => void testKeys()} disabled={busy}>
            {testing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Test connection
          </Button>
        ) : null}
        {initial?.connected ? (
          <Button type="button" variant="outline" onClick={() => void disconnect()} disabled={busy}>
            {disconnecting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Disconnect
          </Button>
        ) : null}
      </div>
    </div>
  );
}
