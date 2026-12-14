"use client";

import { useMemo, useState, useEffect, useRef, type ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Search, Download, CheckCircle, Clock, X, Eye, Receipt, User, Users, Plus, Trash2, Tag, Mail, AlertTriangle } from "lucide-react";
import { generateInvoicePDF } from "@/lib/invoice-generator";
import { computeInvoiceTotals, getAdminAdditionalCharges } from "@/lib/invoice-totals";
import { useToast } from "@/hooks/use-toast";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { type Invoice, type InvoiceAdditionalCharge, type UserProfile, type Commission } from "@/types";
import { db } from "@/lib/firebase";
import { collection, query, getDocs, orderBy, limit, doc, updateDoc, where, deleteField, Timestamp } from "firebase/firestore";
import type { ShippedItem } from "@/types";
import { useAuth } from "@/hooks/use-auth";
import { useCollection } from "@/hooks/use-collection";
import { createCommissionForInvoice } from "@/lib/commission-utils";
import { logAffiliateAuditEvent } from "@/lib/affiliate-audit-trail-client";
import { DollarSign } from "lucide-react";
import { Label } from "@/components/ui/label";
import { hasRole, isPartnerOrganizationOperator, isPlatformStaff } from "@/lib/permissions";
import { formatUserDisplayName } from "@/lib/format-user-display";
import { useOrganizationLabels } from "@/hooks/use-organization-labels";
import { OrganizationLabelBadge } from "@/components/admin/organization-label-badge";
import { recordDiscountTrailEntry } from "@/lib/discount-trail";
import { DiscountTrailPanel } from "@/components/invoices/discount-trail-panel";
import {
  loadDiscountTrailsForUsers,
  mergeDiscountTrailEntries,
} from "@/lib/discount-trail";
import type { DiscountTrailEntry } from "@/types";
import { getDueDateChangeFieldResets } from "@/lib/client-invoice-lifecycle";
import { addDaysToDateInput, formatDateInputForDisplay, getTodayDateInputInNJ } from "@/lib/nj-date";

/** Pending invoices issued ~2+ months ago (still unpaid). */
const STALE_PENDING_DAYS = 60;

function isOverduePendingInvoice(invoice: Invoice, todayKey = getTodayDateInputInNJ()): boolean {
  if (invoice.status !== "pending") return false;
  const due = String(invoice.dueDate || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return false;
  return due < todayKey;
}

function isStalePendingInvoice(invoice: Invoice, todayKey = getTodayDateInputInNJ()): boolean {
  if (invoice.status !== "pending") return false;
  const issued = String(invoice.date || invoice.dueDate || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issued)) return false;
  const cutoff = addDaysToDateInput(todayKey, -STALE_PENDING_DAYS);
  return issued <= cutoff;
}

type UserFilterTab = "all" | "unpaid" | "paid" | "stale-pending";
type MainTab = "invoices" | "commissions" | "discount-trail" | "email-log";

type ClientInvoiceEmailLogEntry = {
  id: string;
  to?: string;
  subject?: string;
  type?: string;
  invoiceNumber?: string;
  clientName?: string;
  userId?: string;
  invoiceId?: string;
  sentAt?: unknown;
  sentBy?: string;
};

function formatClientEmailLogType(type: string | undefined): string {
  switch (String(type || "").trim()) {
    case "created":
      return "Invoice created";
    case "reminder_penultimate":
      return "Pre-due reminder";
    case "reminder_due_day":
      return "Due-day reminder";
    case "late_fee":
      return "Late fee";
    default:
      return type ? type.replace(/_/g, " ") : "Email";
  }
}

function formatEmailLogSentAt(value: unknown): string {
  if (!value) return "—";
  try {
    if (typeof value === "object" && value !== null && "toDate" in value && typeof (value as { toDate: () => Date }).toDate === "function") {
      return (value as { toDate: () => Date }).toDate().toLocaleString();
    }
    if (typeof value === "object" && value !== null && "seconds" in value) {
      const seconds = Number((value as { seconds: number }).seconds);
      if (Number.isFinite(seconds)) return new Date(seconds * 1000).toLocaleString();
    }
    if (value instanceof Date) return value.toLocaleString();
    const parsed = new Date(String(value));
    if (!Number.isNaN(parsed.getTime())) return parsed.toLocaleString();
  } catch {
    /* ignore */
  }
  return "—";
}

interface InvoiceManagementProps {
  users: UserProfile[];
  /**
   * From URL (e.g. ?tab=pending). Maps to the user-list filter: pending → "Unpaid Users",
   * paid → "Paid Users"; also sets per-user invoice sub-tabs when a user is opened.
   */
  initialTab?: "pending" | "paid" | null;
}

function userFilterTabFromInitial(initialTab: InvoiceManagementProps["initialTab"]): UserFilterTab {
  if (initialTab === "pending") return "unpaid";
  if (initialTab === "paid") return "paid";
  return "all";
}

interface UserInvoiceSummary {
  user: UserProfile;
  pendingCount: number;
  paidCount: number;
  overdueCount: number;
  stalePendingCount: number;
  totalAmount: number;
}

/** Newest-first sort key tolerant of Timestamp / string / Date / missing `createdAt`. */
function getInvoiceSortTime(inv: any): number {
  const createdAt = inv?.createdAt;
  if (createdAt) {
    if (typeof createdAt === "string") {
      const t = new Date(createdAt).getTime();
      if (!Number.isNaN(t)) return t;
    }
    if (typeof createdAt === "object" && typeof createdAt.seconds === "number") {
      return createdAt.seconds * 1000;
    }
    if (createdAt instanceof Date) {
      return createdAt.getTime();
    }
  }
  const t2 = inv?.date ? new Date(inv.date).getTime() : 0;
  return Number.isNaN(t2) ? 0 : t2;
}

// Defensive: ensure latest invoices appear first even if createdAt is missing/mixed.
function sortInvoicesNewestFirst(list: Invoice[]): Invoice[] {
  return [...list].sort((a: any, b: any) => getInvoiceSortTime(b) - getInvoiceSortTime(a));
}

/** Rebuilds Firestore `Timestamp`s from `/api/admin/invoices` JSON (`{ __ts: [seconds, nanos] }`). */
function reviveInvoiceJson<T>(value: unknown): T {
  if (value === null || typeof value !== "object") return value as T;
  if (Array.isArray(value)) return value.map((v) => reviveInvoiceJson(v)) as T;
  const obj = value as Record<string, unknown>;
  const ts = obj.__ts;
  if (
    Array.isArray(ts) &&
    ts.length === 2 &&
    typeof ts[0] === "number" &&
    typeof ts[1] === "number"
  ) {
    return new Timestamp(ts[0], ts[1]) as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) out[k] = reviveInvoiceJson(v);
  return out as T;
}

function isFirestorePermissionDenied(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  return (
    e?.code === "permission-denied" ||
    (typeof e?.message === "string" && /missing or insufficient permissions/i.test(e.message))
  );
}

