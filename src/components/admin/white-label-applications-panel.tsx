"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import type { WhiteLabelApplicationPublic } from "@/lib/white-label-partner-types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { Loader2, RefreshCw } from "lucide-react";

function statusClass(status: WhiteLabelApplicationPublic["status"]) {
  if (status === "setup_created") return "bg-emerald-100 text-emerald-900 border-emerald-200";
  if (status === "declined") return "bg-red-100 text-red-900 border-red-200";
  if (status === "in_review") return "bg-sky-100 text-sky-900 border-sky-200";
  return "bg-amber-100 text-amber-900 border-amber-200";
}

export function WhiteLabelApplicationsPanel({
  onSetupCreated,
}: {
  onSetupCreated?: (organizationId: string) => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rows, setRows] = useState<WhiteLabelApplicationPublic[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [notes, setNotes] = useState("");

  const reload = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/admin/white-label-applications", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load applications");
      setRows(Array.isArray(data.applications) ? data.applications : []);
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Applications",
        description: e instanceof Error ? e.message : "Failed to load.",
      });
    } finally {
      setLoading(false);
    }
  }, [user, toast]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function patch(id: string, body: Record<string, unknown>) {
    if (!user) return;
    setBusyId(id);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/admin/white-label-applications/${encodeURIComponent(id)}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Update failed");
      await reload();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Update failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function createSetup(id: string) {
    if (!user) return;
    setBusyId(id);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/admin/white-label-applications/${encodeURIComponent(id)}/create-setup`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not create setup");
      toast({
        title: "Partner setup created",
        description: `Organization ${data.organizationId} is ready. Continue branding and domain verification in the setup wizard.`,
      });
      await reload();
      if (data.organizationId) onSetupCreated?.(String(data.organizationId));
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Setup failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <CardTitle>White-label applications</CardTitle>
          <CardDescription>
            Review submitted partner applications and signed agreements, then create the organization setup.
          </CardDescription>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={() => void reload()} disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          <span className="ml-1.5">Refresh</span>
        </Button>
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex justify-center py-10 text-muted-foreground">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : rows.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No partner applications yet.</p>
        ) : (
          <div className="space-y-3">
            {rows.map((row) => {
              const open = openId === row.id;
              return (
                <div key={row.id} className="rounded-lg border p-4">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold">{row.businessName}</p>
                        <Badge variant="outline" className={statusClass(row.status)}>
                          {row.status.replace("_", " ")}
                        </Badge>
                      </div>
                      <p className="text-sm text-muted-foreground">
                        {row.legalName} · {row.email} · {row.contactNumber}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        Domain {row.requestedDomain} · Login {row.loginEmail}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setOpenId(open ? null : row.id);
                          setNotes(row.adminNotes || "");
                        }}
                      >
                        {open ? "Hide" : "Review"}
                      </Button>
                      {row.status !== "setup_created" && row.status !== "declined" ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busyId === row.id}
                            onClick={() => void patch(row.id, { status: "in_review", adminNotes: notes })}
                          >
                            Mark in review
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={busyId === row.id}
                            onClick={() => void createSetup(row.id)}
                          >
                            {busyId === row.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                            Create setup
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="border-red-200 text-red-700"
                            disabled={busyId === row.id}
                            onClick={() =>
                              void patch(row.id, {
                                status: "declined",
                                declineReason: notes || "Declined after review",
                                adminNotes: notes,
                              })
                            }
                          >
                            Decline
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </div>
                  {open ? (
                    <div className="mt-4 grid gap-3 text-sm md:grid-cols-2">
                      <p><strong>Tax ID (EIN Number):</strong> {row.businessTaxId}</p>
                      <p><strong>Phone:</strong> {row.contactNumber}</p>
                      <p className="md:col-span-2"><strong>Address:</strong> {row.businessAddress}</p>
                      <p><strong>City:</strong> {row.city || "—"}</p>
                      <p><strong>State or province:</strong> {row.state || "—"}</p>
                      <p><strong>Country:</strong> {row.country || "—"}</p>
                      <p><strong>ZIP / postal code:</strong> {row.zipCode || "—"}</p>
                      <p><strong>Website:</strong> {row.website || "—"}</p>
                      <p><strong>Brand:</strong> {row.brandName || "—"}</p>
                      <p><strong>Signed by:</strong> {row.signatureName}</p>
                      <p><strong>Submitted:</strong> {row.submittedAt ? new Date(row.submittedAt).toLocaleString() : "—"}</p>
                      <p className="md:col-span-2">
                        <strong>Accepted:</strong>{" "}
                        {row.acceptedDocuments.map((doc) => `${doc.title} v${doc.version}`).join(" · ")}
                      </p>
                      {row.setupNotes ? <p className="md:col-span-2"><strong>Notes:</strong> {row.setupNotes}</p> : null}
                      {row.organizationId ? (
                        <p className="md:col-span-2"><strong>Organization:</strong> {row.organizationId}</p>
                      ) : null}
                      <div className="md:col-span-2 space-y-2">
                        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Internal review notes" />
                        <Button type="button" size="sm" variant="outline" onClick={() => void patch(row.id, { adminNotes: notes })}>
                          Save notes
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
