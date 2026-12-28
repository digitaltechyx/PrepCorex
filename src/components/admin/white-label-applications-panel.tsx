"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import type {
  WhiteLabelApplicationAdmin,
  WhiteLabelApplicationPublic,
} from "@/lib/white-label-partner-types";
import type { OrganizationSetupPrefill } from "@/components/admin/organization-setup-wizard";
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

function applicationNotes(row: WhiteLabelApplicationAdmin): string {
  return [
    `Created from white-label application ${row.id}.`,
    `Legal name: ${row.legalName}`,
    `Tax ID: ${row.businessTaxId}`,
    `Address: ${[row.businessAddress, row.city, row.state, row.zipCode, row.country].filter(Boolean).join(", ")}`,
    row.website ? `Website: ${row.website}` : "",
    row.expectedMonthlyClients ? `Expected monthly clients: ${row.expectedMonthlyClients}` : "",
    row.setupNotes ? `Applicant notes: ${row.setupNotes}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function prefillFromApplication(row: WhiteLabelApplicationAdmin): OrganizationSetupPrefill {
  return {
    applicationId: row.id,
    name: row.businessName,
    notes: applicationNotes(row),
    primaryDomain: row.requestedDomain,
    brandName: row.brandName || row.businessName,
    supportEmail: row.email,
    ownerName: row.legalName,
    ownerEmail: row.loginEmail,
    ownerPassword: row.loginPassword || "",
  };
}

export function WhiteLabelApplicationsPanel({
  onCreateOrganization,
}: {
  onCreateOrganization?: (prefill: OrganizationSetupPrefill) => void;
}) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rows, setRows] = useState<WhiteLabelApplicationPublic[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WhiteLabelApplicationAdmin | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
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

  async function loadDetail(id: string): Promise<WhiteLabelApplicationAdmin> {
    if (!user) throw new Error("Sign in required.");
    const token = await user.getIdToken();
    const res = await fetch(`/api/admin/white-label-applications/${encodeURIComponent(id)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Could not load application details");
    return data.application as WhiteLabelApplicationAdmin;
  }

  async function openReview(row: WhiteLabelApplicationPublic) {
    if (openId === row.id) {
      setOpenId(null);
      setDetail(null);
      return;
    }
    setOpenId(row.id);
    setNotes(row.adminNotes || "");
    setDetail(null);
    setDetailLoading(true);
    try {
      setDetail(await loadDetail(row.id));
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Review failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setDetailLoading(false);
    }
  }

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
      if (openId === id) setDetail(await loadDetail(id));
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

  async function startCreateOrganization(id: string) {
    setBusyId(id);
    try {
      const application = await loadDetail(id);
      if (!application.loginPassword) {
        throw new Error("The submitted login password is not available for this application.");
      }
      onCreateOrganization?.(prefillFromApplication(application));
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Could not open Create organization",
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
            Review every submitted detail, including the requested login username and password, then
            create the organization. Form submit only stores the application.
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
              const review = open && detail?.id === row.id ? detail : null;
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
                        onClick={() => void openReview(row)}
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
                            onClick={() => void startCreateOrganization(row.id)}
                          >
                            {busyId === row.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                            Create organization
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="border-red-200 text-red-700"
                            disabled={busyId === row.id}
                            onClick={() => {
                              const reason = window.prompt("Enter the decline reason. This will be emailed to the applicant.");
                              if (reason == null) return;
                              const trimmed = reason.trim();
                              if (!trimmed) {
                                toast({
                                  variant: "destructive",
                                  title: "Decline reason required",
                                  description: "Enter a reason before declining this application.",
                                });
                                return;
                              }
                              void patch(row.id, {
                                status: "declined",
                                declineReason: trimmed,
                                adminNotes: notes,
                              });
                            }}
                          >
                            Decline
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </div>
                  {open ? (
                    <div className="mt-4 grid gap-3 text-sm md:grid-cols-2">
                      {detailLoading || !review ? (
                        <p className="md:col-span-2 text-muted-foreground">Loading full application…</p>
                      ) : (
                        <>
                          <p><strong>Legal name:</strong> {review.legalName}</p>
                          <p><strong>Email:</strong> {review.email}</p>
                          <p><strong>Tax ID:</strong> {review.businessTaxId}</p>
                          <p><strong>Phone:</strong> {review.contactNumber}</p>
                          <p className="md:col-span-2"><strong>Address:</strong> {review.businessAddress}</p>
                          <p><strong>City:</strong> {review.city || "—"}</p>
                          <p><strong>State or province:</strong> {review.state || "—"}</p>
                          <p><strong>Country:</strong> {review.country || "—"}</p>
                          <p><strong>ZIP / postal code:</strong> {review.zipCode || "—"}</p>
                          <p><strong>Website:</strong> {review.website || "—"}</p>
                          <p><strong>Expected monthly clients:</strong> {review.expectedMonthlyClients || "—"}</p>
                          <p><strong>Brand:</strong> {review.brandName || "—"}</p>
                          <p><strong>Requested domain:</strong> {review.requestedDomain || "—"}</p>
                          <p><strong>Login username:</strong> {review.loginEmail || "—"}</p>
                          <p>
                            <strong>Login password:</strong>{" "}
                            {review.loginPassword || "Not stored for this application"}
                          </p>
                          <p><strong>Signed by:</strong> {review.signatureName}</p>
                          <p><strong>Submitted:</strong> {review.submittedAt ? new Date(review.submittedAt).toLocaleString() : "—"}</p>
                          <p className="md:col-span-2">
                            <strong>Accepted:</strong>{" "}
                            {review.acceptedDocuments.map((doc) => `${doc.title} v${doc.version}`).join(" · ")}
                          </p>
                          {review.setupNotes ? <p className="md:col-span-2"><strong>Notes:</strong> {review.setupNotes}</p> : null}
                          {review.organizationId ? (
                            <p className="md:col-span-2"><strong>Organization:</strong> {review.organizationId}</p>
                          ) : null}
                        </>
                      )}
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