export function InvoiceManagement({ users, initialTab }: InvoiceManagementProps) {
  const { user, userProfile: adminUser } = useAuth();
  const { toast } = useToast();
  const { showOrgBadges, labelForUser } = useOrganizationLabels();
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedUser, setSelectedUser] = useState<UserProfile | null>(null);
  const [selectedUserInvoices, setSelectedUserInvoices] = useState<Invoice[]>([]);
  const [isViewDialogOpen, setIsViewDialogOpen] = useState(false);
  const [selectedInvoice, setSelectedInvoice] = useState<Invoice | null>(null);
  const [dueDateEdit, setDueDateEdit] = useState("");
  const [savingDueDate, setSavingDueDate] = useState(false);
  const [isDetailDialogOpen, setIsDetailDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [userInvoices, setUserInvoices] = useState<Record<string, Invoice[]>>({});
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [usersPage, setUsersPage] = useState(1);
  const [userFilterTab, setUserFilterTab] = useState<UserFilterTab>(() =>
    userFilterTabFromInitial(initialTab)
  );
  const [activeTab, setActiveTab] = useState<"pending" | "paid">(
    initialTab === "pending" || initialTab === "paid" ? initialTab : "pending"
  );

  useEffect(() => {
    if (initialTab === "pending" || initialTab === "paid") {
      setActiveTab(initialTab);
      setUserFilterTab(userFilterTabFromInitial(initialTab));
      setUsersPage(1);
    }
  }, [initialTab]);
  const [currentPage, setCurrentPage] = useState(1);
  const [mainTab, setMainTab] = useState<MainTab>("invoices");
  const [emailLogSearch, setEmailLogSearch] = useState("");
  const [commissionTab, setCommissionTab] = useState<"pending" | "paid">("pending");
  const [commissions, setCommissions] = useState<Commission[]>([]);
  const [commissionsLoading, setCommissionsLoading] = useState(false);
  const [commissionPage, setCommissionPage] = useState(1);
  const itemsPerPage = 12;

  // Load email logs only while the Email log tab is open (avoids idle Firestore listeners).
  const emailLogsQuery = useMemo(
    () => query(collection(db, "client_invoice_email_logs"), orderBy("sentAt", "desc"), limit(300)),
    []
  );
  const { data: emailLogs, loading: emailLogsLoading } = useCollection<ClientInvoiceEmailLogEntry>(
    mainTab === "email-log" ? "client_invoice_email_logs" : "",
    emailLogsQuery
  );

  // Manual test generation for storage invoices (admin review)
  const [isStorageTestDialogOpen, setIsStorageTestDialogOpen] = useState(false);
  const [storageTestUserId, setStorageTestUserId] = useState<string>("");
  const [storageTestMonth, setStorageTestMonth] = useState<string>(new Date().toISOString().slice(0, 7)); // YYYY-MM
  const [isGeneratingStorageTest, setIsGeneratingStorageTest] = useState(false);

  // Discount editor (admin-only, for already generated invoices)
  const [isDiscountDialogOpen, setIsDiscountDialogOpen] = useState(false);
  const [discountInvoice, setDiscountInvoice] = useState<Invoice | null>(null);
  const [discountType, setDiscountType] = useState<"amount" | "percent">("amount");
  const [discountValue, setDiscountValue] = useState<string>("");
  const [isApplyingDiscount, setIsApplyingDiscount] = useState(false);
  const [isLateFeeDialogOpen, setIsLateFeeDialogOpen] = useState(false);
  const [lateFeeInvoice, setLateFeeInvoice] = useState<Invoice | null>(null);
  const [lateFeeAmount, setLateFeeAmount] = useState<string>("");
  const [lateFeeReason, setLateFeeReason] = useState<string>("");
  const [isApplyingLateFee, setIsApplyingLateFee] = useState(false);

  const [isAdditionalChargesDialogOpen, setIsAdditionalChargesDialogOpen] = useState(false);
  const [additionalChargesInvoice, setAdditionalChargesInvoice] = useState<Invoice | null>(null);
  const [chargesDraft, setChargesDraft] = useState<InvoiceAdditionalCharge[]>([]);
  const [newChargeName, setNewChargeName] = useState("");
  const [newChargeAmount, setNewChargeAmount] = useState("");
  const [isSavingAdditionalCharges, setIsSavingAdditionalCharges] = useState(false);
  const [discountTrailEntries, setDiscountTrailEntries] = useState<DiscountTrailEntry[]>([]);
  const [discountTrailLoading, setDiscountTrailLoading] = useState(false);
  const [discountTrailUserFilter, setDiscountTrailUserFilter] = useState("all");

  const ActionBadge = ({
    label,
    onClick,
    icon,
    className,
    tooltip,
  }: {
    label: string;
    onClick: () => void;
    icon?: ReactNode;
    className?: string;
    tooltip: string;
  }) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge
          role="button"
          tabIndex={0}
          className={`cursor-pointer select-none border bg-background text-foreground hover:bg-muted ${className || ""}`}
          onClick={(e) => {
            // Nested dialog actions must not bubble into the parent invoices dialog.
            e.preventDefault();
            e.stopPropagation();
            onClick();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              e.stopPropagation();
              onClick();
            }
          }}
        >
          {icon}
          {label}
        </Badge>
      </TooltipTrigger>
      <TooltipContent>
        <p>{tooltip}</p>
      </TooltipContent>
    </Tooltip>
  );

  // Synchronous lock so parent onOpenChange(false) cannot race ahead of child open state.
  const childInvoiceDialogLockRef = useRef(false);
  const childInvoiceDialogOpen =
    isAdditionalChargesDialogOpen ||
    isDiscountDialogOpen ||
    isLateFeeDialogOpen ||
    isViewDialogOpen;

  const lockChildInvoiceDialog = () => {
    childInvoiceDialogLockRef.current = true;
  };

  const unlockChildInvoiceDialog = () => {
    childInvoiceDialogLockRef.current = false;
  };
  
  // White-label partner operators: if the browser's Firestore rules reject a same-org read,
  // fall back to one Admin SDK call (/api/admin/invoices). Once that happens, later reloads
  // go straight to the API so we do not repeat a denied round-trip.
  const isPartnerOperator =
    isPartnerOrganizationOperator(adminUser) && !isPlatformStaff(adminUser);
  const preferInvoiceApiRef = useRef(false);

  const loadInvoicesForUserDirect = async (u: UserProfile) => {
    const invoicesQuery = query(
      collection(db, `users/${u.uid}/invoices`),
      orderBy("createdAt", "desc")
    );
    const snapshot = await getDocs(invoicesQuery);

    const loaded = snapshot.docs.map((invoiceDoc) => ({
      ...(invoiceDoc.data() as Invoice),
      id: invoiceDoc.id,
      // Ensure owner ID is always present for actions like mark-as-paid.
      userId: (invoiceDoc.data() as any)?.userId || u.uid,
    }));

    return [u.uid, sortInvoicesNewestFirst(loaded)] as const;
  };

  const loadInvoicesViaApi = async (): Promise<Record<string, Invoice[]>> => {
    const token = user ? await user.getIdToken() : "";
    if (!token) throw new Error("Please re-login and try again.");
    const res = await fetch("/api/admin/invoices", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const payload = await res.json().catch(() => ({} as any));
    if (!res.ok) throw new Error(payload?.error || "Failed to load invoices.");
    const byUser = (payload?.invoicesByUser ?? {}) as Record<string, unknown[]>;
    const out: Record<string, Invoice[]> = {};
    for (const [uid, rows] of Object.entries(byUser)) {
      out[uid] = sortInvoicesNewestFirst(reviveInvoiceJson<Invoice[]>(rows));
    }
    return out;
  };

  // Load all invoices from all users
  const loadInvoices = async () => {
    setLoading(true);
    try {
      const invoicesMap: Record<string, Invoice[]> = {};
      let failures: { uid: string; error: unknown }[] = [];

      if (isPartnerOperator && preferInvoiceApiRef.current) {
        try {
          const viaApi = await loadInvoicesViaApi();
          for (const u of users) invoicesMap[u.uid] = viaApi[u.uid] ?? [];
        } catch (apiError) {
          preferInvoiceApiRef.current = false;
          throw apiError;
        }
      } else {
        // Load all users' invoices in parallel (faster than sequential per-user fetches).
        // allSettled so one unreadable client does not blank the whole page.
        const settled = await Promise.allSettled(users.map((u) => loadInvoicesForUserDirect(u)));
        settled.forEach((result, idx) => {
          if (result.status === "fulfilled") {
            const [uid, list] = result.value;
            invoicesMap[uid] = list;
          } else {
            failures.push({ uid: users[idx].uid, error: result.reason });
          }
        });

        if (
          failures.length > 0 &&
          isPartnerOperator &&
          failures.some((f) => isFirestorePermissionDenied(f.error))
        ) {
          try {
            const viaApi = await loadInvoicesViaApi();
            preferInvoiceApiRef.current = true;
            for (const f of failures) invoicesMap[f.uid] = viaApi[f.uid] ?? [];
            failures = [];
          } catch (apiError) {
            console.warn("Invoice API fallback failed:", apiError);
          }
        }
      }

      setUserInvoices(invoicesMap);

      if (failures.length > 0) {
        const firstCode = (failures[0].error as { code?: string } | null)?.code;
        console.error("Error loading invoices:", failures[0].error);
        toast({
          variant: "destructive",
          title: "Error",
          description:
            failures.length === users.length
              ? `Failed to load invoices${firstCode ? ` (${firstCode})` : ""}.`
              : `Failed to load invoices for ${failures.length} of ${users.length} clients.`,
        });
      }
    } catch (error) {
      console.error('Error loading invoices:', error);
      toast({
        variant: "destructive",
        title: "Error",
        description: "Failed to load invoices.",
      });
    } finally {
      setLoading(false);
    }
  };

  const handleGenerateStorageTestInvoice = async () => {
    if (!storageTestUserId) {
      toast({
        variant: "destructive",
        title: "Select a user",
        description: "Please choose a user to generate a storage invoice for.",
      });
      return;
    }

    setIsGeneratingStorageTest(true);
    try {
      const idToken = user ? await user.getIdToken() : "";
      if (!idToken) throw new Error("Please re-login and try again.");

      const res = await fetch(`/api/admin/generate-storage-invoice-test`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          userId: storageTestUserId,
          month: storageTestMonth,
        }),
      });

      const payload = await res.json().catch(() => ({} as any));
      if (!res.ok) {
        throw new Error(payload?.details || payload?.error || "Failed to generate storage invoice");
      }

      toast({
        title: "CRM Storage draft created",
        description: payload?.invoiceNumber
          ? `${payload.invoiceNumber} — open CRM → Invoice Management → Storage draft to review.`
          : "Open CRM → Storage draft to review.",
      });

      setIsStorageTestDialogOpen(false);
      await loadInvoices();
    } catch (error: any) {
      console.error("Storage test invoice generation failed:", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: error?.message || "Failed to generate storage invoice.",
      });
    } finally {
      setIsGeneratingStorageTest(false);
    }
  };

  // Load all commissions
  const loadCommissions = async () => {
    setCommissionsLoading(true);
    try {
      // Check if user is admin before attempting to load
      if (!adminUser || (!hasRole(adminUser, "admin") && !hasRole(adminUser, "sub_admin"))) {
        console.warn('User is not an admin, skipping commissions load');
        setCommissions([]);
        setCommissionsLoading(false);
        return;
      }

      const commissionsQuery = query(
        collection(db, "commissions"),
        orderBy('createdAt', 'desc')
      );
      const snapshot = await getDocs(commissionsQuery);
      
      const commissionsData = snapshot.docs.map(doc => ({
        ...doc.data() as Commission,
        id: doc.id,
      }));
      
      setCommissions(commissionsData);
      console.log('Commissions loaded successfully:', commissionsData.length);
    } catch (error: any) {
      console.error('Error loading commissions:', error);
      console.error('Error code:', error?.code);
      console.error('Error message:', error?.message);
      toast({
        variant: "destructive",
        title: "Error",
        description: `Failed to load commissions: ${error?.message || 'Unknown error'}`,
      });
    } finally {
      setCommissionsLoading(false);
    }
  };

  const userNameById = useMemo(() => {
    const map: Record<string, string> = {};
    users.forEach((u) => {
      map[u.uid] = formatUserDisplayName(u, { showEmail: false });
    });
    return map;
  }, [users]);

  const refreshDiscountTrail = async () => {
    if (users.length === 0) {
      setDiscountTrailEntries([]);
      return;
    }
    setDiscountTrailLoading(true);
    try {
      const userIds = users.map((u) => u.uid);
      const stored = await loadDiscountTrailsForUsers(userIds);
      const allInvoices = Object.entries(userInvoices).flatMap(([uid, list]) =>
        list.map((inv) => ({ ...inv, userId: inv.userId || uid }))
      );
      const merged = mergeDiscountTrailEntries(stored, allInvoices, userNameById).map((e) => ({
        ...e,
        userName: e.userName || (e.userId ? userNameById[e.userId] : undefined),
      }));
      setDiscountTrailEntries(merged);
    } catch (error: any) {
      toast({
        variant: "destructive",
        title: "Error",
        description: error?.message || "Failed to load discount trail.",
      });
    } finally {
      setDiscountTrailLoading(false);
    }
  };

  useEffect(() => {
    loadInvoices();
    loadCommissions();
  }, [users]);

  useEffect(() => {
    if (mainTab !== "discount-trail") return;
    void refreshDiscountTrail();
  }, [mainTab, userInvoices, users]);

  // Keep the opened user-invoices dialog in sync after refreshes (e.g. mark as paid).
  useEffect(() => {
    if (!selectedUser) return;
    const list = userInvoices[selectedUser.uid] || [];
    setSelectedUserInvoices(list);
  }, [selectedUser, userInvoices]);

  // Calculate summary for each user
  const todayKey = getTodayDateInputInNJ();
  const userSummaries: UserInvoiceSummary[] = users.map(user => {
    const invoices = userInvoices[user.uid] || [];
    const pendingCount = invoices.filter(inv => inv.status === 'pending').length;
    const paidCount = invoices.filter(inv => inv.status === 'paid').length;
    const overdueCount = invoices.filter(inv => isOverduePendingInvoice(inv, todayKey)).length;
    const stalePendingCount = invoices.filter(inv => isStalePendingInvoice(inv, todayKey)).length;
    const totalAmount = invoices
      .filter(inv => inv.status === 'pending')
      .reduce((sum, inv) => sum + inv.grandTotal, 0);
    
    return {
      user,
      pendingCount,
      paidCount,
      overdueCount,
      stalePendingCount,
      totalAmount,
    };
  });

  const invoiceDashboardStats = useMemo(() => {
    const allInvoices = Object.values(userInvoices).flat();
    const dueAmount = userSummaries.reduce(
      (sum, s) => sum + (Number.isFinite(s.totalAmount) ? s.totalAmount : 0),
      0
    );
    const overdueInvoices = allInvoices.filter((inv) => isOverduePendingInvoice(inv, todayKey)).length;
    const stalePendingInvoices = allInvoices.filter((inv) => isStalePendingInvoice(inv, todayKey)).length;
    const todaysRevenue = allInvoices
      .filter((inv) => inv.status === "paid" && String(inv.date || "").slice(0, 10) === todayKey)
      .reduce((sum, inv) => sum + (Number(inv.grandTotal) || 0), 0);
    return {
      dueAmount,
      overdueInvoices,
      stalePendingInvoices,
      todaysRevenue,
    };
  }, [userSummaries, userInvoices, todayKey]);

  const filteredEmailLogs = useMemo(() => {
    const list = emailLogs ?? [];
    const q = emailLogSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (log) =>
        (log.to ?? "").toLowerCase().includes(q) ||
        (log.clientName ?? "").toLowerCase().includes(q) ||
        (log.invoiceNumber ?? "").toLowerCase().includes(q) ||
        (log.subject ?? "").toLowerCase().includes(q) ||
        (log.type ?? "").toLowerCase().includes(q)
    );
  }, [emailLogs, emailLogSearch]);

  const emailLogsByRecipient = useMemo(() => {
    const map = new Map<string, { count: number; logs: ClientInvoiceEmailLogEntry[] }>();
    filteredEmailLogs.forEach((log) => {
      const to = log.to || "—";
      const existing = map.get(to);
      if (existing) {
        existing.count += 1;
        existing.logs.push(log);
      } else {
        map.set(to, { count: 1, logs: [log] });
      }
    });
    return Array.from(map.entries()).map(([to, data]) => ({ to, ...data }));
  }, [filteredEmailLogs]);

  // Filter users based on search and invoice status, pin admin first, then sort A-Z
  const filteredUsers = (() => {
    const filtered = userSummaries.filter(({ user, pendingCount, paidCount, stalePendingCount }) => {
      // Search filter
      const matchesSearch = 
        user.name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        user.email?.toLowerCase().includes(searchTerm.toLowerCase());
      
      if (!matchesSearch) return false;
      
      // Invoice status filter
      if (userFilterTab === "unpaid") {
        return pendingCount > 0; // Users with unpaid (pending) invoices
      } else if (userFilterTab === "paid") {
        // Only users whose all invoices are settled (no pending + has at least one paid invoice)
        return pendingCount === 0 && paidCount > 0;
      } else if (userFilterTab === "stale-pending") {
        return stalePendingCount > 0;
      }
      
      return true; // "all" - show all users
    });
    
    // Separate admin and other users
    const admin = filtered.find(({ user }) => user.uid === adminUser?.uid);
    const others = filtered.filter(({ user }) => user.uid !== adminUser?.uid);
    
    // Sort others A-Z by user name
    const sortedOthers = others.sort((a, b) => {
      const nameA = (a.user.name || '').toLowerCase();
      const nameB = (b.user.name || '').toLowerCase();
      return nameA.localeCompare(nameB);
    });
    
    // Pin admin first, then others
    return admin ? [admin, ...sortedOthers] : sortedOthers;
  })();

  // Reset users page when filter or search changes
  useEffect(() => {
    setUsersPage(1);
  }, [searchTerm, userFilterTab]);

  const handleViewUserInvoices = async (user: UserProfile) => {
    setSelectedUser(user);
    // Always show latest first
    const list = userInvoices[user.uid] || [];
    const getInvoiceSortTime = (inv: any) => {
      const createdAt = inv?.createdAt;
      if (createdAt) {
        if (typeof createdAt === "string") {
          const t = new Date(createdAt).getTime();
          if (!Number.isNaN(t)) return t;
        }
        if (typeof createdAt === "object" && typeof createdAt.seconds === "number") {
          return createdAt.seconds * 1000;
        }
        if (createdAt instanceof Date) {
          return createdAt.getTime();
        }
      }
      const t2 = inv?.date ? new Date(inv.date).getTime() : 0;
      return Number.isNaN(t2) ? 0 : t2;
    };
    setSelectedUserInvoices([...list].sort((a: any, b: any) => getInvoiceSortTime(b) - getInvoiceSortTime(a)));
    setIsDetailDialogOpen(true);
    // Reset date filters and tab when opening a new user's invoices
    setStartDate("");
    setEndDate("");
    setActiveTab("pending");
    setCurrentPage(1);
  };

  // Filter invoices based on date range
  const getFilteredInvoices = (invoices: Invoice[]) => {
    if (!startDate && !endDate) return invoices;
    
    return invoices.filter(invoice => {
      const invoiceDate = new Date(invoice.date);
      const start = startDate ? new Date(startDate) : null;
      const end = endDate ? new Date(endDate) : null;
      
      if (start && end) {
        return invoiceDate >= start && invoiceDate <= end;
      } else if (start) {
        return invoiceDate >= start;
      } else if (end) {
        return invoiceDate <= end;
      }
      return true;
    }).sort((a: any, b: any) => {
      // Keep newest first after filtering
      const getInvoiceSortTime = (inv: any) => {
        const createdAt = inv?.createdAt;
        if (createdAt) {
          if (typeof createdAt === "string") {
            const t = new Date(createdAt).getTime();
            if (!Number.isNaN(t)) return t;
          }
          if (typeof createdAt === "object" && typeof createdAt.seconds === "number") {
            return createdAt.seconds * 1000;
          }
          if (createdAt instanceof Date) {
            return createdAt.getTime();
          }
        }
        const t2 = inv?.date ? new Date(inv.date).getTime() : 0;
        return Number.isNaN(t2) ? 0 : t2;
      };
      return getInvoiceSortTime(b) - getInvoiceSortTime(a);
    });
  };

  const filteredPendingInvoices = getFilteredInvoices(
    selectedUserInvoices.filter((inv) => {
      if (inv.status !== "pending") return false;
      // When browsing via the 2+ months card, only show those stale pending invoices.
      if (userFilterTab === "stale-pending") return isStalePendingInvoice(inv, todayKey);
      return true;
    })
  );
  const filteredPaidInvoices = getFilteredInvoices(selectedUserInvoices.filter(inv => inv.status === 'paid'));

  // Get current tab invoices
  const getCurrentTabInvoices = () => {
    return activeTab === "pending" ? filteredPendingInvoices : filteredPaidInvoices;
  };

  const currentTabInvoices = getCurrentTabInvoices();

  // Pagination for users list
  const totalUsersPages = Math.ceil(filteredUsers.length / itemsPerPage);
  const usersStartIndex = (usersPage - 1) * itemsPerPage;
  const usersEndIndex = usersStartIndex + itemsPerPage;
  const paginatedUsers = filteredUsers.slice(usersStartIndex, usersEndIndex);

  // Pagination for invoices
  const totalPages = Math.ceil(currentTabInvoices.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = startIndex + itemsPerPage;
  const paginatedInvoices = currentTabInvoices.slice(startIndex, endIndex);

  // Reset to page 1 when tab changes
  const handleTabChange = (value: string) => {
    setActiveTab(value as "pending" | "paid");
    setCurrentPage(1);
  };

  // Reset pagination when date filters change
  useEffect(() => {
    setCurrentPage(1);
  }, [startDate, endDate]);

  const handleViewInvoice = (invoice: Invoice) => {
    lockChildInvoiceDialog();
    setSelectedInvoice(invoice);
    setDueDateEdit(String(invoice.dueDate || "").trim());
    setIsViewDialogOpen(true);
  };

  const handleSaveDueDate = async () => {
    if (!selectedInvoice) return;

    const ownerUserId = selectedInvoice.userId || selectedUser?.uid;
    const invoiceDocId = selectedInvoice.id;
    if (!ownerUserId || !invoiceDocId) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Missing invoice owner or invoice id.",
      });
      return;
    }

    const newDueDate = dueDateEdit.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(newDueDate)) {
      toast({
        variant: "destructive",
        title: "Invalid date",
        description: "Please use YYYY-MM-DD format.",
      });
      return;
    }

    const resets = getDueDateChangeFieldResets(selectedInvoice, newDueDate);
    const updates: Record<string, unknown> = { dueDate: newDueDate };
    if (resets.resetPenultimate) updates.reminderPenultimateEmailSentAt = deleteField();
    if (resets.resetDueDay) updates.reminderDueDayEmailSentAt = deleteField();
    if (resets.resetLateFeeEmail) updates.lateFeeEmailSentAt = deleteField();

    setSavingDueDate(true);
    try {
      await updateDoc(doc(db, `users/${ownerUserId}/invoices/${invoiceDocId}`), updates);

      const updatedInvoice = { ...selectedInvoice, dueDate: newDueDate };
      setSelectedInvoice(updatedInvoice);
      setUserInvoices((prev) => {
        const next = { ...prev };
        const list = next[ownerUserId];
        if (Array.isArray(list)) {
          next[ownerUserId] = list.map((inv) =>
            inv.id === invoiceDocId ? { ...inv, dueDate: newDueDate } : inv
          );
        }
        return next;
      });
      if (selectedUser?.uid === ownerUserId) {
        setSelectedUserInvoices((prev) =>
          prev.map((inv) => (inv.id === invoiceDocId ? { ...inv, dueDate: newDueDate } : inv))
        );
      }

      toast({
        title: "Due date updated",
        description: resets.resetPenultimate || resets.resetDueDay
          ? `Reminders will follow the new due date (${formatDateInputForDisplay(newDueDate)}).`
          : `Due date set to ${formatDateInputForDisplay(newDueDate)}.`,
      });
    } catch (error) {
      console.error("Error updating due date:", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: "Failed to update due date.",
      });
    } finally {
      setSavingDueDate(false);
    }
  };

  const openDiscountEditor = (invoice: Invoice) => {
    lockChildInvoiceDialog();
    setDiscountInvoice(invoice);
    const existingType = ((invoice as any).discountType as "amount" | "percent" | undefined) || "amount";
    const existingValue = (invoice as any).discountValue;
    setDiscountType(existingType);
    setDiscountValue(typeof existingValue === "number" ? String(existingValue) : "");
    setIsDiscountDialogOpen(true);
  };

  const discountPreview = useMemo(() => {
    if (!discountInvoice) {
      return computeInvoiceTotals({ items: [], subtotal: 0, grandTotal: 0 });
    }
    const valueNum = parseFloat(discountValue) || 0;
    return computeInvoiceTotals(discountInvoice, {
      discountType,
      discountValue: valueNum,
    });
  }, [discountInvoice, discountType, discountValue]);

  const additionalChargesPreview = useMemo(() => {
    if (!additionalChargesInvoice) {
      return computeInvoiceTotals({ items: [], subtotal: 0, grandTotal: 0 });
    }
    return computeInvoiceTotals(additionalChargesInvoice, {
      adminAdditionalCharges: chargesDraft,
    });
  }, [additionalChargesInvoice, chargesDraft]);

  const handleApplyDiscount = async () => {
    if (!discountInvoice) return;
    if (!discountInvoice.id) {
      toast({
        variant: "destructive",
        title: "Error",
        description: "Cannot update discount: missing invoice id.",
      });
      return;
    }

    setIsApplyingDiscount(true);
    try {
      const { grossTotal, discountAmount, grandTotal } = discountPreview;
      const valueNum = parseFloat(discountValue) || 0;

      const normalizedValue =
        discountType === "percent"
          ? Math.max(0, Math.min(100, valueNum))
          : Math.max(0, valueNum);

      await updateDoc(doc(db, `users/${discountInvoice.userId}/invoices/${discountInvoice.id}`), {
        grossTotal,
        discountType,
        discountValue: normalizedValue,
        discountAmount,
        grandTotal,
        subtotal: discountPreview.itemsSubtotal,
        updatedAt: new Date(),
      } as any);

      await recordDiscountTrailEntry({
        userId: discountInvoice.userId,
        invoiceId: discountInvoice.id,
        invoiceNumber: discountInvoice.invoiceNumber,
        discountType,
        discountValue: normalizedValue,
        discountAmount,
        grossTotal,
        grandTotalAfter: grandTotal,
        invoiceStatus: discountInvoice.status,
        appliedBy: adminUser?.uid ?? user?.uid ?? null,
        appliedByName: adminUser?.name || adminUser?.email || "Admin",
      });

      await loadInvoices();
      if (mainTab === "discount-trail") {
        await refreshDiscountTrail();
      }

      toast({
        title: "Discount Applied",
        description: `Invoice updated. New total: $${grandTotal.toFixed(2)}`,
      });

      setIsDiscountDialogOpen(false);
      setDiscountInvoice(null);
      setDiscountValue("");
    } catch (error: any) {
      console.error("Error applying discount:", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: error?.message || "Failed to apply discount.",
      });
    } finally {
      setIsApplyingDiscount(false);
    }
  };

  const openAdditionalChargesEditor = (invoice: Invoice) => {
    const userId = String(invoice.userId || selectedUser?.uid || "").trim();
    if (!userId || !invoice.id) {
      toast({
        variant: "destructive",
        title: "Cannot add charges",
        description: "Invoice owner is missing. Refresh and try again.",
      });
      return;
    }
    lockChildInvoiceDialog();
    setAdditionalChargesInvoice({ ...invoice, userId });
    setChargesDraft(getAdminAdditionalCharges(invoice));
    setNewChargeName("");
    setNewChargeAmount("");
    setIsAdditionalChargesDialogOpen(true);
  };

  const handleAddChargeToDraft = () => {
    const name = newChargeName.trim();
    const amount = parseFloat(newChargeAmount);
    if (!name) {
      toast({
        variant: "destructive",
        title: "Name required",
        description: "Enter a service name for this charge.",
      });
      return;
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      toast({
        variant: "destructive",
        title: "Invalid price",
        description: "Enter an amount greater than 0.",
      });
      return;
    }
    setChargesDraft((prev) => [
      ...prev,
      { id: crypto.randomUUID(), name, amount },
    ]);
    setNewChargeName("");
    setNewChargeAmount("");
  };

  const handleRemoveChargeFromDraft = (id: string) => {
    setChargesDraft((prev) => prev.filter((c) => c.id !== id));
  };

  const handleSaveAdditionalCharges = async () => {
    if (!additionalChargesInvoice?.id) return;
    const userId = String(additionalChargesInvoice.userId || selectedUser?.uid || "").trim();
    if (!userId) {
      toast({
        variant: "destructive",
        title: "Cannot save charges",
        description: "Invoice owner is missing. Refresh and try again.",
      });
      return;
    }
    setIsSavingAdditionalCharges(true);
    try {
      const totals = computeInvoiceTotals(additionalChargesInvoice, {
        adminAdditionalCharges: chargesDraft,
      });
      await updateDoc(
        doc(
          db,
          `users/${userId}/invoices/${additionalChargesInvoice.id}`
        ),
        {
          adminAdditionalCharges: chargesDraft,
          grossTotal: totals.grossTotal,
          discountAmount: totals.discountAmount,
          grandTotal: totals.grandTotal,
          subtotal: totals.itemsSubtotal,
          updatedAt: new Date(),
        }
      );
      await loadInvoices();
      toast({
        title: "Charges saved",
        description: `Invoice updated. New total: $${totals.grandTotal.toFixed(2)}`,
      });
      setIsAdditionalChargesDialogOpen(false);
      setAdditionalChargesInvoice(null);
      setChargesDraft([]);
    } catch (error: any) {
      console.error("Error saving additional charges:", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: error?.message || "Failed to save additional charges.",
      });
    } finally {
      setIsSavingAdditionalCharges(false);
    }
  };

  const openLateFeeEditor = (invoice: Invoice) => {
    lockChildInvoiceDialog();
    setLateFeeInvoice(invoice);
    setLateFeeAmount("");
    setLateFeeReason("");
    setIsLateFeeDialogOpen(true);
  };

  const handleApplyLateFee = async () => {
    if (!lateFeeInvoice?.id) return;
    const fee = parseFloat(lateFeeAmount);
    if (!Number.isFinite(fee) || fee <= 0) {
      toast({
        variant: "destructive",
        title: "Invalid fee",
        description: "Enter a late fee amount greater than 0.",
      });
      return;
    }

    setIsApplyingLateFee(true);
    try {
      const currentLateFee = Number((lateFeeInvoice as any).lateFeeAmount || 0);
      const nextLateFee = currentLateFee + fee;
      const totals = computeInvoiceTotals(lateFeeInvoice, { lateFeeAmount: nextLateFee });

      await updateDoc(doc(db, `users/${lateFeeInvoice.userId}/invoices/${lateFeeInvoice.id}`), {
        lateFeeAmount: nextLateFee,
        lateFeeReason: lateFeeReason.trim() || "Late payment fine",
        grossTotal: totals.grossTotal,
        discountAmount: totals.discountAmount,
        grandTotal: totals.grandTotal,
        updatedAt: new Date(),
      } as any);

      await loadInvoices();
      toast({
        title: "Late fee added",
        description: `Added $${fee.toFixed(2)} to ${lateFeeInvoice.invoiceNumber}.`,
      });
      setIsLateFeeDialogOpen(false);
      setLateFeeInvoice(null);
      setLateFeeAmount("");
      setLateFeeReason("");
    } catch (error: any) {
      console.error("Error applying late fee:", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: error?.message || "Failed to apply late fee.",
      });
    } finally {
      setIsApplyingLateFee(false);
    }
  };

  const handleDownloadInvoice = async (invoice: Invoice) => {
    try {
      console.log("Starting PDF generation for invoice:", invoice.invoiceNumber);
      console.log("Invoice type:", (invoice as any).type);
      console.log("Items count:", invoice.items?.length);
      
      await generateInvoicePDF({
        invoiceNumber: invoice.invoiceNumber,
        date: invoice.date,
        orderNumber: invoice.orderNumber,
        soldTo: invoice.soldTo,
        fbm: invoice.fbm,
        userId: invoice.userId || selectedUser?.uid,
        clientUserId: invoice.userId || selectedUser?.uid,
        items: invoice.items,
        isContainerHandling: (invoice as any).isContainerHandling,
        type: (invoice as any).type,
        storageType: (invoice as any).storageType,
        additionalServices: (invoice as any).additionalServices,
        subtotal: invoice.subtotal,
        grandTotal: invoice.grandTotal,
        grossTotal: (invoice as any).grossTotal,
        discountType: (invoice as any).discountType,
        discountValue: (invoice as any).discountValue,
        discountAmount: (invoice as any).discountAmount,
        lateFeeAmount: (invoice as any).lateFeeAmount,
        lateFeeReason: (invoice as any).lateFeeReason,
        adminAdditionalCharges: (invoice as any).adminAdditionalCharges,
        terms: (invoice as any).terms,
        invoiceNote: (invoice as any).invoiceNote,
        fobPoint: (invoice as any).fobPoint,
        shippingTerms: (invoice as any).shippingTerms,
        shippedVia: (invoice as any).shippedVia,
        companyName: (invoice as any).companyName,
        companyAddress: (invoice as any).companyAddress,
        companyCityStateZip: (invoice as any).companyCityStateZip,
        companyCountry: (invoice as any).companyCountry,
        companyPhone: (invoice as any).companyPhone,
        companyEmail: (invoice as any).companyEmail,
      });
      
      toast({
        title: "Invoice Downloaded",
        description: `${invoice.invoiceNumber} has been downloaded.`,
      });
    } catch (error) {
      console.error("Error downloading invoice:", error);
      const errorMessage = error instanceof Error ? error.message : "Unknown error occurred";
      console.error("Full error details:", {
        error,
        invoiceNumber: invoice.invoiceNumber,
        invoiceType: (invoice as any).type,
        itemsCount: invoice.items?.length,
      });
      toast({
        variant: "destructive",
        title: "Error",
        description: `Failed to download invoice: ${errorMessage}`,
      });
    }
  };

  const handleMarkAsPaid = async (invoiceId: string, invoice: Invoice) => {
    try {
      const ownerUserId = invoice.userId || selectedUser?.uid;
      const invoiceDocId = invoice.id || invoiceId;
      if (!ownerUserId || !invoiceDocId) {
        throw new Error("Missing invoice owner or invoice id.");
      }

      // Find the user who owns this invoice
      const ownerUser = users.find(u => u.uid === ownerUserId);

      await updateDoc(doc(db, `users/${ownerUserId}/invoices/${invoiceDocId}`), {
        status: 'paid',
      });
      
      // Create commission if user was referred by an agent
      if (ownerUser && invoice.status === 'pending') {
        try {
          // Ensure invoice has id field
          const invoiceWithId = { ...invoice, id: invoiceDocId, userId: ownerUserId };
          await createCommissionForInvoice(invoiceWithId, ownerUser);
          // Refresh both commissions and invoices after creating commission
          await Promise.all([
            loadCommissions(), // Refresh commissions after creating
            loadInvoices(),    // Refresh invoices list
          ]);
        } catch (commissionError) {
          console.error("Error creating commission:", commissionError);
          // Don't fail the whole operation if commission creation fails
        }
      } else {
        // If no commission created, just refresh invoices
        await loadInvoices(); // Refresh UI
      }
      
      toast({
        title: "Invoice Marked as Paid",
        description: "Invoice status has been updated.",
      });
    } catch (error) {
      console.error("Error updating invoice:", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: "Failed to update invoice status.",
      });
    }
  };

  const handleMarkCommissionAsPaid = async (commissionId: string, commission: Commission) => {
    try {
      await updateDoc(doc(db, `commissions/${commissionId}`), {
        status: 'paid',
        paidAt: new Date(),
        paidBy: adminUser?.uid || 'admin',
      });

      void logAffiliateAuditEvent({
        agentId: commission.agentId,
        agentName: commission.agentName || null,
        type: "commission_paid",
        action: "Commission marked as paid",
        description: `Commission of $${(commission.commissionAmount || 0).toFixed(2)} paid to ${commission.agentName} for invoice ${commission.invoiceNumber}.`,
        performedByUid: adminUser?.uid || null,
        performedByName: adminUser?.name || null,
        metadata: {
          commissionId,
          invoiceId: commission.invoiceId,
          invoiceNumber: commission.invoiceNumber,
          clientId: commission.clientId,
          clientName: commission.clientName,
          commissionAmount: commission.commissionAmount,
          commissionRate: commission.commissionRate,
          tier: commission.tier,
        },
      });
      
      toast({
        title: "Commission Marked as Paid",
        description: "Commission status has been updated.",
      });
      
      // Refresh both commissions and invoices to update all sections
      await Promise.all([
        loadCommissions(), // Refresh commissions list
        loadInvoices(),    // Refresh invoices list (paid invoices section)
      ]);
    } catch (error) {
      console.error("Error updating commission:", error);
      toast({
        variant: "destructive",
        title: "Error",
        description: "Failed to update commission status.",
      });
    }
  };

  const formatDate = (date: any) => {
    if (!date) return "N/A";
    if (typeof date === 'string') return new Date(date).toLocaleDateString();
    return new Date(date.seconds * 1000).toLocaleDateString();
  };

  // Filter commissions by status
  const pendingCommissions = commissions.filter(c => c.status === 'pending');
  const paidCommissions = commissions.filter(c => c.status === 'paid');
  const currentCommissions = commissionTab === 'pending' ? pendingCommissions : paidCommissions;
  
  // Pagination for commissions
  const commissionStartIndex = (commissionPage - 1) * itemsPerPage;
  const commissionEndIndex = commissionStartIndex + itemsPerPage;
  const paginatedCommissions = currentCommissions.slice(commissionStartIndex, commissionEndIndex);
  const totalCommissionPages = Math.ceil(currentCommissions.length / itemsPerPage);

  return (
    <div className="min-w-0 space-y-3 sm:space-y-6">
      {/* Main Tabs: Invoices / Discount / Commissions / Email log */}
      <Tabs value={mainTab} onValueChange={(value) => setMainTab(value as MainTab)} className="w-full">
        <TabsList className="mb-3 grid h-9 w-full grid-cols-4 gap-0.5 rounded-lg border bg-slate-100/90 p-0.5 sm:mb-6 sm:h-12 sm:rounded-xl sm:p-1">
          <TabsTrigger value="invoices" className="gap-1 px-0.5 text-[10px] sm:gap-2 sm:px-3 sm:text-sm">
            <Receipt className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
            Invoices
          </TabsTrigger>
          <TabsTrigger value="discount-trail" className="gap-1 px-0.5 text-[10px] sm:gap-2 sm:px-3 sm:text-sm">
            <Tag className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
            <span className="sm:hidden">Discount</span>
            <span className="hidden sm:inline">Discount trail</span>
          </TabsTrigger>
          <TabsTrigger value="commissions" className="gap-1 px-0.5 text-[10px] sm:gap-2 sm:px-3 sm:text-sm">
            <DollarSign className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
            <span className="truncate">Commissions</span>
            {pendingCommissions.length > 0 && (
              <Badge variant="secondary" className="ml-0.5 h-4 min-w-4 px-1 text-[9px] sm:ml-1 sm:h-5 sm:text-xs">
                {pendingCommissions.length}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="email-log" className="gap-1 px-0.5 text-[10px] sm:gap-2 sm:px-3 sm:text-sm">
            <Mail className="h-3.5 w-3.5 shrink-0 sm:h-4 sm:w-4" />
            <span className="sm:hidden">Email</span>
            <span className="hidden sm:inline">Email log</span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="invoices" className="mt-0 space-y-3 sm:space-y-6">
          {/* Invoice Dashboard Stats */}
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 sm:gap-4">
            <Card
              role="button"
              tabIndex={0}
              onClick={() => {
                setUserFilterTab("unpaid");
                setUsersPage(1);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setUserFilterTab("unpaid");
                  setUsersPage(1);
                }
              }}
              className={`min-w-0 cursor-pointer overflow-hidden rounded-lg border border-indigo-200/60 bg-gradient-to-br from-indigo-50 to-indigo-100/40 shadow-sm transition-all hover:shadow-md sm:rounded-xl sm:border-2 ${
                userFilterTab === "unpaid" ? "ring-2 ring-indigo-400" : ""
              }`}
            >
              <CardHeader className="space-y-0 p-2 pb-0 sm:p-6 sm:pb-2">
                <CardTitle className="text-[10px] font-medium leading-tight text-indigo-800 sm:text-sm">
                  Due Amount
                </CardTitle>
              </CardHeader>
              <CardContent className="p-2 pt-0.5 sm:p-6 sm:pt-0">
                <p className="text-sm font-bold tabular-nums text-indigo-900 sm:text-2xl">
                  ${invoiceDashboardStats.dueAmount.toFixed(2)}
                </p>
                <p className="mt-0.5 hidden text-xs text-indigo-700 sm:mt-1 sm:block">Outstanding across users</p>
              </CardContent>
            </Card>
            <Card className="min-w-0 overflow-hidden rounded-lg border border-rose-200/60 bg-gradient-to-br from-rose-50 to-rose-100/40 shadow-sm sm:rounded-xl sm:border-2">
              <CardHeader className="space-y-0 p-2 pb-0 sm:p-6 sm:pb-2">
                <CardTitle className="text-[10px] font-medium leading-tight text-rose-800 sm:text-sm">
                  Overdue
                </CardTitle>
              </CardHeader>
              <CardContent className="p-2 pt-0.5 sm:p-6 sm:pt-0">
                <p className="text-sm font-bold tabular-nums text-rose-900 sm:text-2xl">
                  {invoiceDashboardStats.overdueInvoices}
                </p>
                <p className="mt-0.5 hidden text-xs text-rose-700 sm:mt-1 sm:block">Pending past due date</p>
              </CardContent>
            </Card>
            <Card className="min-w-0 overflow-hidden rounded-lg border border-teal-200/60 bg-gradient-to-br from-teal-50 to-cyan-100/40 shadow-sm sm:rounded-xl sm:border-2">
              <CardHeader className="space-y-0 p-2 pb-0 sm:p-6 sm:pb-2">
                <CardTitle className="text-[10px] font-medium leading-tight text-teal-800 sm:text-sm">
                  Today
                </CardTitle>
              </CardHeader>
              <CardContent className="p-2 pt-0.5 sm:p-6 sm:pt-0">
                <p className="text-sm font-bold tabular-nums text-teal-900 sm:text-2xl">
                  ${invoiceDashboardStats.todaysRevenue.toFixed(2)}
                </p>
                <p className="mt-0.5 hidden text-xs text-teal-700 sm:mt-1 sm:block">Paid invoices dated today</p>
              </CardContent>
            </Card>
            <Card
              role="button"
              tabIndex={0}
              onClick={() => {
                setUserFilterTab("stale-pending");
                setActiveTab("pending");
                setUsersPage(1);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setUserFilterTab("stale-pending");
                  setActiveTab("pending");
                  setUsersPage(1);
                }
              }}
              className={`min-w-0 cursor-pointer overflow-hidden rounded-lg border border-amber-200/70 bg-gradient-to-br from-amber-50 to-orange-100/40 shadow-sm transition-all hover:shadow-md sm:rounded-xl sm:border-2 ${
                userFilterTab === "stale-pending" ? "ring-2 ring-amber-400" : ""
              }`}
            >
              <CardHeader className="space-y-0 p-2 pb-0 sm:p-6 sm:pb-2">
                <CardTitle className="flex items-center gap-1 text-[10px] font-medium leading-tight text-amber-900 sm:text-sm">
                  <AlertTriangle className="hidden h-3.5 w-3.5 sm:block" />
                  2+ Months
                </CardTitle>
              </CardHeader>
              <CardContent className="p-2 pt-0.5 sm:p-6 sm:pt-0">
                <p className="text-sm font-bold tabular-nums text-amber-950 sm:text-2xl">
                  {invoiceDashboardStats.stalePendingInvoices}
                </p>
                <p className="mt-0.5 hidden text-xs text-amber-800 sm:mt-1 sm:block">
                  Pending invoices from 2+ months
                </p>
              </CardContent>
            </Card>
          </div>

          {/* Invoices Dashboard Header */}
          <Card className="min-w-0 overflow-hidden border-2 shadow-lg">
            <CardHeader className="bg-gradient-to-r from-indigo-600 to-violet-600 pb-3 text-white sm:pb-4">
              <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between lg:gap-4">
                <div className="min-w-0">
                  <CardTitle className="flex items-center gap-2 text-base text-white sm:text-lg">
                    <Users className="h-4 w-4 shrink-0 text-white sm:h-5 sm:w-5" />
                    Users & invoices
                  </CardTitle>
                  <CardDescription className="text-xs text-indigo-100 sm:text-sm">
                    View user invoices and payment status
                  </CardDescription>
                </div>
                <div className="grid grid-cols-2 gap-1.5 sm:gap-3 lg:w-auto">
                  <div className="rounded-lg border border-white/20 bg-white/15 px-2 py-1.5 text-center sm:px-3 sm:py-2">
                    <p className="text-[10px] uppercase tracking-wide text-indigo-100 sm:text-[11px]">Pending</p>
                    <p className="text-base font-bold tabular-nums text-white sm:text-lg">
                      {userSummaries.reduce((sum, s) => sum + s.pendingCount, 0)}
                    </p>
                  </div>
                  <div className="rounded-lg border border-white/20 bg-white/15 px-2 py-1.5 text-center sm:px-3 sm:py-2">
                    <p className="text-[10px] uppercase tracking-wide text-indigo-100 sm:text-[11px]">Paid</p>
                    <p className="text-base font-bold tabular-nums text-white sm:text-lg">
                      {userSummaries.reduce((sum, s) => sum + s.paidCount, 0)}
                    </p>
                  </div>
                </div>
                <div className="flex items-center">
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-9 w-full bg-white text-indigo-700 hover:bg-indigo-50 sm:w-auto"
                    onClick={() => setIsStorageTestDialogOpen(true)}
                  >
                    <Receipt className="mr-2 h-4 w-4" />
                    <span className="sm:hidden">Storage invoice (test)</span>
                    <span className="hidden sm:inline">Generate Storage Invoice (Test)</span>
                  </Button>
                </div>
          </div>
        </CardHeader>
        <CardContent className="p-3 pt-3 sm:p-6 sm:pt-5">
          <div className="space-y-3 sm:space-y-4">
            {/* Search Bar */}
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 transform text-muted-foreground" />
              <Input
                placeholder="Search users..."
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setUsersPage(1);
                }}
                className="h-10 pl-10 shadow-sm sm:h-11"
              />
              {searchTerm && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="absolute right-2 top-1/2 h-6 w-6 -translate-y-1/2 transform p-0"
                  onClick={() => setSearchTerm("")}
                >
                  <X className="h-3 w-3" />
                </Button>
              )}
            </div>

            {/* Filter Tabs */}
            <Tabs value={userFilterTab} onValueChange={(value) => {
              setUserFilterTab(value as UserFilterTab);
              if (value === "stale-pending") setActiveTab("pending");
              setUsersPage(1);
            }} className="w-full">
              <TabsList className="grid h-9 w-full grid-cols-4 gap-0.5 rounded-lg border bg-slate-100/90 p-0.5 sm:h-12 sm:rounded-xl sm:p-1">
                <TabsTrigger
                  value="all"
                  className="rounded-md px-0.5 text-[10px] font-medium transition-all data-[state=active]:bg-white data-[state=active]:text-slate-700 data-[state=active]:shadow-sm sm:rounded-lg sm:px-1 sm:text-sm"
                >
                  <div className="flex items-center justify-center gap-0.5 sm:gap-2">
                    <Users className="hidden h-4 w-4 sm:block" />
                    <span>All</span>
                    <span className="inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-slate-200 px-1 py-0.5 text-[9px] font-semibold text-slate-700 sm:min-w-[1.6rem] sm:px-2 sm:text-[11px]">
                      {userSummaries.length}
                    </span>
                  </div>
                </TabsTrigger>
                <TabsTrigger
                  value="unpaid"
                  className="rounded-md px-0.5 text-[10px] font-medium transition-all data-[state=active]:bg-white data-[state=active]:text-amber-700 data-[state=active]:shadow-sm sm:rounded-lg sm:px-1 sm:text-sm"
                >
                  <div className="flex items-center justify-center gap-0.5 sm:gap-2">
                    <Clock className="hidden h-4 w-4 sm:block" />
                    <span>Unpaid</span>
                    <span className="inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-amber-100 px-1 py-0.5 text-[9px] font-semibold text-amber-700 sm:min-w-[1.6rem] sm:px-2 sm:text-[11px]">
                      {userSummaries.filter(({ pendingCount }) => pendingCount > 0).length}
                    </span>
                  </div>
                </TabsTrigger>
                <TabsTrigger
                  value="stale-pending"
                  className="rounded-md px-0.5 text-[10px] font-medium transition-all data-[state=active]:bg-white data-[state=active]:text-orange-800 data-[state=active]:shadow-sm sm:rounded-lg sm:px-1 sm:text-sm"
                >
                  <div className="flex items-center justify-center gap-0.5 sm:gap-2">
                    <AlertTriangle className="hidden h-4 w-4 sm:block" />
                    <span className="sm:hidden">2+ mo</span>
                    <span className="hidden sm:inline">2+ months</span>
                    <span className="inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-orange-100 px-1 py-0.5 text-[9px] font-semibold text-orange-800 sm:min-w-[1.6rem] sm:px-2 sm:text-[11px]">
                      {userSummaries.filter(({ stalePendingCount }) => stalePendingCount > 0).length}
                    </span>
                  </div>
                </TabsTrigger>
                <TabsTrigger
                  value="paid"
                  className="rounded-md px-0.5 text-[10px] font-medium transition-all data-[state=active]:bg-white data-[state=active]:text-emerald-700 data-[state=active]:shadow-sm sm:rounded-lg sm:px-1 sm:text-sm"
                >
                  <div className="flex items-center justify-center gap-0.5 sm:gap-2">
                    <CheckCircle className="hidden h-4 w-4 sm:block" />
                    <span>Paid</span>
                    <span className="inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-emerald-100 px-1 py-0.5 text-[9px] font-semibold text-emerald-700 sm:min-w-[1.6rem] sm:px-2 sm:text-[11px]">
                      {userSummaries.filter(({ pendingCount, paidCount }) => pendingCount === 0 && paidCount > 0).length}
                    </span>
                  </div>
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        </CardContent>
      </Card>

      {/* Users List */}
      <Card className="min-w-0 border-2 shadow-lg">
        <CardHeader className="p-3 sm:p-6">
          <CardTitle className="text-base sm:text-xl">Users ({filteredUsers.length})</CardTitle>
          <CardDescription className="text-xs sm:text-sm">
            {userFilterTab === "stale-pending"
              ? "Users with pending invoices issued 2+ months ago — click a user to review those invoices"
              : "Click on a user to view their invoices"}
          </CardDescription>
        </CardHeader>
        <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0">
          {loading ? (
            <div className="space-y-2">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <div key={i} className="h-14 animate-pulse rounded-lg bg-muted" />
              ))}
            </div>
          ) : filteredUsers.length > 0 ? (
            <>
              <div className="space-y-1.5 md:hidden">
                {paginatedUsers.map(({ user, pendingCount, paidCount, overdueCount, stalePendingCount, totalAmount }, idx) => (
                  <button
                    key={`${user.uid || user.email || "user"}-${idx}`}
                    type="button"
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-left transition-colors hover:bg-indigo-50/40"
                    onClick={() => handleViewUserInvoices(user)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-1.5 text-sm font-semibold text-slate-900">
                          <span className="truncate">
                            {formatUserDisplayName(user, { showEmail: false })}
                          </span>
                          {showOrgBadges ? (
                            <OrganizationLabelBadge
                              organizationId={user.organizationId}
                              label={labelForUser(user)}
                            />
                          ) : null}
                        </p>
                        <p className="truncate text-[11px] text-muted-foreground">{user.email || "—"}</p>
                      </div>
                      <p className="shrink-0 text-sm font-bold tabular-nums text-yellow-600">
                        ${totalAmount.toFixed(2)}
                      </p>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      <Badge variant={pendingCount > 0 ? "secondary" : "outline"} className="text-[10px]">
                        Pending {pendingCount}
                      </Badge>
                      <Badge
                        variant={overdueCount > 0 ? "destructive" : "outline"}
                        className={`text-[10px] ${overdueCount > 0 ? "" : "text-muted-foreground"}`}
                      >
                        Overdue {overdueCount}
                      </Badge>
                      {stalePendingCount > 0 ? (
                        <Badge className="bg-amber-100 text-[10px] text-amber-900 hover:bg-amber-100">
                          2+ mo {stalePendingCount}
                        </Badge>
                      ) : null}
                      <Badge variant="default" className="bg-green-100 text-[10px] text-green-800">
                        Paid {paidCount}
                      </Badge>
                    </div>
                  </button>
                ))}
              </div>
              <div className="hidden overflow-hidden rounded-lg border border-slate-200 bg-white md:block">
                <Table containerClassName="overflow-x-auto mouse-h-scroll">
                  <TableHeader className="bg-slate-50">
                    <TableRow>
                      <TableHead className="min-w-[180px]">User</TableHead>
                      <TableHead className="min-w-[180px]">Email</TableHead>
                      <TableHead className="min-w-[90px] text-right">Pending</TableHead>
                      <TableHead className="min-w-[90px] text-right">Overdue</TableHead>
                      <TableHead className="min-w-[90px] text-right">2+ Months</TableHead>
                      <TableHead className="min-w-[80px] text-right">Paid</TableHead>
                      <TableHead className="min-w-[120px] text-right">Pending Amount</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {paginatedUsers.map(({ user, pendingCount, paidCount, overdueCount, stalePendingCount, totalAmount }, idx) => (
                      <TableRow
                        key={`${user.uid || user.email || "user"}-${idx}`}
                        className="cursor-pointer transition-colors hover:bg-indigo-50/40"
                        onClick={() => handleViewUserInvoices(user)}
                      >
                        <TableCell className="font-semibold text-slate-900">
                          <span className="inline-flex flex-wrap items-center gap-1.5">
                            {formatUserDisplayName(user, { showEmail: false })}
                            {showOrgBadges ? (
                              <OrganizationLabelBadge
                                organizationId={user.organizationId}
                                label={labelForUser(user)}
                              />
                            ) : null}
                          </span>
                        </TableCell>
                        <TableCell className="text-muted-foreground">{user.email || "-"}</TableCell>
                        <TableCell className="text-right">
                          <Badge variant={pendingCount > 0 ? "secondary" : "outline"}>{pendingCount}</Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <Badge
                            variant={overdueCount > 0 ? "destructive" : "outline"}
                            className={overdueCount > 0 ? "" : "text-muted-foreground"}
                          >
                            {overdueCount}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <Badge
                            className={
                              stalePendingCount > 0
                                ? "bg-amber-100 text-amber-900 hover:bg-amber-100"
                                : "border text-muted-foreground"
                            }
                            variant={stalePendingCount > 0 ? "secondary" : "outline"}
                          >
                            {stalePendingCount}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <Badge variant="default" className="bg-green-100 text-green-800">{paidCount}</Badge>
                        </TableCell>
                        <TableCell className="text-right font-bold text-yellow-600">
                          ${totalAmount.toFixed(2)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          ) : (
            <div className="py-10 text-center sm:py-12">
              <Users className="mx-auto mb-3 h-12 w-12 text-muted-foreground sm:mb-4 sm:h-16 sm:w-16" />
              <h3 className="mb-1 text-base font-semibold sm:mb-2 sm:text-lg">No users found</h3>
              <p className="text-sm text-muted-foreground">
                {users.length === 0 ? "No users available." : "No users match your search."}
              </p>
            </div>
          )}

          {/* Pagination Controls for Users */}
          {filteredUsers.length > itemsPerPage && (
            <div className="mt-4 flex flex-col gap-2 border-t pt-3 sm:mt-6 sm:flex-row sm:items-center sm:justify-between sm:pt-4">
              <div className="text-xs text-muted-foreground sm:text-sm">
                Showing {usersStartIndex + 1}–{Math.min(usersEndIndex, filteredUsers.length)} of{" "}
                {filteredUsers.length}
              </div>
              <div className="flex items-center justify-between gap-2 sm:justify-end">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setUsersPage((p) => Math.max(1, p - 1))}
                  disabled={usersPage === 1}
                >
                  Previous
                </Button>
                <span className="text-xs sm:text-sm">
                  Page {usersPage} of {totalUsersPages}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setUsersPage((p) => Math.min(totalUsersPages, p + 1))}
                  disabled={usersPage === totalUsersPages}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* User Invoices Detail Dialog */}
      <Dialog
        open={isDetailDialogOpen}
        onOpenChange={(open) => {
          // Keep the parent open while Add Charges / Discount / Late Fee / View is open.
          if (!open && (childInvoiceDialogOpen || childInvoiceDialogLockRef.current)) return;
          setIsDetailDialogOpen(open);
        }}
      >
        <DialogContent
          className="max-w-4xl max-h-[90vh] sm:max-h-[90vh] h-[100dvh] sm:h-auto overflow-y-auto p-4 sm:p-6"
          onPointerDownOutside={(e) => {
            if (childInvoiceDialogOpen || childInvoiceDialogLockRef.current) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (childInvoiceDialogOpen || childInvoiceDialogLockRef.current) e.preventDefault();
          }}
          onFocusOutside={(e) => {
            if (childInvoiceDialogOpen || childInvoiceDialogLockRef.current) e.preventDefault();
          }}
        >
          <DialogHeader className="pb-2 sm:pb-4">
            <DialogTitle className="flex items-center gap-2 text-base sm:text-lg">
              <Receipt className="h-4 w-4 sm:h-5 sm:w-5" />
              {selectedUser?.name}'s Invoices
            </DialogTitle>
            <DialogDescription className="text-xs sm:text-sm">
              {userFilterTab === "stale-pending"
                ? `Pending invoices issued 2+ months ago for ${selectedUser?.name}`
                : `View and manage all invoices for ${selectedUser?.name}`}
            </DialogDescription>
          </DialogHeader>
          
          {selectedUser && (
            <div className="space-y-4 sm:space-y-6 mt-2 sm:mt-4">
              {userFilterTab === "stale-pending" ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 sm:text-sm">
                  Showing only pending invoices from 2+ months. Clear the <span className="font-medium">2+ months</span> filter to see all invoices.
                </div>
              ) : null}
              {/* User Info */}
              <div className="p-3 sm:p-4 bg-muted rounded-lg">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                  <div>
                    <p className="text-xs sm:text-sm text-muted-foreground">Name</p>
                    <p className="flex flex-wrap items-center gap-1.5 font-semibold text-sm sm:text-base break-words">
                      <span>{selectedUser.name}</span>
                      {showOrgBadges ? (
                        <OrganizationLabelBadge
                          organizationId={selectedUser.organizationId}
                          label={labelForUser(selectedUser)}
                        />
                      ) : null}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs sm:text-sm text-muted-foreground">Email</p>
                    <p className="font-semibold text-sm sm:text-base break-all">{selectedUser.email}</p>
                  </div>
                </div>
              </div>

              {/* Date Range Filter */}
              <div className="p-3 sm:p-4 border rounded-lg space-y-3">
                <h4 className="font-semibold text-xs sm:text-sm">Filter by Date Range</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4">
                  <div className="space-y-1.5 sm:space-y-2">
                    <label className="text-xs sm:text-sm text-muted-foreground">From Date</label>
                    <Input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      className="w-full text-sm"
                    />
                  </div>
                  <div className="space-y-1.5 sm:space-y-2">
                    <label className="text-xs sm:text-sm text-muted-foreground">To Date</label>
                    <Input
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className="w-full text-sm"
                    />
                  </div>
                </div>
                {(startDate || endDate) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setStartDate("");
                      setEndDate("");
                    }}
                    className="w-full text-xs sm:text-sm"
                  >
                    Clear Filter
                  </Button>
                )}
              </div>

              {/* Invoices with Tabs */}
              {selectedUserInvoices.length > 0 ? (
                <Tabs value={activeTab} onValueChange={handleTabChange} className="w-full">
                  <TabsList className="grid grid-cols-2 w-full">
                    <TabsTrigger value="pending" className="flex items-center justify-center gap-2">
                      <Clock className="h-4 w-4" />
                      <span>Pending</span>
                      <Badge variant="secondary" className="text-xs">{filteredPendingInvoices.length}</Badge>
                    </TabsTrigger>
                    <TabsTrigger value="paid" className="flex items-center justify-center gap-2">
                      <CheckCircle className="h-4 w-4" />
                      <span>Paid</span>
                      <Badge variant="secondary" className="text-xs">{filteredPaidInvoices.length}</Badge>
                    </TabsTrigger>
                  </TabsList>

                  <TabsContent value="pending" className="mt-6">
                    {currentTabInvoices.length > 0 ? (
                      <>
                        <div className="space-y-2">
                          {paginatedInvoices.map((invoice) => (
                            <div key={invoice.id || `${invoice.invoiceNumber}-${invoice.date}`} className="border rounded-lg bg-yellow-50 p-2.5 sm:p-3">
                              <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-xs sm:text-sm min-w-0">
                                <h4 className="font-semibold truncate min-w-0 max-w-[200px] sm:max-w-[280px]">{invoice.invoiceNumber}</h4>
                                <Badge variant="secondary" className="text-[9px] sm:text-xs">Pending</Badge>
                                {Number((invoice as any).lateFeeAmount || 0) > 0.009 && (
                                  <Badge variant="outline" className="text-[9px] sm:text-xs border-amber-300 bg-amber-100 text-amber-800">
                                    Late Fee Applied
                                  </Badge>
                                )}
                                {getAdminAdditionalCharges(invoice).length > 0 && (
                                  <Badge variant="outline" className="text-[9px] sm:text-xs border-indigo-300 bg-indigo-100 text-indigo-800">
                                    Extra Charges
                                  </Badge>
                                )}
                                <span className="text-muted-foreground whitespace-nowrap">Date: {invoice.date}</span>
                                <span className="font-semibold whitespace-nowrap">Total: ${invoice.grandTotal.toFixed(2)}</span>
                                <TooltipProvider delayDuration={150}>
                                  <div className="ml-auto flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                    <ActionBadge
                                      label="View"
                                      tooltip="View invoice details"
                                      icon={<Eye className="h-3 w-3 sm:h-4 sm:w-4 mr-1" />}
                                      onClick={() => handleViewInvoice(invoice)}
                                    />
                                    <ActionBadge
                                      label="Download"
                                      tooltip="Download invoice PDF"
                                      icon={<Download className="h-3 w-3 sm:h-4 sm:w-4 mr-1" />}
                                      onClick={() => handleDownloadInvoice(invoice)}
                                    />
                                    <ActionBadge
                                      label="Add Charges"
                                      tooltip="Add or remove additional charges on this pending invoice"
                                      icon={<Plus className="h-3 w-3 sm:h-4 sm:w-4 mr-1" />}
                                      onClick={() => openAdditionalChargesEditor(invoice)}
                                    />
                                    <ActionBadge
                                      label="Discount"
                                      tooltip="Apply discount to this invoice"
                                      icon={<DollarSign className="h-3 w-3 sm:h-4 sm:w-4 mr-1" />}
                                      onClick={() => openDiscountEditor(invoice)}
                                    />
                                    <ActionBadge
                                      label="Late Fee"
                                      tooltip="Add late fee to this invoice"
                                      icon={<DollarSign className="h-3 w-3 sm:h-4 sm:w-4 mr-1" />}
                                      onClick={() => openLateFeeEditor(invoice)}
                                    />
                                    <ActionBadge
                                      label="Mark as Paid"
                                      tooltip="Set invoice status to paid"
                                      className="bg-primary text-primary-foreground hover:bg-primary/90"
                                      onClick={() => handleMarkAsPaid(invoice.id, invoice)}
                                    />
                                  </div>
                                </TooltipProvider>
                              </div>
                            </div>
                          ))}
                        </div>
                        
                        {/* Pagination */}
                        {currentTabInvoices.length > itemsPerPage && (
                          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 sm:gap-0 mt-6 pt-4 border-t">
                            <div className="text-xs sm:text-sm text-muted-foreground text-center sm:text-left">
                              Showing {startIndex + 1} to {Math.min(endIndex, currentTabInvoices.length)} of {currentTabInvoices.length} invoices
                            </div>
                            <div className="flex items-center gap-2">
                              <Button
                                variant="outline"
                                size="sm"
                                className="text-xs sm:text-sm h-8 sm:h-9"
                                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                disabled={currentPage === 1}
                              >
                                Previous
                              </Button>
                              <span className="text-xs sm:text-sm">
                                Page {currentPage} of {totalPages}
                              </span>
                              <Button
                                variant="outline"
                                size="sm"
                                className="text-xs sm:text-sm h-8 sm:h-9"
                                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                disabled={currentPage === totalPages}
                              >
                                Next
                              </Button>
                            </div>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="text-center py-8 sm:py-12">
                        <Clock className="h-12 w-12 sm:h-16 sm:w-16 text-muted-foreground mx-auto mb-3 sm:mb-4" />
                        <h3 className="text-sm sm:text-lg font-semibold mb-1 sm:mb-2">No pending invoices</h3>
                        <p className="text-xs sm:text-sm text-muted-foreground">This user has no pending invoices.</p>
                      </div>
                    )}
                  </TabsContent>

                  <TabsContent value="paid" className="mt-6">
                    {currentTabInvoices.length > 0 ? (
                      <>
                        <div className="space-y-2">
                          {paginatedInvoices.map((invoice) => (
                            <div key={invoice.id || `${invoice.invoiceNumber}-${invoice.date}`} className="border rounded-lg bg-green-50 p-2.5 sm:p-3">
                              <div className="flex flex-wrap items-center gap-2 sm:gap-3 text-xs sm:text-sm min-w-0">
                                <h4 className="font-semibold truncate min-w-0 max-w-[200px] sm:max-w-[280px]">{invoice.invoiceNumber}</h4>
                                <Badge variant="default" className="bg-green-100 text-green-800 text-[9px] sm:text-xs">Paid</Badge>
                                {Number((invoice as any).lateFeeAmount || 0) > 0.009 && (
                                  <Badge variant="outline" className="text-[9px] sm:text-xs border-amber-300 bg-amber-100 text-amber-800">
                                    Late Fee Applied
                                  </Badge>
                                )}
                                <span className="text-muted-foreground whitespace-nowrap">Date: {invoice.date}</span>
                                <span className="font-semibold whitespace-nowrap">Total: ${invoice.grandTotal.toFixed(2)}</span>
                                <TooltipProvider delayDuration={150}>
                                  <div className="ml-auto flex items-center gap-1.5 sm:gap-2 flex-wrap">
                                    <ActionBadge
                                      label="View"
                                      tooltip="View invoice details"
                                      icon={<Eye className="h-3 w-3 sm:h-4 sm:w-4 mr-1" />}
                                      onClick={() => handleViewInvoice(invoice)}
                                    />
                                    <ActionBadge
                                      label="Download"
                                      tooltip="Download invoice PDF"
                                      icon={<Download className="h-3 w-3 sm:h-4 sm:w-4 mr-1" />}
                                      onClick={() => handleDownloadInvoice(invoice)}
                                    />
                                    <ActionBadge
                                      label="Discount"
                                      tooltip="Apply discount to this invoice"
                                      icon={<DollarSign className="h-3 w-3 sm:h-4 sm:w-4 mr-1" />}
                                      onClick={() => openDiscountEditor(invoice)}
                                    />
                                    <ActionBadge
                                      label="Late Fee"
                                      tooltip="Add late fee to this invoice"
                                      icon={<DollarSign className="h-3 w-3 sm:h-4 sm:w-4 mr-1" />}
                                      onClick={() => openLateFeeEditor(invoice)}
                                    />
                                  </div>
                                </TooltipProvider>
                              </div>
                            </div>
                          ))}
                        </div>
                        
                        {/* Pagination */}
                        {currentTabInvoices.length > itemsPerPage && (
                          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 sm:gap-0 mt-6 pt-4 border-t">
                            <div className="text-xs sm:text-sm text-muted-foreground text-center sm:text-left">
                              Showing {startIndex + 1} to {Math.min(endIndex, currentTabInvoices.length)} of {currentTabInvoices.length} invoices
                            </div>
                            <div className="flex items-center gap-2">
                              <Button
                                variant="outline"
                                size="sm"
                                className="text-xs sm:text-sm h-8 sm:h-9"
                                onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                                disabled={currentPage === 1}
                              >
                                Previous
                              </Button>
                              <span className="text-xs sm:text-sm">
                                Page {currentPage} of {totalPages}
                              </span>
                              <Button
                                variant="outline"
                                size="sm"
                                className="text-xs sm:text-sm h-8 sm:h-9"
                                onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                                disabled={currentPage === totalPages}
                              >
                                Next
                              </Button>
                            </div>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="text-center py-8 sm:py-12">
                        <CheckCircle className="h-12 w-12 sm:h-16 sm:w-16 text-muted-foreground mx-auto mb-3 sm:mb-4" />
                        <h3 className="text-sm sm:text-lg font-semibold mb-1 sm:mb-2">No paid invoices</h3>
                        <p className="text-xs sm:text-sm text-muted-foreground">This user has no paid invoices.</p>
                      </div>
                    )}
                  </TabsContent>
                </Tabs>
              ) : (
                <div className="text-center py-8 sm:py-12">
                  <Receipt className="h-12 w-12 sm:h-16 sm:w-16 text-muted-foreground mx-auto mb-3 sm:mb-4" />
                  <h3 className="text-sm sm:text-lg font-semibold mb-1 sm:mb-2">No invoices found</h3>
                  <p className="text-xs sm:text-sm text-muted-foreground">This user has no invoices yet.</p>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* View Invoice Detail Dialog */}
      <Dialog
        open={isViewDialogOpen}
        onOpenChange={(open) => {
          setIsViewDialogOpen(open);
          if (!open) unlockChildInvoiceDialog();
        }}
      >
        <DialogContent className="max-w-full sm:max-w-4xl h-[100dvh] sm:h-auto sm:max-h-[90vh] overflow-y-auto p-4 sm:p-6">
          <DialogHeader className="pb-2 sm:pb-4">
            <DialogTitle className="flex items-center gap-2 text-base sm:text-lg">
              <Receipt className="h-4 w-4 sm:h-5 sm:w-5" />
              Invoice Details
            </DialogTitle>
            <DialogDescription className="text-xs sm:text-sm">
              View complete invoice information
            </DialogDescription>
          </DialogHeader>
          
          {selectedInvoice && (
            <div className="space-y-4 sm:space-y-6 mt-2 sm:mt-4">
              {(() => {
                const type = (selectedInvoice as any).type;
                const isStorage = type === "storage";
                if (!isStorage) return null;

                const storageType = (selectedInvoice as any).storageType as string | undefined;
                const invoiceMonth = (selectedInvoice as any).invoiceMonth as string | undefined;
                const palletCount = (selectedInvoice as any).palletCount as number | undefined;
                const itemCount = (selectedInvoice as any).itemCount as number | undefined;

                const firstItem = selectedInvoice.items?.[0] as any;
                const unitPrice = Number(firstItem?.unitPrice || 0);

                return (
                  <div className="p-3 sm:p-4 border rounded-lg">
                    <h4 className="font-semibold text-sm sm:text-base mb-2">Storage Details</h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs sm:text-sm">
                      <div>
                        <p className="text-muted-foreground">Storage Type</p>
                        <p className="font-medium">{storageType || "-"}</p>
                      </div>
                      <div>
                        <p className="text-muted-foreground">Invoice Month</p>
                        <p className="font-medium">{invoiceMonth || "-"}</p>
                      </div>
                      {storageType === "pallet_base" ? (
                        <>
                          <div>
                            <p className="text-muted-foreground">Pallet Count</p>
                            <p className="font-medium">{typeof palletCount === "number" ? palletCount : (typeof itemCount === "number" ? itemCount : "-")}</p>
                          </div>
                          <div>
                            <p className="text-muted-foreground">Price Per Pallet</p>
                            <p className="font-medium">${unitPrice.toFixed(2)}</p>
                          </div>
                        </>
                      ) : (
                        <>
                          <div>
                            <p className="text-muted-foreground">Item Count</p>
                            <p className="font-medium">{typeof itemCount === "number" ? itemCount : "-"}</p>
                          </div>
                          <div>
                            <p className="text-muted-foreground">Price Per Item</p>
                            <p className="font-medium">${unitPrice.toFixed(2)}</p>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Invoice Header */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 p-3 sm:p-4 bg-muted rounded-lg">
                <div>
                  <p className="text-xs sm:text-sm text-muted-foreground">Invoice Number</p>
                  <p className="font-semibold text-sm sm:text-base break-all">{selectedInvoice.invoiceNumber}</p>
                </div>
                <div>
                  <p className="text-xs sm:text-sm text-muted-foreground">Date</p>
                  <p className="font-semibold text-sm sm:text-base">{selectedInvoice.date}</p>
                </div>
                <div>
                  <p className="text-xs sm:text-sm text-muted-foreground">Due Date</p>
                  {selectedInvoice.status === "pending" ? (
                    <div className="flex flex-col sm:flex-row gap-2 mt-1">
                      <Input
                        type="date"
                        value={dueDateEdit}
                        onChange={(event) => setDueDateEdit(event.target.value)}
                        className="h-8 sm:h-9 text-sm"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="h-8 sm:h-9 text-xs sm:text-sm"
                        disabled={
                          savingDueDate ||
                          !dueDateEdit ||
                          dueDateEdit === String(selectedInvoice.dueDate || "").trim()
                        }
                        onClick={handleSaveDueDate}
                      >
                        {savingDueDate ? "Saving..." : "Save Due Date"}
                      </Button>
                    </div>
                  ) : (
                    <p className="font-semibold text-sm sm:text-base">
                      {selectedInvoice.dueDate
                        ? formatDateInputForDisplay(selectedInvoice.dueDate)
                        : "—"}
                    </p>
                  )}
                </div>
                <div className="sm:col-span-2">
                  <p className="text-xs sm:text-sm text-muted-foreground">Status</p>
                  <Badge variant={selectedInvoice.status === 'paid' ? 'default' : 'secondary'} className="text-xs sm:text-sm mt-1">
                    {selectedInvoice.status.toUpperCase()}
                  </Badge>
                </div>
              </div>

              {/* Sold To and FBM */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
                <div className="p-3 sm:p-4 border rounded-lg">
                  <h4 className="font-semibold text-sm sm:text-base mb-1.5 sm:mb-2">Sold To</h4>
                  <p className="text-xs sm:text-sm">{selectedInvoice.soldTo.name}</p>
                  {selectedInvoice.soldTo.address && <p className="text-xs sm:text-sm text-muted-foreground break-words">{selectedInvoice.soldTo.address}</p>}
                  {selectedInvoice.soldTo.phone && <p className="text-xs sm:text-sm text-muted-foreground">{selectedInvoice.soldTo.phone}</p>}
                  <p className="text-xs sm:text-sm text-muted-foreground break-all">{selectedInvoice.soldTo.email}</p>
                </div>
                <div className="p-3 sm:p-4 border rounded-lg">
                  <h4 className="font-semibold text-sm sm:text-base mb-1.5 sm:mb-2">Service</h4>
                  <p className="text-xs sm:text-sm text-muted-foreground">{selectedInvoice.fbm}</p>
                </div>
              </div>

              {/* Items Table - Desktop */}
              <div className="hidden sm:block border rounded-lg overflow-hidden">
                {(() => {
                  const isStorageInvoice = (selectedInvoice as any).type === 'storage';
                  const isContainerHandling = (selectedInvoice as any).isContainerHandling || (selectedInvoice as any).type === 'container_handling';
                  const storageType = (selectedInvoice as any).storageType as string | undefined;
                  const isProductBaseStorage = storageType === 'product_base';
                  
                  // Use explicit grid template columns for better control
                  const gridTemplateCols = isStorageInvoice 
                    ? 'grid-cols-[60px_1fr_100px_120px_100px]' 
                    : (isContainerHandling 
                      ? 'grid-cols-[60px_1fr_120px_120px_100px_100px]' 
                      : 'grid-cols-[60px_1fr_100px_120px_100px_100px_100px_100px]');
                  
                  return (
                    <>
                      <div className={`bg-muted p-2 grid ${gridTemplateCols} gap-2 text-sm font-semibold`}>
                        <div>Qty</div>
                        <div>Product</div>
                        <div>{isStorageInvoice ? 'Date' : (isContainerHandling ? 'Receiving Date' : 'Ship Date')}</div>
                        {!isStorageInvoice && !isContainerHandling && (
                          <>
                            <div>SKU</div>
                            <div>Packaging</div>
                          </>
                        )}
                        <div>{isStorageInvoice ? (isProductBaseStorage ? 'Price per Item' : 'Price per Pallet') : 'Unit Price'}</div>
                        <div>Amount</div>
                      </div>
                      {selectedInvoice.items.map((item, idx) => {
                        const dateValue = isContainerHandling && (item as any).receivingDate 
                          ? (item as any).receivingDate 
                          : (((item as any).shipDate) || '-');
                        const productName = (item as any).productName || (item as any).description || "—";
                        const sku = (item as any).sku || "—";
                        const packaging = (item as any).packaging || "—";
                        return (
                          <div key={`${productName}-${idx}`} className={`p-2 grid ${gridTemplateCols} gap-2 text-sm border-t`}>
                            <div>{(item as any).quantity}</div>
                            <div className="truncate" title={productName}>{productName}</div>
                            <div>{dateValue}</div>
                            {!isStorageInvoice && !isContainerHandling && (
                              <>
                                <div className="truncate" title={sku}>{sku}</div>
                                <div>{packaging}</div>
                              </>
                            )}
                            <div className="text-right">${Number((item as any).unitPrice || 0).toFixed(2)}</div>
                            <div className="font-semibold text-right">${Number((item as any).amount || 0).toFixed(2)}</div>
                          </div>
                        );
                      })}
                    </>
                  );
                })()}
              </div>

              {/* Items Cards - Mobile */}
              <div className="sm:hidden space-y-3">
                <h4 className="font-semibold text-sm mb-2">Items</h4>
                {selectedInvoice.items.map((item, idx) => {
                  const isStorageInvoice = (selectedInvoice as any).type === 'storage';
                  const isContainerHandling = (selectedInvoice as any).isContainerHandling || (selectedInvoice as any).type === 'container_handling';
                  const baseProductName = (item as any).productName || (item as any).description || "—";
                  // For shipment invoices, append SKU if available
                  const productName = !isStorageInvoice && !isContainerHandling && (item as any).sku
                    ? `${baseProductName} (SKU: ${(item as any).sku})`
                    : baseProductName;
                  return (
                  <div key={`${productName}-${idx}`} className="border rounded-lg p-3 bg-muted/30 space-y-2">
                    <div className="flex justify-between items-start">
                      <div className="flex-1 min-w-0">
                        <p className="font-semibold text-sm truncate">{productName}</p>
                        <p className="text-xs text-muted-foreground">Qty: {(item as any).quantity}</p>
                      </div>
                      <div className="text-right ml-2">
                        <p className="font-semibold text-sm">${Number((item as any).amount || 0).toFixed(2)}</p>
                        <p className="text-xs text-muted-foreground">
                          {(() => {
                            const invoiceType = (selectedInvoice as any).type;
                            const storageType = (selectedInvoice as any).storageType;
                            if (invoiceType === 'storage') {
                              return storageType === 'product_base' ? 'Price per Item' : 'Price per Pallet';
                            }
                            return 'Unit Price';
                          })()}: ${Number((item as any).unitPrice || 0).toFixed(2)}
                        </p>
                      </div>
                    </div>
                    {(() => {
                      const isStorageInvoice = (selectedInvoice as any).type === 'storage';
                      const isContainerHandling = (selectedInvoice as any).isContainerHandling || (selectedInvoice as any).type === 'container_handling';
                      return (
                        <div className={`grid ${isStorageInvoice || isContainerHandling ? 'grid-cols-1' : 'grid-cols-2'} gap-2 pt-2 border-t text-xs`}>
                          <div>
                            <p className="text-muted-foreground">{isStorageInvoice ? 'Date' : (isContainerHandling ? 'Receiving Date' : 'Ship Date')}</p>
                            <p className="font-medium">
                              {isContainerHandling && (item as any).receivingDate
                                ? (item as any).receivingDate
                                : (((item as any).shipDate) || '-')}
                            </p>
                          </div>
                          {!isStorageInvoice && !isContainerHandling && (
                            <>
                              <div>
                                <p className="text-muted-foreground">SKU</p>
                                <p className="font-medium">{(item as any).sku || "—"}</p>
                              </div>
                              <div>
                                <p className="text-muted-foreground">Packaging</p>
                                <p className="font-medium">{(item as any).packaging || "—"}</p>
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                  );
                })}
              </div>

              {/* Totals */}
              <div className="flex justify-end">
                <div className="w-full sm:w-64 space-y-2">
                  {(() => {
                    const totals = computeInvoiceTotals(selectedInvoice);
                    const discountType = (selectedInvoice as any).discountType as ("amount" | "percent" | undefined);
                    const discountValue = (selectedInvoice as any).discountValue as (number | undefined);
                    const adminCharges = getAdminAdditionalCharges(selectedInvoice);
                    const hasDiscount = totals.discountAmount > 0.009;
                    const discountLabel =
                      discountType === "percent" && typeof discountValue === "number"
                        ? `Discount (${discountValue.toFixed(2)}%)`
                        : "Discount";

                    return (
                      <>
                        <div className="flex justify-between text-xs sm:text-sm">
                          <span>Items Subtotal:</span>
                          <span className="font-semibold">${totals.itemsSubtotal.toFixed(2)}</span>
                        </div>
                        {totals.shipmentAdditionalTotal > 0.0001 && (
                          <div className="flex justify-between text-xs sm:text-sm">
                            <span>Additional Services (shipments):</span>
                            <span className="font-semibold">${totals.shipmentAdditionalTotal.toFixed(2)}</span>
                          </div>
                        )}
                        {adminCharges.length > 0 && (
                          <div className="space-y-1 text-xs sm:text-sm">
                            <span className="text-muted-foreground">Additional Charges:</span>
                            {adminCharges.map((c) => (
                              <div key={c.id} className="flex justify-between pl-2">
                                <span>{c.name}</span>
                                <span className="font-semibold">${c.amount.toFixed(2)}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        <div className="flex justify-between text-xs sm:text-sm">
                          <span>Gross Total:</span>
                          <span className="font-semibold">${totals.grossTotal.toFixed(2)}</span>
                        </div>
                        {hasDiscount && (
                          <div className="flex justify-between text-xs sm:text-sm">
                            <span>{discountLabel}:</span>
                            <span className="font-semibold">-${totals.discountAmount.toFixed(2)}</span>
                          </div>
                        )}
                        {totals.lateFeeAmount > 0.009 && (
                          <div className="flex justify-between text-xs sm:text-sm">
                            <span>Late Fee:</span>
                            <span className="font-semibold text-amber-700">+${totals.lateFeeAmount.toFixed(2)}</span>
                          </div>
                        )}
                      </>
                    );
                  })()}
                  <div className="flex justify-between text-xs sm:text-sm text-muted-foreground">
                    <span>NJ Sales Tax 6.625% - Excluded</span>
                    <span>-</span>
                  </div>
                  <div className="flex justify-between pt-2 border-t font-bold text-base sm:text-lg">
                    <span>Grand Total:</span>
                    <span>${selectedInvoice.grandTotal.toFixed(2)}</span>
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap justify-end gap-2 pt-3 sm:pt-4 border-t">
                {selectedInvoice.status === "pending" && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="text-xs sm:text-sm h-8 sm:h-9"
                    onClick={() => {
                      setIsViewDialogOpen(false);
                      openAdditionalChargesEditor(selectedInvoice);
                    }}
                  >
                    <Plus className="h-3 w-3 sm:h-4 sm:w-4 mr-1" />
                    Additional Charges
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  className="text-xs sm:text-sm h-8 sm:h-9 w-full sm:w-auto"
                  onClick={() => selectedInvoice && handleDownloadInvoice(selectedInvoice)}
                >
                  <Download className="h-3 w-3 sm:h-4 sm:w-4 mr-1 sm:mr-2" />
                  Download PDF
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Discount Dialog */}
      <Dialog open={isDiscountDialogOpen} onOpenChange={(open) => {
        setIsDiscountDialogOpen(open);
        if (!open) {
          unlockChildInvoiceDialog();
          setDiscountInvoice(null);
          setDiscountValue("");
          setDiscountType("amount");
        }
      }}>
        <DialogContent className="max-w-lg z-[100]" onPointerDownOutside={(e) => e.preventDefault()} onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>Apply Discount</DialogTitle>
            <DialogDescription>
              Update an already-generated invoice by applying a discount (amount or percentage). This will update the invoice totals and PDF.
            </DialogDescription>
          </DialogHeader>

          {discountInvoice && (
            <div className="space-y-4">
              <div className="p-3 rounded-lg bg-muted/40 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Invoice</span>
                  <span className="font-medium">{discountInvoice.invoiceNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Gross Total</span>
                  <span className="font-medium">${discountPreview.grossTotal.toFixed(2)}</span>
                </div>
              </div>

              <Tabs value={discountType} onValueChange={(v) => setDiscountType(v as any)} className="w-full">
                <TabsList className="grid grid-cols-2 w-full">
                  <TabsTrigger value="amount">Amount ($)</TabsTrigger>
                  <TabsTrigger value="percent">Percentage (%)</TabsTrigger>
                </TabsList>

                <TabsContent value="amount" className="mt-4">
                  <Label>Discount Amount ($)</Label>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                    placeholder="0.00"
                  />
                </TabsContent>

                <TabsContent value="percent" className="mt-4">
                  <Label>Discount Percentage (%)</Label>
                  <Input
                    type="number"
                    min="0"
                    max="100"
                    step="0.01"
                    value={discountValue}
                    onChange={(e) => setDiscountValue(e.target.value)}
                    placeholder="0"
                  />
                </TabsContent>
              </Tabs>

              <div className="p-3 rounded-lg bg-muted/40 text-sm space-y-1">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Discount</span>
                  <span className="font-medium">-${discountPreview.discountAmount.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Grand Total</span>
                  <span className="font-semibold">${discountPreview.grandTotal.toFixed(2)}</span>
                </div>
              </div>

              <div className="flex gap-2">
                <Button
                  className="flex-1"
                  onClick={handleApplyDiscount}
                  disabled={isApplyingDiscount || !discountInvoice}
                >
                  {isApplyingDiscount ? "Saving..." : "Apply Discount"}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setIsDiscountDialogOpen(false)}
                  disabled={isApplyingDiscount}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Additional Charges Dialog (pending invoices only) */}
      <Dialog
        open={isAdditionalChargesDialogOpen}
        onOpenChange={(open) => {
          setIsAdditionalChargesDialogOpen(open);
          if (!open) {
            unlockChildInvoiceDialog();
            setAdditionalChargesInvoice(null);
            setChargesDraft([]);
            setNewChargeName("");
            setNewChargeAmount("");
          }
        }}
      >
        <DialogContent
          className="max-w-lg max-h-[90vh] overflow-y-auto z-[100]"
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>Additional Charges</DialogTitle>
            <DialogDescription>
              Add custom service charges to this pending invoice. You can remove any charge before saving.
            </DialogDescription>
          </DialogHeader>

          {additionalChargesInvoice && (
            <div className="space-y-4">
              <div className="p-3 rounded-lg bg-muted/40 text-sm space-y-1">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Invoice</span>
                  <span className="font-medium">{additionalChargesInvoice.invoiceNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Preview Grand Total</span>
                  <span className="font-semibold">
                    ${additionalChargesPreview.grandTotal.toFixed(2)}
                  </span>
                </div>
              </div>

              {chargesDraft.length > 0 ? (
                <div className="space-y-2">
                  <Label>Current charges</Label>
                  <ul className="space-y-2">
                    {chargesDraft.map((charge) => (
                      <li
                        key={charge.id}
                        className="flex items-center justify-between gap-2 rounded-lg border p-2 text-sm"
                      >
                        <span className="font-medium truncate">{charge.name}</span>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-semibold">${charge.amount.toFixed(2)}</span>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-destructive"
                            onClick={() => handleRemoveChargeFromDraft(charge.id)}
                            aria-label={`Remove ${charge.name}`}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No additional charges yet.</p>
              )}

              <div className="space-y-2 border-t pt-4">
                <Label>Add charge</Label>
                <Input
                  placeholder="Service name (e.g. Rush handling)"
                  value={newChargeName}
                  onChange={(e) => setNewChargeName(e.target.value)}
                />
                <Input
                  type="number"
                  min="0.01"
                  step="0.01"
                  placeholder="Price ($)"
                  value={newChargeAmount}
                  onChange={(e) => setNewChargeAmount(e.target.value)}
                />
                <Button type="button" variant="outline" size="sm" onClick={handleAddChargeToDraft}>
                  <Plus className="h-4 w-4 mr-1" />
                  Add to list
                </Button>
              </div>

              <div className="flex gap-2">
                <Button
                  className="flex-1"
                  onClick={handleSaveAdditionalCharges}
                  disabled={isSavingAdditionalCharges}
                >
                  {isSavingAdditionalCharges ? "Saving..." : "Save charges"}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setIsAdditionalChargesDialogOpen(false)}
                  disabled={isSavingAdditionalCharges}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Late Fee Dialog */}
      <Dialog open={isLateFeeDialogOpen} onOpenChange={(open) => {
        setIsLateFeeDialogOpen(open);
        if (!open) {
          unlockChildInvoiceDialog();
          setLateFeeInvoice(null);
          setLateFeeAmount("");
          setLateFeeReason("");
        }
      }}>
        <DialogContent className="max-w-lg z-[100]" onPointerDownOutside={(e) => e.preventDefault()} onInteractOutside={(e) => e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>Add Late Fee</DialogTitle>
            <DialogDescription>
              Add a late payment fine to this invoice. The amount will be added to the invoice grand total.
            </DialogDescription>
          </DialogHeader>

          {lateFeeInvoice && (
            <div className="space-y-4">
              <div className="p-3 rounded-lg bg-muted/40 text-sm space-y-1">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Invoice</span>
                  <span className="font-medium">{lateFeeInvoice.invoiceNumber}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Current Total</span>
                  <span className="font-medium">${Number(lateFeeInvoice.grandTotal || 0).toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Existing Late Fee</span>
                  <span className="font-medium">${Number((lateFeeInvoice as any).lateFeeAmount || 0).toFixed(2)}</span>
                </div>
              </div>

              <div className="space-y-2">
                <Label>Late Fee Amount ($)</Label>
                <Input
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={lateFeeAmount}
                  onChange={(e) => setLateFeeAmount(e.target.value)}
                  placeholder="0.00"
                />
              </div>

              <div className="space-y-2">
                <Label>Reason (optional)</Label>
                <Input
                  value={lateFeeReason}
                  onChange={(e) => setLateFeeReason(e.target.value)}
                  placeholder="Late payment fine"
                />
              </div>

              <div className="flex gap-2">
                <Button
                  className="flex-1"
                  onClick={handleApplyLateFee}
                  disabled={isApplyingLateFee || !lateFeeInvoice}
                >
                  {isApplyingLateFee ? "Applying..." : "Apply Late Fee"}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => setIsLateFeeDialogOpen(false)}
                  disabled={isApplyingLateFee}
                >
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

        </TabsContent>

        <TabsContent value="discount-trail" className="mt-0 space-y-3 sm:space-y-6">
          <DiscountTrailPanel
            entries={discountTrailEntries}
            loading={discountTrailLoading}
            showUserColumn
            userFilter={discountTrailUserFilter}
            userFilterOptions={users.map((u) => ({
              id: u.uid,
              label: formatUserDisplayName(u, { showEmail: true }),
            }))}
            onUserFilterChange={setDiscountTrailUserFilter}
          />
        </TabsContent>

        <TabsContent value="commissions" className="mt-0 space-y-3 sm:space-y-6">
          <Card className="min-w-0 overflow-hidden">
            <CardHeader className="p-3 sm:p-6">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                    <DollarSign className="h-4 w-4 sm:h-5 sm:w-5" />
                    Commission Management
                  </CardTitle>
                  <CardDescription className="text-xs sm:text-sm">
                    View and manage commission payments to agents
                  </CardDescription>
                </div>
                <div className="flex flex-wrap gap-1.5 sm:gap-2">
                  <Badge variant="secondary" className="bg-yellow-100 px-2 py-0.5 text-[10px] font-semibold text-yellow-600 sm:px-4 sm:py-2 sm:text-base">
                    Pending: ${pendingCommissions.reduce((sum, c) => sum + (c.commissionAmount || 0), 0).toFixed(2)}
                  </Badge>
                  <Badge variant="default" className="bg-green-100 px-2 py-0.5 text-[10px] font-semibold text-green-600 sm:px-4 sm:py-2 sm:text-base">
                    Paid: ${paidCommissions.reduce((sum, c) => sum + (c.commissionAmount || 0), 0).toFixed(2)}
                  </Badge>
                </div>
              </div>
            </CardHeader>
            <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0">
              <Tabs value={commissionTab} onValueChange={(value) => {
                setCommissionTab(value as "pending" | "paid");
                setCommissionPage(1);
              }} className="w-full">
                <TabsList className="mb-3 grid h-9 w-full grid-cols-2 gap-0.5 p-0.5 sm:mb-6 sm:h-10 sm:p-1">
                  <TabsTrigger value="pending" className="gap-1 px-1 text-[11px] sm:gap-2 sm:px-3 sm:text-sm">
                    <Clock className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                    <span className="sm:hidden">Pending</span>
                    <span className="hidden sm:inline">Pending Commissions</span>
                    <Badge variant="secondary" className="text-[9px] sm:text-xs">{pendingCommissions.length}</Badge>
                  </TabsTrigger>
                  <TabsTrigger value="paid" className="gap-1 px-1 text-[11px] sm:gap-2 sm:px-3 sm:text-sm">
                    <CheckCircle className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                    <span className="sm:hidden">Paid</span>
                    <span className="hidden sm:inline">Paid Commissions</span>
                    <Badge variant="secondary" className="text-[9px] sm:text-xs">{paidCommissions.length}</Badge>
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="pending" className="mt-6">
                  {commissionsLoading ? (
                    <div className="text-center py-12">
                      <p className="text-muted-foreground">Loading commissions...</p>
                    </div>
                  ) : paginatedCommissions.length > 0 ? (
                    <>
                      <div className="space-y-3">
                        {paginatedCommissions.map((commission) => {
                          const client = users.find(u => u.uid === commission.clientId);
                          return (
                            <Card key={commission.id} className="border-yellow-200 bg-yellow-50/50">
                              <CardContent className="p-4">
                                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                                  <div className="flex-1 space-y-2">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <h4 className="font-semibold text-sm sm:text-base">Agent: {commission.agentName}</h4>
                                      <Badge variant="secondary" className="text-xs">Pending</Badge>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs sm:text-sm">
                                      <div>
                                        <span className="text-muted-foreground">Client:</span>
                                        <p className="font-medium">{client?.name || commission.clientName || "Unknown"}</p>
                                      </div>
                                      <div>
                                        <span className="text-muted-foreground">Invoice #:</span>
                                        <p className="font-mono font-medium">{commission.invoiceNumber}</p>
                                      </div>
                                      <div>
                                        <span className="text-muted-foreground">Invoice Amount:</span>
                                        <p className="font-medium">${commission.invoiceAmount.toFixed(2)}</p>
                                      </div>
                                      <div>
                                        <span className="text-muted-foreground">Commission (10%):</span>
                                        <p className="font-bold text-lg text-yellow-700">${commission.commissionAmount.toFixed(2)}</p>
                                      </div>
                                      <div className="sm:col-span-2">
                                        <span className="text-muted-foreground">Created:</span>
                                        <p className="text-xs">{formatDate(commission.createdAt)}</p>
                                      </div>
                                    </div>
                                  </div>
                                  {commissionTab === 'pending' && (
                                    <Button
                                      variant="default"
                                      size="sm"
                                      onClick={() => handleMarkCommissionAsPaid(commission.id, commission)}
                                      className="w-full sm:w-auto bg-green-600 hover:bg-green-700"
                                    >
                                      <CheckCircle className="h-4 w-4 mr-2" />
                                      Mark as Paid
                                    </Button>
                                  )}
                                </div>
                              </CardContent>
                            </Card>
                          );
                        })}
                      </div>
                      
                      {totalCommissionPages > 1 && (
                        <div className="flex items-center justify-between mt-6 pt-4 border-t">
                          <div className="text-sm text-muted-foreground">
                            Showing {commissionStartIndex + 1} to {Math.min(commissionEndIndex, currentCommissions.length)} of {currentCommissions.length} commissions
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setCommissionPage(p => Math.max(1, p - 1))}
                              disabled={commissionPage === 1}
                            >
                              Previous
                            </Button>
                            <span className="text-sm">
                              Page {commissionPage} of {totalCommissionPages}
                            </span>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setCommissionPage(p => Math.min(totalCommissionPages, p + 1))}
                              disabled={commissionPage === totalCommissionPages}
                            >
                              Next
                            </Button>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="text-center py-12">
                      <DollarSign className="h-16 w-16 text-muted-foreground mx-auto mb-4 opacity-50" />
                      <h3 className="text-lg font-semibold mb-2">No {commissionTab === 'pending' ? 'Pending' : 'Paid'} Commissions</h3>
                      <p className="text-muted-foreground">
                        {commissionTab === 'pending' 
                          ? "All commissions have been paid." 
                          : "No commissions have been paid yet."}
                      </p>
                    </div>
                  )}
                </TabsContent>

                <TabsContent value="paid" className="mt-6">
                  {commissionsLoading ? (
                    <div className="text-center py-12">
                      <p className="text-muted-foreground">Loading commissions...</p>
                    </div>
                  ) : paginatedCommissions.length > 0 ? (
                    <>
                      <div className="space-y-3">
                        {paginatedCommissions.map((commission) => {
                          const client = users.find(u => u.uid === commission.clientId);
                          return (
                            <Card key={commission.id} className="border-green-200 bg-green-50/50">
                              <CardContent className="p-4">
                                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                                  <div className="flex-1 space-y-2">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <h4 className="font-semibold text-sm sm:text-base">Agent: {commission.agentName}</h4>
                                      <Badge variant="default" className="text-xs bg-green-600">Paid</Badge>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs sm:text-sm">
                                      <div>
                                        <span className="text-muted-foreground">Client:</span>
                                        <p className="font-medium">{client?.name || commission.clientName || "Unknown"}</p>
                                      </div>
                                      <div>
                                        <span className="text-muted-foreground">Invoice #:</span>
                                        <p className="font-mono font-medium">{commission.invoiceNumber}</p>
                                      </div>
                                      <div>
                                        <span className="text-muted-foreground">Invoice Amount:</span>
                                        <p className="font-medium">${commission.invoiceAmount.toFixed(2)}</p>
                                      </div>
                                      <div>
                                        <span className="text-muted-foreground">Commission (10%):</span>
                                        <p className="font-bold text-lg text-green-700">${commission.commissionAmount.toFixed(2)}</p>
                                      </div>
                                      <div>
                                        <span className="text-muted-foreground">Paid On:</span>
                                        <p className="text-xs">{formatDate(commission.paidAt)}</p>
                                      </div>
                                      <div>
                                        <span className="text-muted-foreground">Created:</span>
                                        <p className="text-xs">{formatDate(commission.createdAt)}</p>
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              </CardContent>
                            </Card>
                          );
                        })}
                      </div>
                      
                      {totalCommissionPages > 1 && (
                        <div className="flex items-center justify-between mt-6 pt-4 border-t">
                          <div className="text-sm text-muted-foreground">
                            Showing {commissionStartIndex + 1} to {Math.min(commissionEndIndex, currentCommissions.length)} of {currentCommissions.length} commissions
                          </div>
                          <div className="flex items-center gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setCommissionPage(p => Math.max(1, p - 1))}
                              disabled={commissionPage === 1}
                            >
                              Previous
                            </Button>
                            <span className="text-sm">
                              Page {commissionPage} of {totalCommissionPages}
                            </span>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setCommissionPage(p => Math.min(totalCommissionPages, p + 1))}
                              disabled={commissionPage === totalCommissionPages}
                            >
                              Next
                            </Button>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="text-center py-12">
                      <DollarSign className="h-16 w-16 text-muted-foreground mx-auto mb-4 opacity-50" />
                      <h3 className="text-lg font-semibold mb-2">No Paid Commissions</h3>
                      <p className="text-muted-foreground">
                        No commissions have been paid yet.
                      </p>
                    </div>
                  )}
                </TabsContent>
              </Tabs>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="email-log" className="mt-0 space-y-3 sm:space-y-6">
          <Card className="min-w-0 overflow-hidden border-2 shadow-lg">
            <CardHeader className="p-3 sm:p-6">
              <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                <Mail className="h-4 w-4 sm:h-5 sm:w-5" />
                Email log
              </CardTitle>
              <CardDescription className="text-xs sm:text-sm">
                Client invoice emails (created, reminders, late fee) — latest 300.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 p-3 pt-0 sm:p-6 sm:pt-0">
              <div className="relative">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Search by email, client, invoice, or subject..."
                  value={emailLogSearch}
                  onChange={(e) => setEmailLogSearch(e.target.value)}
                  className="h-10 pl-10 sm:h-11"
                />
              </div>

              {emailLogsLoading && !emailLogs?.length ? (
                <p className="text-sm text-muted-foreground">Loading email log…</p>
              ) : filteredEmailLogs.length === 0 ? (
                <p className="text-sm text-muted-foreground">No client invoice email logs yet.</p>
              ) : (
                <>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div className="rounded-lg border bg-muted/30 px-3 py-2 text-sm">
                      <span className="text-muted-foreground">Emails shown</span>
                      <div className="text-xl font-semibold">{filteredEmailLogs.length}</div>
                    </div>
                    <div className="rounded-lg border bg-muted/30 px-3 py-2 text-sm">
                      <span className="text-muted-foreground">Recipients</span>
                      <div className="text-xl font-semibold">{emailLogsByRecipient.length}</div>
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-muted/50">
                          <th className="p-2 text-left font-medium">To</th>
                          <th className="p-2 text-left font-medium">Client</th>
                          <th className="p-2 text-left font-medium">Type</th>
                          <th className="p-2 text-left font-medium">Invoice / Subject</th>
                          <th className="p-2 text-left font-medium">Sent</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredEmailLogs.map((log) => (
                          <tr key={log.id} className="border-b last:border-0 hover:bg-muted/30">
                            <td className="p-2">{log.to || "—"}</td>
                            <td className="p-2">{log.clientName || "—"}</td>
                            <td className="p-2">
                              <Badge variant="secondary" className="text-xs">
                                {formatClientEmailLogType(log.type)}
                              </Badge>
                            </td>
                            <td className="max-w-[220px] truncate p-2" title={log.subject || log.invoiceNumber}>
                              {log.invoiceNumber || log.subject || "—"}
                            </td>
                            <td className="p-2 text-muted-foreground">{formatEmailLogSentAt(log.sentAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="space-y-2 rounded-lg border p-3">
                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      Emails per recipient
                    </p>
                    <ul className="space-y-1.5 text-sm">
                      {emailLogsByRecipient
                        .sort((a, b) => b.count - a.count)
                        .map(({ to, count }) => (
                          <li key={to} className="flex items-center justify-between gap-2">
                            <span className="truncate">{to}</span>
                            <Badge variant="outline">{count}</Badge>
                          </li>
                        ))}
                    </ul>
                  </div>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Generate Storage Invoice (Test) */}
      <Dialog open={isStorageTestDialogOpen} onOpenChange={setIsStorageTestDialogOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Generate Storage Invoice (Test)</DialogTitle>
            <DialogDescription>
              Creates a CRM Storage draft for review (does not write PrepCorex client invoices until
              admin syncs from CRM).
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-2">
              <Label>User</Label>
              <Select value={storageTestUserId} onValueChange={setStorageTestUserId}>
                <SelectTrigger>
                  <SelectValue placeholder="Select a user..." />
                </SelectTrigger>
                <SelectContent>
                  {users.map((u) => (
                    <SelectItem key={u.uid} value={u.uid}>
                      {formatUserDisplayName(u, { showEmail: true })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label>Month</Label>
                <Input
                  type="month"
                  value={storageTestMonth}
                  onChange={(e) => setStorageTestMonth(e.target.value)}
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="outline"
                onClick={() => setIsStorageTestDialogOpen(false)}
                disabled={isGeneratingStorageTest}
              >
                Cancel
              </Button>
              <Button
                onClick={handleGenerateStorageTestInvoice}
                disabled={!storageTestUserId || isGeneratingStorageTest}
              >
                {isGeneratingStorageTest ? "Generating..." : "Generate"}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}