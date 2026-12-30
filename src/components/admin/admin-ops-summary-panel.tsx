"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ClipboardList,
  Inbox,
  Loader2,
  Package,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  completeAdminOpsSummaryTypes,
  type AdminOpsSummaryDoc,
  type AdminOpsSummaryInvoiceRow,
  type AdminOpsSummaryTypeRow,
} from "@/lib/admin-ops-summary-types";

type SummaryResponse = {
  summaries: AdminOpsSummaryDoc[];
  lastSeenSlotId: string | null;
  firstOpened: boolean;
  unseen: boolean;
  latestSlotId: string | null;
};

const TYPE_TONE: Record<string, string> = {
  inbound: "bg-emerald-50 text-emerald-800 border-emerald-100",
  outbound: "bg-sky-50 text-sky-800 border-sky-100",
  return: "bg-amber-50 text-amber-800 border-amber-100",
  dispose: "bg-rose-50 text-rose-800 border-rose-100",
  delete: "bg-fuchsia-50 text-fuchsia-800 border-fuchsia-100",
  quarantine: "bg-yellow-50 text-yellow-800 border-yellow-100",
  label_refund: "bg-violet-50 text-violet-800 border-violet-100",
  label_wallet: "bg-indigo-50 text-indigo-800 border-indigo-100",
  label_api_fee: "bg-slate-50 text-slate-800 border-slate-200",
  shopify: "bg-lime-50 text-lime-900 border-lime-100",
  ebay: "bg-blue-50 text-blue-900 border-blue-100",
  amazon: "bg-orange-50 text-orange-900 border-orange-100",
  shipstation: "bg-cyan-50 text-cyan-900 border-cyan-100",
  veeqo: "bg-teal-50 text-teal-900 border-teal-100",
  woocommerce: "bg-purple-50 text-purple-900 border-purple-100",
  etsy: "bg-rose-50 text-rose-900 border-rose-100",
  document: "bg-stone-50 text-stone-800 border-stone-200",
};

function invoiceReasonLabel(reason: AdminOpsSummaryInvoiceRow["reason"]) {
  if (reason === "due") return "Due in this window";
  if (reason === "unpaid_2_months") return "Unpaid for 2 months";
  return "Unpaid";
}

function groupByDay(summaries: AdminOpsSummaryDoc[]) {
  const days: Array<{ dayKey: string; dayLabel: string; items: AdminOpsSummaryDoc[] }> = [];
  for (const summary of summaries) {
    const last = days[days.length - 1];
    if (last && last.dayKey === summary.dayKey) {
      last.items.push(summary);
    } else {
      days.push({ dayKey: summary.dayKey, dayLabel: summary.dayLabel, items: [summary] });
    }
  }
  return days;
}

