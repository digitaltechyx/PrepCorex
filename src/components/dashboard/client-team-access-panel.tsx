"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Loader2, Trash2, UserPlus } from "lucide-react";
import type { UserFeature } from "@/types";

type FeatureOption = { feature: UserFeature; label: string };
type DelegateRow = {
  uid: string;
  name: string;
  email: string;
  phone: string;
  status: string;
  features: string[];
};

export function ClientTeamAccessPanel({
  ownerUid,
  title = "Team access",
  description = "Create a separate login for someone who should work in this client account.",
  allowCreate = true,
}: {
  ownerUid?: string;
  title?: string;
  description?: string;
  allowCreate?: boolean;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [featureOptions, setFeatureOptions] = useState<FeatureOption[]>([]);
  const [delegates, setDelegates] = useState<DelegateRow[]>([]);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [selected, setSelected] = useState<UserFeature[]>([]);
  const [editingUid, setEditingUid] = useState<string | null>(null);
  const [editFeatures, setEditFeatures] = useState<UserFeature[]>([]);
  const [editPassword, setEditPassword] = useState("");

  const resolvedOwnerUid = ownerUid || user?.uid || "";

  const authHeader = useCallback(async () => {
    if (!user) throw new Error("Please sign in again.");
    const token = await user.getIdToken();
    return { Authorization: `Bearer ${token}` };
  }, [user]);

  const load = useCallback(async () => {
    if (!user || !resolvedOwnerUid) return;
    setLoading(true);
    try {
      const headers = await authHeader();
      const query = `ownerUid=${encodeURIComponent(resolvedOwnerUid)}`;
      const [listRes, grantRes] = await Promise.all([
        fetch(`/api/client-delegates?${query}`, { headers }),
        fetch(`/api/client-delegates/grantable?${query}`, { headers }),
      ]);
      const listJson = await listRes.json().catch(() => ({}));
      const grantJson = await grantRes.json().catch(() => ({}));
      if (!listRes.ok) throw new Error(listJson.error || "Failed to load team access.");
      if (!grantRes.ok) throw new Error(grantJson.error || "Failed to load grantable features.");
      setDelegates(Array.isArray(listJson.delegates) ? listJson.delegates : []);
      setFeatureOptions(Array.isArray(grantJson.features) ? grantJson.features : []);
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Could not load team access",
        description: error instanceof Error ? error.message : "Please try again.",
      });
    } finally {
      setLoading(false);
    }
  }, [authHeader, resolvedOwnerUid, toast, user]);

  useEffect(() => {
    void load();
  }, [load]);

  const allSelected = useMemo(
    () => featureOptions.length > 0 && selected.length === featureOptions.length,
    [featureOptions, selected]
  );

  const toggleFeature = (feature: UserFeature, list: UserFeature[], setter: (next: UserFeature[]) => void) => {
    setter(list.includes(feature) ? list.filter((item) => item !== feature) : [...list, feature]);
  };

  const handleCreate = async () => {
    setSaving(true);
    try {
      const headers = await authHeader();
      const res = await fetch("/api/client-delegates", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          ownerUid: resolvedOwnerUid,
          name,
          email,
          phone,
          password,
          features: selected,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to create login.");
      toast({ title: "Team login created", description: `${email} can now sign in with the password you set.` });
      setName("");
      setEmail("");
      setPhone("");
      setPassword("");
      setSelected([]);
      await load();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Create failed",
        description: error instanceof Error ? error.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async (uid: string) => {
    setSaving(true);
    try {
      const headers = await authHeader();
      const res = await fetch(`/api/client-delegates/${encodeURIComponent(uid)}`, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          ownerUid: resolvedOwnerUid,
          features: editFeatures,
          password: editPassword || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to update login.");
      toast({ title: "Team login updated" });
      setEditingUid(null);
      setEditPassword("");
      await load();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Update failed",
        description: error instanceof Error ? error.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  };

  const handleRevoke = async (uid: string, label: string) => {
    if (!window.confirm(`Revoke access for ${label}? They will no longer be able to sign in.`)) return;
    setSaving(true);
    try {
      const headers = await authHeader();
      const res = await fetch(
        `/api/client-delegates/${encodeURIComponent(uid)}?ownerUid=${encodeURIComponent(resolvedOwnerUid)}`,
        { method: "DELETE", headers }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to revoke access.");
      toast({ title: "Access revoked" });
      await load();
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Revoke failed",
        description: error instanceof Error ? error.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading team access…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <UserPlus className="h-5 w-5" />
            {title}
          </CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {allowCreate ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="delegate-name">Name</Label>
                  <Input id="delegate-name" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="delegate-email">Login email</Label>
                  <Input id="delegate-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="delegate-phone">Phone</Label>
                  <Input id="delegate-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="delegate-password">Password</Label>
                  <Input
                    id="delegate-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label>Features this person can use</Label>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setSelected(allSelected ? [] : featureOptions.map((row) => row.feature))
                    }
                  >
                    {allSelected ? "Clear all" : "Select all available"}
                  </Button>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {featureOptions.map((row) => (
                    <label key={row.feature} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={selected.includes(row.feature)}
                        onCheckedChange={() => toggleFeature(row.feature, selected, setSelected)}
                      />
                      {row.label}
                    </label>
                  ))}
                </div>
              </div>
              <Button type="button" onClick={() => void handleCreate()} disabled={saving}>
                {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                Create login
              </Button>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              Team access is off for this client. Enable <strong>Team access</strong> in Roles &amp; Features to create new logins.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Current team logins</CardTitle>
          <CardDescription>Edit features or revoke access at any time.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {delegates.length === 0 ? (
            <p className="text-sm text-muted-foreground">No team logins yet.</p>
          ) : (
            delegates.map((row) => (
              <div key={row.uid} className="rounded-lg border p-3 space-y-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="font-medium">{row.name || row.email}</div>
                    <div className="text-sm text-muted-foreground">{row.email}</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {row.features.map((feature) => (
                        <Badge key={feature} variant="outline">
                          {featureOptions.find((opt) => opt.feature === feature)?.label || feature}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setEditingUid(row.uid);
                        setEditFeatures(row.features as UserFeature[]);
                        setEditPassword("");
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      onClick={() => void handleRevoke(row.uid, row.name || row.email)}
                    >
                      <Trash2 className="mr-1 h-4 w-4" />
                      Revoke
                    </Button>
                  </div>
                </div>
                {editingUid === row.uid ? (
                  <div className="space-y-3 border-t pt-3">
                    <div className="grid gap-2 sm:grid-cols-2">
                      {featureOptions.map((opt) => (
                        <label key={opt.feature} className="flex items-center gap-2 text-sm">
                          <Checkbox
                            checked={editFeatures.includes(opt.feature)}
                            onCheckedChange={() =>
                              toggleFeature(opt.feature, editFeatures, setEditFeatures)
                            }
                          />
                          {opt.label}
                        </label>
                      ))}
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={`edit-password-${row.uid}`}>New password (optional)</Label>
                      <Input
                        id={`edit-password-${row.uid}`}
                        type="password"
                        value={editPassword}
                        onChange={(e) => setEditPassword(e.target.value)}
                      />
                    </div>
                    <div className="flex gap-2">
                      <Button type="button" size="sm" disabled={saving} onClick={() => void handleSaveEdit(row.uid)}>
                        Save
                      </Button>
                      <Button type="button" size="sm" variant="outline" onClick={() => setEditingUid(null)}>
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