function TypeBlock({ type }: { type: AdminOpsSummaryTypeRow }) {
  return (
    <div className={cn("rounded-xl border p-3", TYPE_TONE[type.key] || "bg-slate-50 text-slate-800 border-slate-200")}>
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold">{type.label}</p>
        <span className="rounded-full bg-white/80 px-2 py-0.5 text-xs font-semibold">{type.count}</span>
      </div>
      {type.count === 0 ? (
        <p className="mt-2 text-sm opacity-80">No {type.label.toLowerCase()} in this window.</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {type.clients.map((client) => (
            <li
              key={`${client.userId}:${client.accountName || ""}`}
              className="flex items-center justify-between gap-3 text-sm"
            >
              <span className="flex min-w-0 items-center gap-2">
                {client.marketplace ? (
                  <span className="shrink-0 rounded-full bg-white/80 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                    {client.marketplace}
                  </span>
                ) : null}
                <span className="truncate">
                  {client.name}
                  {client.accountName ? ` · ${client.accountName}` : ""}
                </span>
              </span>
              <span className="shrink-0 font-medium">{client.count}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function AdminOpsSummaryPanel() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summaries, setSummaries] = useState<AdminOpsSummaryDoc[]>([]);
  const [unseen, setUnseen] = useState(false);
  const [latestSlotId, setLatestSlotId] = useState<string | null>(null);

  const days = useMemo(() => groupByDay(summaries), [summaries]);

  const authFetch = useCallback(
    async (path: string, init?: RequestInit) => {
      if (!user) throw new Error("Not signed in");
      const token = await user.getIdToken();
      const res = await fetch(path, {
        ...init,
        headers: {
          ...(init?.headers || {}),
          Authorization: `Bearer ${token}`,
          ...(init?.body ? { "Content-Type": "application/json" } : {}),
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(typeof data.error === "string" ? data.error : "Request failed");
      }
      return data;
    },
    [user]
  );

  const markSeen = useCallback(
    async (slotId: string | null) => {
      if (!user) return;
      try {
        await authFetch("/api/admin/ops-summaries", {
          method: "PATCH",
          body: JSON.stringify({ lastSeenSlotId: slotId, markOpened: true }),
        });
        setUnseen(false);
      } catch {
        /* keep UI usable even if seen-state fails */
      }
    },
    [authFetch, user]
  );

  const load = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const data = (await authFetch("/api/admin/ops-summaries")) as SummaryResponse;
      setSummaries(Array.isArray(data.summaries) ? data.summaries : []);
      setUnseen(Boolean(data.unseen));
      setLatestSlotId(data.latestSlotId);
      if (!data.firstOpened || data.unseen) {
        setOpen(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load summaries");
    } finally {
      setLoading(false);
    }
  }, [authFetch, user]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (open) void markSeen(latestSlotId);
  }, [open, latestSlotId, markSeen]);

  const closePanel = () => {
    setOpen(false);
    void markSeen(latestSlotId);
  };

  const clearLog = async () => {
    if (!window.confirm("Clear the full work summary log? This cannot be undone.")) return;
    setClearing(true);
    try {
      await authFetch("/api/admin/ops-summaries", { method: "DELETE" });
      setSummaries([]);
      setUnseen(false);
      setLatestSlotId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not clear summaries");
    } finally {
      setClearing(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="fixed right-0 top-1/2 z-40 flex -translate-y-1/2 items-center gap-2 rounded-l-xl border border-r-0 border-slate-200 bg-white px-2.5 py-3 text-slate-700 shadow-lg transition hover:bg-slate-50"
        aria-label="Open work summary"
      >
        <ClipboardList className="h-4 w-4" />
        <span className="hidden text-xs font-semibold sm:inline [writing-mode:vertical-rl] rotate-180">
          Summary
        </span>
        {unseen ? <span className="absolute -left-1 top-2 h-2.5 w-2.5 rounded-full bg-rose-500" /> : null}
      </button>

      {open ? (
        <div className="fixed inset-0 z-50">
          <button
            type="button"
            className="absolute inset-0 bg-slate-900/30 backdrop-blur-[1px]"
            aria-label="Close work summary"
            onClick={closePanel}
          />
          <aside className="absolute inset-y-0 right-0 flex w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-400">
                  Admin briefing
                </p>
                <h2 className="text-lg font-semibold text-slate-900">Work summary</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Requests, invoices, and emails at 6:00 AM, 12:00 PM, and 4:00 PM
                </p>
              </div>
              <Button type="button" variant="ghost" size="icon" onClick={closePanel} aria-label="Close">
                <X className="h-4 w-4" />
              </Button>
            </div>

            <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-5 py-2.5">
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <Inbox className="h-3.5 w-3.5" />
                Full log
              </div>
              <div className="flex items-center gap-1">
                <Button type="button" variant="ghost" size="sm" onClick={() => void load()} disabled={loading}>
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                  Refresh
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-rose-600 hover:text-rose-700"
                  onClick={() => void clearLog()}
                  disabled={clearing || summaries.length === 0}
                >
                  {clearing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  Clear
                </Button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
              {error ? (
                <p className="rounded-lg border border-rose-100 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>
              ) : null}

              {loading && summaries.length === 0 ? (
                <div className="flex items-center justify-center py-16 text-slate-500">
                  <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                  Loading summaries…
                </div>
              ) : null}

              {!loading && summaries.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50 px-4 py-10 text-center">
                  <Package className="mx-auto h-8 w-8 text-slate-400" />
                  <p className="mt-3 text-sm font-medium text-slate-800">No summaries yet</p>
                  <p className="mt-1 text-xs text-slate-500">
                    The next briefing appears at 6:00 AM, 12:00 PM, or 4:00 PM.
                  </p>
                </div>
              ) : null}

              <div className="space-y-6">
                {days.map((day) => (
                  <section key={day.dayKey} className="space-y-3">
                    <div className="sticky top-0 z-10 -mx-1 bg-white/95 px-1 py-1 backdrop-blur">
                      <h3 className="text-sm font-semibold text-slate-900">{day.dayLabel}</h3>
                    </div>
                    {day.items.map((summary) => (
                      <article
                        key={summary.slotId}
                        className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4 shadow-sm"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="text-sm font-semibold text-slate-900">{summary.slotLabel}</p>
                            <p className="text-xs text-slate-500">{summary.windowLabel}</p>
                          </div>
                          <span className="rounded-full bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 shadow-sm">
                            {summary.totalRequests} new
                          </span>
                        </div>
                        <div className="mt-3 space-y-2">
                          {completeAdminOpsSummaryTypes(summary.types).map((type) => (
                            <TypeBlock key={type.key} type={type} />
                          ))}
                        </div>
                        <div className="mt-3 rounded-xl border border-indigo-100 bg-indigo-50 p-3 text-indigo-950">
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-sm font-semibold">Invoices</p>
                            <span className="rounded-full bg-white/80 px-2 py-0.5 text-xs font-semibold">
                              {(summary.invoices || []).length}
                            </span>
                          </div>
                          {(summary.invoices || []).length === 0 ? (
                            <p className="mt-2 text-sm text-indigo-800/80">No invoices to report in this window.</p>
                          ) : (
                            <ul className="mt-2 space-y-2">
                              {(summary.invoices || []).map((invoice) => (
                                <li key={invoice.id} className="text-sm">
                                  <div className="flex items-start justify-between gap-3">
                                    <span className="min-w-0">
                                      <span className="block truncate font-medium">
                                        {invoice.clientName} · {invoice.invoiceNumber}
                                      </span>
                                      <span className="block text-xs text-indigo-800/80">
                                        {invoiceReasonLabel(invoice.reason)}
                                        {invoice.dueDate ? ` · due ${invoice.dueDate}` : ""}
                                      </span>
                                    </span>
                                    <span className="shrink-0 font-medium">
                                      ${(Number(invoice.amount) || 0).toFixed(2)}
                                    </span>
                                  </div>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                        <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3 text-slate-800">
                          <div className="flex items-center justify-between gap-3">
                            <p className="text-sm font-semibold">Emails</p>
                            <span className="rounded-full bg-slate-50 px-2 py-0.5 text-xs font-semibold">
                              {(summary.emails || []).length}
                            </span>
                          </div>
                          {summary.emailFetchError ? (
                            <p className="mt-2 text-sm text-rose-700">{summary.emailFetchError}</p>
                          ) : (summary.emails || []).length === 0 ? (
                            <p className="mt-2 text-sm text-slate-500">No emails in this window.</p>
                          ) : (
                            <ul className="mt-2 space-y-2">
                              {(summary.emails || []).map((email, index) => (
                                <li key={`${email.atMs}:${index}`} className="text-sm">
                                  <p className="truncate font-medium">{email.name}</p>
                                  <p className="truncate text-xs text-slate-500">{email.subject}</p>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </article>
                    ))}
                  </section>
                ))}
              </div>
            </div>
          </aside>
        </div>
      ) : null}
    </>
  );
}
