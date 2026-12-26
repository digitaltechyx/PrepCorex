"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { useManagedUsers } from "@/hooks/use-managed-users";
import type {
  UserProfile,
  ShipmentRequest,
  InventoryRequest,
  ProductReturn,
  DisposeRequest,
  DisposeBatch,
  DeleteRequest,
  QuarantineRequest,
  InboundTrackingEntry,
  LabelRefundRequest,
  LabelWalletTopupRequest,
  LabelApiFeePaymentRequest,
} from "@/types";
import {
  QUARANTINE_REQUESTS,
  quarantineRequestKindLabel,
  requestSortMs,
} from "@/lib/quarantine-request-ops";
import { LABEL_REFUND_REQUESTS_COLLECTION, formatLabelMoney } from "@/lib/label-refund";
import {
  LABEL_API_FEE_PAYMENT_COLLECTION,
  LABEL_WALLET_TOPUP_COLLECTION,
  formatLabelBillingMoney,
} from "@/lib/label-billing";
import { LabelRefundReviewDialog } from "@/components/admin/label-refund-review-dialog";
import { LabelWalletTopupReviewDialog } from "@/components/admin/label-wallet-topup-review-dialog";
import { LabelApiFeePaymentReviewDialog } from "@/components/admin/label-api-fee-payment-review-dialog";
import { summarizeInboundTrackings, resolveInboundTrackings } from "@/lib/inbound-tracking";
import { db } from "@/lib/firebase";
import { collection, collectionGroup, getDocs, query, where } from "firebase/firestore";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  format,
  startOfDay,
  endOfDay,
  startOfWeek,
  endOfWeek,
  startOfMonth,
  endOfMonth,
  startOfYear,
  endOfYear,
} from "date-fns";
import { canAccessAdminArea, hasRole } from "@/lib/permissions";
import { DatePicker } from "@/components/ui/date-picker";
import { useToast } from "@/hooks/use-toast";
import { useOrganizationLabels } from "@/hooks/use-organization-labels";
import { OrganizationLabelBadge } from "@/components/admin/organization-label-badge";
import { Bell, Truck, Package, RotateCcw, Trash2, Eraser, ShieldAlert, User, Calendar, ChevronRight, ChevronLeft, Loader2, Eye, Tag, Wallet, PackageCheck, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  adminInboundRequestDisplayStatus,
  adminInboundRequestStatusLabel,
  type AdminInboundRequestDisplayStatus,
} from "@/lib/inventory-inbound-display";
import {
  isInboundPartialReceiveRequest,
  pendingReceiveItemFromRequest,
  type PendingReceiveItem,
} from "@/lib/admin-pending-receive";
import { InventoryRequestsManagement } from "@/components/admin/inventory-requests-management";
import { ShipmentRequestsManagement } from "@/components/admin/shipment-requests-management";
import { InboundTrackingDetailDialog } from "@/components/inventory/inbound-tracking-detail-dialog";

type NotificationType =
  | "shipment_request"
  | "inventory_request"
  | "product_return"
  | "dispose_request"
  | "delete_request"
  | "quarantine_request"
  | "label_refund_request"
  | "label_wallet_topup"
  | "label_api_fee";
type StatusFilter =
  | "all"
  | "pending"
  | "partial"
  | "paid"
  | "approved"
  | "confirmed"
  | "rejected"
  | "in_progress"
  | "closed"
  | "cancelled";

type NotificationRow = {
  type: NotificationType;
  id: string;
  userId: string;
  status: string;
  createdAtMs: number;
  title: string;
  subtitle?: string;
  /** Inventory requests only — inbound carrier tracking from client inventory. */
  inboundTrackings?: InboundTrackingEntry[];
  /**
   * Inventory request doc IDs to attach tracking to.
   * Single-line: [requestId]. Multi-line batch notification: all line request IDs.
   */
  inboundLineRequestIds?: string[];
  /** Product inbound v2 lifecycle (inventory requests only). */
  inboundDisplayStatus?: AdminInboundRequestDisplayStatus;
  /** Open inbound approved for partial receive / already partly put away. */
  isInboundPartialReceive?: boolean;
  /** Approved-but-not-received row (receive is handled on approve / Inventory Requests). */
  pendingReceive?: PendingReceiveItem;
  /** Outbound only — dispatched orders are terminal for admin Process button. */
  warehouseDispatchStatus?: string;
  /** Outbound partial fulfill — leftover held lines still open. */
  outboundPartialOpen?: boolean;
};

const STATUS_TAB_VALUES = [
  "all",
  "pending",
  "partial",
  "paid",
  "approved",
  "confirmed",
  "rejected",
  "in_progress",
  "closed",
  "cancelled",
] as const;

function enrichShipmentNotificationRow(
  row: NotificationRow,
  data: ShipmentRequest
): NotificationRow {
  const shipments = Array.isArray(data.shipments) ? data.shipments : [];
  const heldOpen = shipments.some(
    (shipment) =>
      Boolean((shipment as { warehouseLineHeld?: unknown }).warehouseLineHeld) &&
      !Boolean((shipment as { warehouseLineShipped?: unknown }).warehouseLineShipped) &&
      !Boolean((shipment as { warehouseLineRemoved?: unknown }).warehouseLineRemoved)
  );
  return {
    ...row,
    warehouseDispatchStatus: String((data as ShipmentRequest).warehouseDispatchStatus ?? ""),
    outboundPartialOpen: Boolean((data as ShipmentRequest).outboundPartialOpen) || heldOpen,
  };
}

function enrichInventoryNotificationRow(
  row: NotificationRow,
  userId: string,
  requestId: string,
  data: InventoryRequest,
  createdAtMs: number
): NotificationRow {
  const inboundDisplayStatus = adminInboundRequestDisplayStatus(data);
  const pendingReceive = pendingReceiveItemFromRequest(userId, requestId, data, createdAtMs);
  const isInboundPartialReceive = isInboundPartialReceiveRequest(data);
  const batchId = String((data as InventoryRequest & { batchId?: string }).batchId || "").trim();
  const qtyLabel = `Qty: ${(data as InventoryRequest & { requestedQty?: number }).quantity ?? (data as InventoryRequest & { requestedQty?: number }).requestedQuantity ?? "N/A"}`;
  const baseSubtitle =
    isInboundPartialReceive && pendingReceive
      ? pendingReceive.subtitle || qtyLabel
      : row.subtitle || qtyLabel;
  return {
    ...row,
    inboundDisplayStatus,
    isInboundPartialReceive,
    pendingReceive: pendingReceive ?? undefined,
    title: batchId
      ? `Batch line • ${String(data.productName || (data as InventoryRequest & { newProductName?: string }).newProductName || "Inventory").substring(0, 50)}`
      : row.title,
    subtitle: batchId ? `${baseSubtitle} · batch` : baseSubtitle,
  };
}

/** Tab bucket for a notification row. Each inbound batch line is its own row/tab. */
function notificationTabStatus(row: NotificationRow): string {
  if (row.type === "inventory_request") {
    // Partial receive workflow still open.
    if (row.isInboundPartialReceive) return "partial";
    // Approved, waiting on dock receive — keep under Pending so partners see actionable work.
    if (row.inboundDisplayStatus === "pending_receive") return "pending";
    // Normal/partial receive finished (or legacy complete).
    if (row.inboundDisplayStatus === "complete") return "closed";
    if (row.inboundDisplayStatus === "pending") return "pending";
    if (row.inboundDisplayStatus === "rejected") return "rejected";
    if (row.inboundDisplayStatus === "cancelled") return "cancelled";
  }
  const status = normStatus(row.status);
  // Dispose batches still use pending → partial → completed.
  if (row.type === "dispose_request" && status === "partial") return "pending";
  if (row.type === "dispose_request" && status === "completed") return "closed";
  if (row.type === "shipment_request" && row.outboundPartialOpen && status === "confirmed") {
    return "partial";
  }
  return status;
}

function cancelReasonSubtitle(reason: unknown, fallback: string): string {
  const text = typeof reason === "string" ? reason.trim() : "";
  if (!text) return fallback;
  return `Reason: ${text.length > 80 ? `${text.slice(0, 80)}…` : text}`;
}

function normStatus(v: any): string {
  return String(v || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^\w]/g, "")
    .replace(/_+/g, "_");
}

function toMs(v: any): number {
  if (!v) return 0;
  if (typeof v === "string") {
    const t = new Date(v).getTime();
    return Number.isNaN(t) ? 0 : t;
  }
  if (typeof v === "object" && typeof v.seconds === "number") return v.seconds * 1000;
  if (v instanceof Date) return v.getTime();
  return 0;
}

function inRange(ms: number, from?: Date, to?: Date): boolean {
  if (!from && !to) return true;
  const fromMs = from ? new Date(from.getFullYear(), from.getMonth(), from.getDate(), 0, 0, 0, 0).getTime() : null;
  const toMs = to ? new Date(to.getFullYear(), to.getMonth(), to.getDate() + 1, 0, 0, 0, 0).getTime() - 1 : null;
  if (fromMs !== null && ms < fromMs) return false;
  if (toMs !== null && ms > toMs) return false;
  return true;
}

/** Quick date-range presets for the notifications list (local calendar). Week = Monday–Sunday. */
type NotificationDateRangePreset = "all" | "today" | "this_week" | "this_month" | "this_year";

function rangeForDatePreset(preset: Exclude<NotificationDateRangePreset, "all">, now = new Date()): { from: Date; to: Date } {
  switch (preset) {
    case "today":
      return { from: startOfDay(now), to: endOfDay(now) };
    case "this_week":
      return {
        from: startOfWeek(now, { weekStartsOn: 1 }),
        to: endOfWeek(now, { weekStartsOn: 1 }),
      };
    case "this_month":
      return { from: startOfMonth(now), to: endOfMonth(now) };
    case "this_year":
      return { from: startOfYear(now), to: endOfYear(now) };
  }
}

const NOTIFICATION_TYPE_URL_VALUES = new Set<string>([
  "all",
  "shipment_request",
  "inventory_request",
  "product_return",
  "dispose_request",
  "delete_request",
  "quarantine_request",
  "label_refund_request",
  "label_wallet_topup",
  "label_api_fee",
]);

const PERIOD_URL_VALUES = new Set<string>(["all", "today", "this_week", "this_month", "this_year"]);

function isNotificationTypeParam(v: string): v is NotificationType {
  return (
    v === "shipment_request" ||
    v === "inventory_request" ||
    v === "product_return" ||
    v === "dispose_request" ||
    v === "delete_request" ||
    v === "quarantine_request" ||
    v === "label_refund_request" ||
    v === "label_wallet_topup" ||
    v === "label_api_fee"
  );
}

function statusBadgeClass(status: string): string {
  const s = normStatus(status);
  switch (s) {
    case "pending": return "bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-700";
    case "partial": return "bg-orange-100 text-orange-800 border-orange-200 dark:bg-orange-900/30 dark:text-orange-300 dark:border-orange-700";
    case "pending_receive": return "bg-orange-100 text-orange-800 border-orange-200 dark:bg-orange-900/30 dark:text-orange-300 dark:border-orange-700";
    case "approved": case "confirmed": case "closed": return "bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-700";
    case "rejected": case "cancelled": return "bg-red-100 text-red-800 border-red-200 dark:bg-red-900/30 dark:text-red-300 dark:border-red-700";
    case "in_progress": return "bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-900/30 dark:text-blue-300 dark:border-blue-700";
    case "paid": return "bg-violet-100 text-violet-800 border-violet-200 dark:bg-violet-900/30 dark:text-violet-300 dark:border-violet-700";
    default: return "bg-muted text-muted-foreground border-border";
  }
}

const TRACKING_STATUS_CLASS: Record<
  ReturnType<typeof summarizeInboundTrackings>["variant"],
  string
> = {
  none: "bg-slate-100 text-slate-600 border-slate-200",
  pending: "bg-amber-50 text-amber-800 border-amber-200",
  transit: "bg-blue-50 text-blue-800 border-blue-200",
  delivered: "bg-emerald-50 text-emerald-800 border-emerald-200",
  error: "bg-red-50 text-red-800 border-red-200",
  unknown: "bg-slate-100 text-slate-600 border-slate-200",
};

function InventoryRequestTrackingLines({
  trackings,
  onOpenTracking,
}: {
  trackings: InboundTrackingEntry[];
  onOpenTracking?: () => void;
}) {
  if (!trackings.length) return null;
  return (
    <div className="flex flex-col gap-1.5 w-full">
      {trackings.map((t) => {
        const summary = summarizeInboundTrackings([t]);
        return (
          <div
            key={t.id || t.trackingNumber}
            className="flex min-w-0 flex-wrap items-center gap-2 text-xs"
          >
            {onOpenTracking ? (
              <button
                type="button"
                onClick={onOpenTracking}
                className="min-w-0 break-all text-left font-mono text-blue-600 underline-offset-2 hover:underline"
                title="View full tracking trail"
              >
                {t.trackingNumber}
              </button>
            ) : (
              <span className="min-w-0 break-all font-mono text-foreground">
                {t.trackingNumber}
              </span>
            )}
            <Badge
              variant="outline"
              className={cn(
                "text-[10px] font-medium",
                TRACKING_STATUS_CLASS[summary.variant]
              )}
            >
              {summary.label}
            </Badge>
          </div>
        );
      })}
    </div>
  );
}

function typeIcon(type: NotificationType) {
  switch (type) {
    case "shipment_request": return <Truck className="h-4 w-4 shrink-0" />;
    case "inventory_request": return <Package className="h-4 w-4 shrink-0" />;
    case "product_return": return <RotateCcw className="h-4 w-4 shrink-0" />;
    case "dispose_request": return <Trash2 className="h-4 w-4 shrink-0" />;
    case "delete_request": return <Eraser className="h-4 w-4 shrink-0" />;
    case "quarantine_request": return <ShieldAlert className="h-4 w-4 shrink-0" />;
    case "label_refund_request": return <Tag className="h-4 w-4 shrink-0" />;
    case "label_wallet_topup": return <Wallet className="h-4 w-4 shrink-0" />;
    case "label_api_fee": return <Wallet className="h-4 w-4 shrink-0" />;
  }
}

function notificationStatusLabel(row: NotificationRow): string {
  if (row.type === "shipment_request" && row.outboundPartialOpen) {
    return "Partial";
  }
  if (row.type === "inventory_request" && row.isInboundPartialReceive) {
    return "Partial receive";
  }
  if (row.type === "inventory_request" && row.inboundDisplayStatus) {
    if (row.inboundDisplayStatus === "complete") return "Closed";
    return adminInboundRequestStatusLabel(row.inboundDisplayStatus);
  }
  return row.status;
}

function notificationStatusBadgeClass(row: NotificationRow): string {
  if (row.type === "inventory_request" && row.isInboundPartialReceive) {
    return statusBadgeClass("partial");
  }
  if (row.type === "inventory_request" && row.inboundDisplayStatus === "pending_receive") {
    return statusBadgeClass("pending_receive");
  }
  if (row.type === "inventory_request" && row.inboundDisplayStatus === "complete") {
    return statusBadgeClass("closed");
  }
  return statusBadgeClass(row.status);
}

function shipmentNeedsFulfillment(row: NotificationRow): boolean {
  if (row.type !== "shipment_request") return false;
  if (row.outboundPartialOpen) return true;
  if (normStatus(row.status) !== "confirmed") return false;
  return normStatus(row.warehouseDispatchStatus) !== "dispatched";
}

/** Admin can attach Shippo tracking on pending/approved inbound notifications. */
function canAddInboundTrackingFromNotification(row: NotificationRow): boolean {
  if (row.type !== "inventory_request") return false;
  const ids = row.inboundLineRequestIds?.filter(Boolean) ?? [];
  if (ids.length === 0) return false;
  const s = normStatus(row.status);
  return s === "pending" || s === "approved" || s === "partial";
}

/** True when this request type is in a terminal/completed state (hide Process button). */
function isProcessComplete(row: NotificationRow): boolean {
  const s = normStatus(row.status);
  switch (row.type) {
    case "shipment_request":
      if (shipmentNeedsFulfillment(row)) return false;
      return ["closed", "rejected", "cancelled", "paid"].includes(s) || s === "confirmed";
    case "inventory_request":
      // Each batch line is its own row; receive may still be open after approval.
      if (row.inboundDisplayStatus === "pending_receive" || row.isInboundPartialReceive) {
        return false;
      }
      if (row.inboundDisplayStatus === "complete") return true;
      return ["approved", "rejected", "cancelled", "completed"].includes(s);
    case "product_return":
      return ["confirmed", "closed", "rejected", "cancelled"].includes(s);
    case "dispose_request":
      return ["approved", "rejected", "completed", "cancelled"].includes(s);
    case "delete_request":
      return ["approved", "rejected", "cancelled"].includes(s);
    case "quarantine_request":
      // "approved" still needs the warehouse to move the stock, so it stays actionable.
      return ["completed", "rejected", "cancelled"].includes(s);
    case "label_refund_request":
      return ["approved", "rejected", "cancelled"].includes(s);
    case "label_wallet_topup":
      return ["approved", "rejected", "cancelled"].includes(s);
    case "label_api_fee":
      return ["approved", "rejected", "cancelled"].includes(s);
    default:
      return false;
  }
}

export default function AdminNotificationsPage() {
  const { user, userProfile } = useAuth();
  const { toast } = useToast();
  const {
    managedUsers: users,
    managedUserIds,
    loading: usersLoading,
    isPartnerOperator,
  } = useManagedUsers();
  const { showOrgBadges, labelForUser } = useOrganizationLabels();
  // Partner operators = org-scoped sub-admins; use same admin shell gate.
  const canSeeAdminNotifications = canAccessAdminArea(userProfile);
  const managedUserIdsKey = useMemo(() => {
    const ids = users
      .map((u: any) => String(u?.uid || u?.id || "").trim())
      .filter(Boolean)
      .sort();
    return ids.join(",");
  }, [users]);

  const usersById = useMemo(() => {
    const map = new Map<string, UserProfile>();
    users.forEach((u: any) => {
      const id = u?.uid || u?.id;
      if (id) map.set(String(id), u);
    });
    return map;
  }, [users]);

  const NOTIFICATION_ITEMS_PER_PAGE = 10;

  const searchParams = useSearchParams();
  const tabFromUrl = searchParams.get("tab");
  const resolvedTabFromUrl =
    tabFromUrl === "pending_receive"
      ? "partial"
      : tabFromUrl && STATUS_TAB_VALUES.includes(tabFromUrl as (typeof STATUS_TAB_VALUES)[number])
      ? (tabFromUrl as "all" | Exclude<StatusFilter, "all">)
        : null;
  const [activeTab, setActiveTab] = useState<"all" | Exclude<StatusFilter, "all">>(
    resolvedTabFromUrl ?? "pending"
  );

  useEffect(() => {
    if (resolvedTabFromUrl) {
      setActiveTab(resolvedTabFromUrl);
    }
  }, [resolvedTabFromUrl]);

  useEffect(() => {
    if (activeTab !== "pending") setHistoryRequested(true);
  }, [activeTab]);

  const [typeFilter, setTypeFilter] = useState<"all" | NotificationType>("all");
  const [userIdFilter, setUserIdFilter] = useState<string>("all");
  const [dateRangePreset, setDateRangePreset] = useState<NotificationDateRangePreset>("all");
  const [fromDate, setFromDate] = useState<Date | undefined>(undefined);
  const [toDate, setToDate] = useState<Date | undefined>(undefined);

  /** Deep-link filters (e.g. Today Shipped Orders KPI → ?type=shipment_request&user=all&period=today). Only applies when each param is present so ?tab=pending alone is unchanged. */
  const filterParamsKey = [
    searchParams.get("type") ?? "",
    searchParams.get("user") ?? searchParams.get("userId") ?? "",
    searchParams.get("period") ?? "",
  ].join("|");

  useEffect(() => {
    const type = searchParams.get("type");
    if (type !== null && NOTIFICATION_TYPE_URL_VALUES.has(type)) {
      setTypeFilter(type === "all" || !isNotificationTypeParam(type) ? "all" : type);
    }

    const user = searchParams.get("user") ?? searchParams.get("userId");
    if (user !== null) {
      setUserIdFilter(user === "all" || user === "" ? "all" : user);
    }

    const period = searchParams.get("period");
    if (period !== null && PERIOD_URL_VALUES.has(period)) {
      if (period === "all" || period === "") {
        setDateRangePreset("all");
        setFromDate(undefined);
        setToDate(undefined);
      } else {
        const p = period as Exclude<NotificationDateRangePreset, "all">;
        setDateRangePreset(p);
        const { from, to } = rangeForDatePreset(p);
        setFromDate(from);
        setToDate(to);
      }
    }
  }, [filterParamsKey, searchParams]);
  const [notificationPage, setNotificationPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [historyReady, setHistoryReady] = useState(false);
  const [historyRequested, setHistoryRequested] = useState(false);
  const historyReadyRef = useRef(false);
  historyReadyRef.current = historyReady;
  const [notificationsRefreshKey, setNotificationsRefreshKey] = useState(0);
  const [inboundTrackingTarget, setInboundTrackingTarget] = useState<{
    userId: string;
    requestIds: string[];
    productName: string;
    trackings: InboundTrackingEntry[];
  } | null>(null);

  const [shipmentRequests, setShipmentRequests] = useState<NotificationRow[]>([]);
  const [inventoryRequests, setInventoryRequests] = useState<NotificationRow[]>([]);
  const [productReturns, setProductReturns] = useState<NotificationRow[]>([]);
  const [disposeRequests, setDisposeRequests] = useState<NotificationRow[]>([]);
  const [deleteRequests, setDeleteRequests] = useState<NotificationRow[]>([]);
  const [quarantineRequests, setQuarantineRequests] = useState<NotificationRow[]>([]);
  const [labelRefundRequests, setLabelRefundRequests] = useState<NotificationRow[]>([]);
  const [labelWalletTopups, setLabelWalletTopups] = useState<NotificationRow[]>([]);
  const [labelApiFeePayments, setLabelApiFeePayments] = useState<NotificationRow[]>([]);
  const [refundReview, setRefundReview] = useState<{
    userId: string;
    refundRequestId: string;
    viewOnly: boolean;
  } | null>(null);
  const [topupReview, setTopupReview] = useState<{
    userId: string;
    topupRequestId: string;
    viewOnly: boolean;
  } | null>(null);
  const [apiFeeReview, setApiFeeReview] = useState<{
    userId: string;
    paymentRequestId: string;
    viewOnly: boolean;
  } | null>(null);
  const [inventoryReview, setInventoryReview] = useState<{
    userId: string;
    requestId: string;
  } | null>(null);
  const [shipmentReview, setShipmentReview] = useState<{
    userId: string;
    requestId: string;
  } | null>(null);

  const router = useRouter();

  useEffect(() => {
    if (!canSeeAdminNotifications) return;
    // Partner org lists load async — wait so per-user fallback has client UIDs.
    if (usersLoading) return;

    const userIds = managedUserIdsKey
      ? managedUserIdsKey.split(",").filter(Boolean)
      : users
          .map((u: any) => String(u?.uid || u?.id || ""))
          .filter((id) => id && id.trim() !== "");

    let cancelled = false;
    let loadedFullHistory = false;

    const keepPendingVisible =
      shipmentRequests.length > 0 ||
      inventoryRequests.length > 0 ||
      productReturns.length > 0 ||
      disposeRequests.length > 0 ||
      deleteRequests.length > 0 ||
      quarantineRequests.length > 0;

    const run = async () => {
      if (historyRequested) {
        if (!historyReadyRef.current) setLoading(true);
      } else if (!keepPendingVisible) {
        setLoading(true);
        setHistoryReady(false);
      }
      try {
        // White-label partners: Admin SDK list (collectionGroup is blocked by org rules).
        if (isPartnerOperator) {
          if (!user) {
            if (!cancelled) setLoading(false);
            return;
          }
          const token = await user.getIdToken();
          const res = await fetch("/api/admin/notifications", {
            headers: { Authorization: `Bearer ${token}` },
          });
          const data = await res.json().catch(() => ({}));
          if (cancelled) return;
          if (!res.ok) {
            throw new Error(
              typeof data.error === "string" ? data.error : "Failed to load notifications."
            );
          }
          const apiRows = Array.isArray(data.rows) ? data.rows : [];
          const ship: NotificationRow[] = [];
          const inv: NotificationRow[] = [];
          const ret: NotificationRow[] = [];
          const dispose: NotificationRow[] = [];
          for (const raw of apiRows) {
            const type = String(raw.type || "");
            const base: NotificationRow = {
              type: type as NotificationType,
              id: String(raw.id || ""),
              userId: String(raw.userId || ""),
              status: String(raw.status || ""),
              createdAtMs: Number(raw.createdAtMs || 0),
              title: String(raw.title || ""),
              subtitle: raw.subtitle ? String(raw.subtitle) : undefined,
              inboundLineRequestIds:
                type === "inventory_request" ? [String(raw.id || "")] : undefined,
            };
            if (type === "inventory_request") {
              const fakeReq = {
                status: raw.status,
                fulfillmentStatus: raw.fulfillmentStatus,
                inventoryType: raw.inventoryType || "product",
                inboundWorkflowVersion: raw.inboundWorkflowVersion || 2,
                productName: raw.productName,
                quantity: raw.quantity,
                requestedQuantity: raw.quantity,
              } as InventoryRequest;
              inv.push(
                enrichInventoryNotificationRow(
                  base,
                  base.userId,
                  base.id,
                  fakeReq,
                  base.createdAtMs
                )
              );
            } else if (type === "shipment_request") {
              ship.push(base);
            } else if (type === "product_return") {
              ret.push(base);
            } else if (type === "dispose_request") {
              dispose.push(base);
            }
          }
          setShipmentRequests(ship);
          setInventoryRequests(inv);
          setProductReturns(ret);
          setDisposeRequests(dispose);
          setDeleteRequests([]);
          setQuarantineRequests([]);
          setLabelRefundRequests([]);
          setLabelWalletTopups([]);
          setLabelApiFeePayments([]);
          setHistoryReady(true);
          return;
        }

        const managed = new Set(userIds);
        const pendingStatus = ["pending", "Pending"];
        const inventoryPendingStatus = [
          "pending",
          "Pending",
          "pending_approval",
          "Pending Approval",
          "pending approval",
        ];

        let pendingLoadOk = false;
        try {
          if (historyRequested && keepPendingVisible) {
            pendingLoadOk = true;
          } else {
          const [
            shipSnap,
            invPendingSnap,
            invOpenSnap,
            retSnap,
            disposeSnap,
            disposeBatchSnap,
            deleteSnap,
            quarantineSnap,
            refundSnap,
            walletSnap,
            apiFeeSnap,
          ] = await Promise.all([
            getDocs(query(collectionGroup(db, "shipmentRequests"), where("status", "in", pendingStatus))),
            getDocs(
              query(collectionGroup(db, "inventoryRequests"), where("status", "in", inventoryPendingStatus))
            ),
            getDocs(query(collectionGroup(db, "inventoryRequests"), where("fulfillmentStatus", "==", "open"))),
            getDocs(query(collectionGroup(db, "productReturns"), where("status", "in", pendingStatus))),
            getDocs(
              query(
                collectionGroup(db, "disposeRequests"),
                where("status", "in", ["pending", "Pending", "partial", "Partial"])
              )
            ),
            getDocs(
              query(
                collectionGroup(db, "disposeBatches"),
                where("status", "in", ["pending", "Pending", "partial", "Partial"])
              )
            ),
            getDocs(query(collectionGroup(db, "deleteRequests"), where("status", "in", pendingStatus))),
            getDocs(query(collection(db, QUARANTINE_REQUESTS), where("status", "in", pendingStatus))),
            getDocs(
              query(collectionGroup(db, LABEL_REFUND_REQUESTS_COLLECTION), where("status", "in", pendingStatus))
            ),
            getDocs(
              query(collectionGroup(db, LABEL_WALLET_TOPUP_COLLECTION), where("status", "in", pendingStatus))
            ),
            getDocs(
              query(collectionGroup(db, LABEL_API_FEE_PAYMENT_COLLECTION), where("status", "in", pendingStatus))
            ),
          ]);
          if (cancelled) return;

          setShipmentRequests(
            shipSnap.docs
              .map((d) => {
                const userId = d.ref.path.split("/")[1];
                const data = d.data() as any as ShipmentRequest;
                const dateMs = toMs((data as any).requestedAt) || toMs((data as any).date) || 0;
                const shipTo = (data as any).shipTo || "";
                return enrichShipmentNotificationRow(
                  {
                    type: "shipment_request",
                    id: d.id,
                    userId,
                    status: String((data as any).status || ""),
                    createdAtMs: dateMs,
                    title: `Shipment Request • ${shipTo ? shipTo.substring(0, 40) : "N/A"}`,
                    subtitle: `Items: ${(data as any).shipments?.length ?? 0}`,
                  },
                  data
                );
              })
              .filter((row) => managed.has(row.userId))
          );

          const inventoryDocs = new Map<string, (typeof invPendingSnap.docs)[number]>();
          for (const d of [...invPendingSnap.docs, ...invOpenSnap.docs]) {
            inventoryDocs.set(d.ref.path, d);
          }
          setInventoryRequests(
            [...inventoryDocs.values()]
              .map((d) => {
                const userId = d.ref.path.split("/")[1];
                const data = d.data() as InventoryRequest & {
                  trackingNumber?: string;
                  carrier?: string;
                  newProductName?: string;
                  requestedQty?: number;
                  cancellationReason?: string;
                };
                const dateMs = toMs((data as any).requestedAt) || toMs((data as any).addDate) || 0;
                const productName = data.productName || data.newProductName || "Inventory Request";
                const qtyLabel = `Qty: ${data.quantity ?? data.requestedQuantity ?? data.requestedQty ?? "N/A"}`;
                return enrichInventoryNotificationRow(
                  {
                    type: "inventory_request" as const,
                    id: d.id,
                    userId,
                    status: String(data.status || ""),
                    createdAtMs: dateMs,
                    title: `Inventory Request • ${String(productName).substring(0, 50)}`,
                    subtitle: qtyLabel,
                    inboundTrackings: resolveInboundTrackings(data),
                    inboundLineRequestIds: [d.id],
                  },
                  userId,
                  d.id,
                  data,
                  dateMs
                );
              })
              .filter((row) => managed.has(row.userId))
          );

          setProductReturns(
            retSnap.docs
              .map((d) => {
                const data = d.data() as any as ProductReturn;
                return {
                  type: "product_return" as const,
                  id: d.id,
                  userId: d.ref.path.split("/")[1],
                  status: String((data as any).status || ""),
                  createdAtMs: toMs((data as any).createdAt) || toMs((data as any).updatedAt) || 0,
                  title: `Product Return • ${String((data as any).productName || (data as any).newProductName || "Product Return").substring(0, 50)}`,
                  subtitle: `Req: ${(data as any).requestedQuantity ?? "N/A"} | Rec: ${(data as any).receivedQuantity ?? 0}`,
                };
              })
              .filter((row) => managed.has(row.userId))
          );

          setDisposeRequests([
            ...disposeSnap.docs
              .filter((d) => !(d.data() as DisposeRequest).batchId)
              .map((d) => {
                const data = d.data() as any as DisposeRequest;
                return {
                  type: "dispose_request" as const,
                  id: d.id,
                  userId: d.ref.path.split("/")[1],
                  status: String(data.status || ""),
                  createdAtMs: toMs(data.requestedAt) || 0,
                  title: `Dispose Request • ${String(data.productName || "").substring(0, 40)}`,
                  subtitle: `Qty: ${data.quantity ?? 0} • ${(data.reason || "").substring(0, 30)}`,
                };
              }),
            ...disposeBatchSnap.docs.map((d) => {
              const data = d.data() as DisposeBatch;
              return {
                type: "dispose_request" as const,
                id: d.id,
                userId: d.ref.path.split("/")[1],
                status: String(data.status || ""),
                createdAtMs: toMs(data.requestedAt) || 0,
                title: `Dispose Batch • ${Number(data.totalLines || 0).toLocaleString()} lines`,
                subtitle: `${Number(data.pendingLines || 0).toLocaleString()} pending · ${Number(data.approvedLines || 0).toLocaleString()} approved · ${Number(data.rejectedLines || 0).toLocaleString()} rejected`,
              };
            }),
          ].filter((row) => managed.has(row.userId)));

          setDeleteRequests(
            deleteSnap.docs
              .map((d) => {
                const data = d.data() as DeleteRequest;
                return {
                  type: "delete_request" as const,
                  id: d.id,
                  userId: d.ref.path.split("/")[1],
                  status: String(data.status || ""),
                  createdAtMs: toMs(data.requestedAt) || 0,
                  title: `Delete Request • ${String(data.productName || "").substring(0, 40)}`,
                  subtitle: `Qty: ${data.quantity ?? 0} • ${(data.reason || "").substring(0, 30)}`,
                };
              })
              .filter((row) => managed.has(row.userId))
          );

          setQuarantineRequests(
            quarantineSnap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<QuarantineRequest, "id">) }))
              .filter((r) => managed.has(String(r.userId || "")))
              .map((r) => ({
                type: "quarantine_request" as const,
                id: r.id,
                userId: String(r.userId || ""),
                status: String(r.status || ""),
                createdAtMs: requestSortMs(r),
                title: `${quarantineRequestKindLabel(r.kind)} • ${String(r.productName || "").substring(0, 40)}`,
                subtitle: `Qty: ${r.quantity ?? 0} • ${(r.reason || "").substring(0, 30)}`,
              }))
          );

          setLabelRefundRequests(
            refundSnap.docs
              .map((d) => {
                const data = d.data() as Omit<LabelRefundRequest, "id">;
                const uid = String(data.userId || d.ref.parent.parent?.id || "");
                return {
                  type: "label_refund_request" as const,
                  id: d.id,
                  userId: uid,
                  status: String(data.status || ""),
                  createdAtMs: toMs(data.requestedAt) || Number(data.labelGeneratedAtMs) || 0,
                  title: `Label refund • ${formatLabelMoney(data.paymentAmount, data.paymentCurrency)}`,
                  subtitle: data.trackingNumber
                    ? `Tracking ${data.trackingNumber} • ${(data.reason || "").substring(0, 40)}`
                    : (data.reason || "").substring(0, 50),
                };
              })
              .filter((row) => managed.has(row.userId))
          );

          setLabelWalletTopups(
            walletSnap.docs
              .map((d) => {
                const data = d.data() as Omit<LabelWalletTopupRequest, "id">;
                const uid = String(data.userId || d.ref.parent.parent?.id || "");
                return {
                  type: "label_wallet_topup" as const,
                  id: d.id,
                  userId: uid,
                  status: String(data.status || ""),
                  createdAtMs: toMs(data.requestedAt),
                  title: `Wallet top-up${
                    data.claimedAmountCents ? ` • ${formatLabelBillingMoney(data.claimedAmountCents)}` : ""
                  }`,
                  subtitle: (data.note || "Receipt uploaded").substring(0, 50),
                };
              })
              .filter((row) => managed.has(row.userId))
          );

          setLabelApiFeePayments(
            apiFeeSnap.docs
              .map((d) => {
                const data = d.data() as Omit<LabelApiFeePaymentRequest, "id">;
                const uid = String(data.userId || d.ref.parent.parent?.id || "");
                return {
                  type: "label_api_fee" as const,
                  id: d.id,
                  userId: uid,
                  status: String(data.status || ""),
                  createdAtMs: toMs(data.requestedAt),
                  title: `API fee${data.amountCents ? ` • ${formatLabelBillingMoney(data.amountCents)}` : ""}`,
                  subtitle: (
                    data.note ||
                    `${data.cadence === "onetime" ? "One-time" : "Monthly"} · Receipt uploaded`
                  ).substring(0, 50),
                };
              })
              .filter((row) => managed.has(row.userId))
          );

          if (!cancelled) setLoading(false);
            pendingLoadOk = true;
          }
        } catch (pendingErr) {
          console.warn("Notifications: pending-first load failed, waiting for full history.", pendingErr);
        }

        // Pending is the default tab. Full history is ~1,400 docs and is only needed
        // after the admin opens All or another history tab. If the pending read fails,
        // fall through so the page can still load from full history.
        if (!historyRequested && pendingLoadOk) {
          return;
        }
        loadedFullHistory = true;

        let anyFailed = false;

        // Load all notification types in parallel so label refunds aren't stuck
        // behind shipments/inventory/returns (previously sequential, felt very slow).
        await Promise.all([
        // Shipment Requests
        (async () => {
          try {
            const base = collectionGroup(db, "shipmentRequests");
            const q = query(base);
            const snap = await getDocs(q);
            const rows: NotificationRow[] = snap.docs.map((d) => {
              const userId = d.ref.path.split("/")[1];
              const data = d.data() as any as ShipmentRequest;
              const dateMs = toMs((data as any).requestedAt) || toMs((data as any).date) || 0;
              const shipTo = (data as any).shipTo || "";
              return enrichShipmentNotificationRow(
                {
                type: "shipment_request",
                id: d.id,
                userId,
                status: String((data as any).status || ""),
                createdAtMs: dateMs,
                title: `Shipment Request • ${shipTo ? shipTo.substring(0, 40) : "N/A"}`,
                subtitle:
                  String((data as any).status || "").toLowerCase() === "cancelled"
                    ? cancelReasonSubtitle(
                        (data as any).cancellationReason,
                        `Items: ${(data as any).shipments?.length ?? 0}`
                      )
                    : `Items: ${(data as any).shipments?.length ?? 0}`,
                },
                data
              );
            });
            setShipmentRequests(rows);
          } catch (e) {
            // Fallback per-user (avoids collectionGroup limitations)
            anyFailed = true;
            const results = await Promise.all(userIds.map(async (uid) => {
              const base = collection(db, `users/${uid}/shipmentRequests`);
              const q = query(base);
              const snap = await getDocs(q);
              return snap.docs.map((d) => {
                const data = d.data() as any as ShipmentRequest;
                const dateMs = toMs((data as any).requestedAt) || toMs((data as any).date) || 0;
                const shipTo = (data as any).shipTo || "";
                const row: NotificationRow = {
                  type: "shipment_request",
                  id: d.id,
                  userId: uid,
                  status: String((data as any).status || ""),
                  createdAtMs: dateMs,
                  title: `Shipment Request • ${shipTo ? shipTo.substring(0, 40) : "N/A"}`,
                  subtitle:
                    String((data as any).status || "").toLowerCase() === "cancelled"
                      ? cancelReasonSubtitle(
                          (data as any).cancellationReason,
                          `Items: ${(data as any).shipments?.length ?? 0}`
                        )
                      : `Items: ${(data as any).shipments?.length ?? 0}`,
                };
                return enrichShipmentNotificationRow(row, data);
              });
            }));
            setShipmentRequests(results.flat());
          }
        })(),

        // Inventory Requests — each batch line is its own notification (Pending / Partial / Closed).
        (async () => {
          try {
            const base = collectionGroup(db, "inventoryRequests");
            const q = query(base);
            const snap = await getDocs(q);
            const rows: NotificationRow[] = snap.docs.map((d) => {
              const userId = d.ref.path.split("/")[1];
              const data = d.data() as InventoryRequest & {
                trackingNumber?: string;
                carrier?: string;
                newProductName?: string;
                requestedQty?: number;
                cancellationReason?: string;
              };
              const dateMs = toMs((data as any).requestedAt) || toMs((data as any).addDate) || 0;
              const productName = data.productName || data.newProductName || "Inventory Request";
              const qtyLabel = `Qty: ${data.quantity ?? data.requestedQuantity ?? data.requestedQty ?? "N/A"}`;
              return enrichInventoryNotificationRow(
                {
                  type: "inventory_request" as const,
                  id: d.id,
                  userId,
                  status: String(data.status || ""),
                  createdAtMs: dateMs,
                  title: `Inventory Request • ${String(productName).substring(0, 50)}`,
                  subtitle:
                    String(data.status || "").toLowerCase() === "cancelled"
                      ? cancelReasonSubtitle(data.cancellationReason, qtyLabel)
                      : qtyLabel,
                  inboundTrackings: resolveInboundTrackings(data),
                  inboundLineRequestIds: [d.id],
                },
                userId,
                d.id,
                data,
                dateMs
              );
            });
            setInventoryRequests(rows);
          } catch (e) {
            anyFailed = true;
            const results = await Promise.all(
              userIds.map(async (uid) => {
                const snap = await getDocs(query(collection(db, `users/${uid}/inventoryRequests`)));
                return snap.docs.map((d) => {
                  const data = d.data() as InventoryRequest & {
                    trackingNumber?: string;
                    carrier?: string;
                    newProductName?: string;
                    requestedQty?: number;
                    cancellationReason?: string;
                  };
                  return { uid, id: d.id, data };
                });
              })
            );
            const requestRows = results.flat().map(({ uid, id, data }) => {
              const dateMs = toMs((data as any).requestedAt) || toMs((data as any).addDate) || 0;
              const productName = data.productName || data.newProductName || "Inventory Request";
              const qtyLabel = `Qty: ${data.quantity ?? data.requestedQuantity ?? data.requestedQty ?? "N/A"}`;
              const row: NotificationRow = {
                type: "inventory_request",
                id,
                userId: uid,
                status: String(data.status || ""),
                createdAtMs: dateMs,
                title: `Inventory Request • ${String(productName).substring(0, 50)}`,
                subtitle:
                  String(data.status || "").toLowerCase() === "cancelled"
                    ? cancelReasonSubtitle(data.cancellationReason, qtyLabel)
                    : qtyLabel,
                inboundTrackings: resolveInboundTrackings(data),
                inboundLineRequestIds: [id],
              };
              return enrichInventoryNotificationRow(row, uid, id, data, dateMs);
            });
            setInventoryRequests(requestRows);
          }
        })(),

        // Product Returns
        (async () => {
          try {
            const base = collectionGroup(db, "productReturns");
            const q = query(base);
            const snap = await getDocs(q);
            const rows: NotificationRow[] = snap.docs.map((d) => {
              const userId = d.ref.path.split("/")[1];
              const data = d.data() as any as ProductReturn;
              const dateMs = toMs((data as any).createdAt) || toMs((data as any).updatedAt) || 0;
              const productName = (data as any).productName || (data as any).newProductName || "Product Return";
              return {
                type: "product_return",
                id: d.id,
                userId,
                status: String((data as any).status || ""),
                createdAtMs: dateMs,
                title: `Product Return • ${String(productName).substring(0, 50)}`,
                subtitle: `Req: ${(data as any).requestedQuantity ?? "N/A"} | Rec: ${(data as any).receivedQuantity ?? 0}`,
              };
            });
            setProductReturns(rows);
          } catch (e) {
            anyFailed = true;
            const results = await Promise.all(userIds.map(async (uid) => {
              const base = collection(db, `users/${uid}/productReturns`);
              const q = query(base);
              const snap = await getDocs(q);
              return snap.docs.map((d) => {
                const data = d.data() as any as ProductReturn;
                const dateMs = toMs((data as any).createdAt) || toMs((data as any).updatedAt) || 0;
                const productName = (data as any).productName || (data as any).newProductName || "Product Return";
                const row: NotificationRow = {
                  type: "product_return",
                  id: d.id,
                  userId: uid,
                  status: String((data as any).status || ""),
                  createdAtMs: dateMs,
                  title: `Product Return • ${String(productName).substring(0, 50)}`,
                  subtitle: `Req: ${(data as any).requestedQuantity ?? "N/A"} | Rec: ${(data as any).receivedQuantity ?? 0}`,
                };
                return row;
              });
            }));
            setProductReturns(results.flat());
          }
        })(),

        // Dispose Requests + dispose batch submissions
        (async () => {
          try {
            const results = await Promise.all(userIds.map(async (uid) => {
              const base = collection(db, `users/${uid}/disposeRequests`);
              const q = query(base);
              const snap = await getDocs(q);
              return snap.docs
                .filter((d) => !(d.data() as DisposeRequest).batchId)
                .map((d) => {
                const data = d.data() as any as DisposeRequest;
                const dateMs = toMs(data.requestedAt) || 0;
                return {
                  type: "dispose_request" as const,
                  id: d.id,
                  userId: uid,
                  status: String(data.status || ""),
                  createdAtMs: dateMs,
                  title: `Dispose Request • ${String(data.productName || "").substring(0, 40)}`,
                  subtitle: `Qty: ${data.quantity ?? 0} • ${(data.reason || "").substring(0, 30)}`,
                };
              });
            }));
            const batchResults = await Promise.all(userIds.map(async (uid) => {
              const base = collection(db, `users/${uid}/disposeBatches`);
              const snap = await getDocs(query(base));
              return snap.docs.map((d) => {
                const data = d.data() as DisposeBatch;
                const dateMs = toMs(data.requestedAt) || 0;
                return {
                  type: "dispose_request" as const,
                  id: d.id,
                  userId: uid,
                  status: String(data.status || ""),
                  createdAtMs: dateMs,
                  title: `Dispose Batch • ${Number(data.totalLines || 0).toLocaleString()} lines`,
                  subtitle: `${Number(data.pendingLines || 0).toLocaleString()} pending · ${Number(data.approvedLines || 0).toLocaleString()} approved · ${Number(data.rejectedLines || 0).toLocaleString()} rejected`,
                };
              });
            }));
            setDisposeRequests([...results.flat(), ...batchResults.flat()]);
          } catch (e) {
            console.warn("Notifications: Could not fetch dispose requests.", e);
            setDisposeRequests([]);
          }
        })(),

        // Delete Requests (permanent inventory deletion approvals)
        (async () => {
          try {
            const results = await Promise.all(userIds.map(async (uid) => {
              const base = collection(db, `users/${uid}/deleteRequests`);
              const snap = await getDocs(query(base));
              return snap.docs.map((d) => {
                const data = d.data() as DeleteRequest;
                const dateMs = toMs(data.requestedAt) || 0;
                return {
                  type: "delete_request" as const,
                  id: d.id,
                  userId: uid,
                  status: String(data.status || ""),
                  createdAtMs: dateMs,
                  title: `Delete Request • ${String(data.productName || "").substring(0, 40)}`,
                  subtitle: `Qty: ${data.quantity ?? 0} • ${(data.reason || "").substring(0, 30)}`,
                };
              });
            }));
            setDeleteRequests(results.flat());
          } catch (e) {
            console.warn("Notifications: Could not fetch delete requests.", e);
            setDeleteRequests([]);
          }
        })(),

        // Quarantine / release / dispose requests (top-level, scoped to managed users)
        (async () => {
          try {
            const snap = await getDocs(query(collection(db, QUARANTINE_REQUESTS)));
            const managed = new Set(userIds);
            const rows = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<QuarantineRequest, "id">) }))
              .filter((r) => managed.has(String(r.userId || "")))
              .map((r) => ({
                type: "quarantine_request" as const,
                id: r.id,
                userId: String(r.userId || ""),
                status: String(r.status || ""),
                createdAtMs: requestSortMs(r),
                title: `${quarantineRequestKindLabel(r.kind)} • ${String(
                  r.productName || ""
                ).substring(0, 40)}`,
                subtitle: `Qty: ${r.quantity ?? 0} • ${(r.reason || "").substring(0, 30)}`,
              }));
            setQuarantineRequests(rows);
          } catch (e) {
            console.warn("Notifications: Could not fetch quarantine requests.", e);
            setQuarantineRequests([]);
          }
        })(),

        // Label refund requests (Buy Labels) — run in parallel with other types
        (async () => {
          try {
            const snap = await getDocs(query(collectionGroup(db, LABEL_REFUND_REQUESTS_COLLECTION)));
            const managed = new Set(userIds);
            const rows = snap.docs
              .map((d) => {
                const data = d.data() as Omit<LabelRefundRequest, "id">;
                const uid = String(data.userId || d.ref.parent.parent?.id || "");
                return { id: d.id, ...data, userId: uid };
              })
              .filter((r) => managed.has(String(r.userId || "")))
              .map((r) => ({
                type: "label_refund_request" as const,
                id: r.id,
                userId: String(r.userId || ""),
                status: String(r.status || ""),
                createdAtMs: toMs(r.requestedAt) || Number(r.labelGeneratedAtMs) || 0,
                title: `Label refund • ${formatLabelMoney(r.paymentAmount, r.paymentCurrency)}`,
                subtitle: r.trackingNumber
                  ? `Tracking ${r.trackingNumber} • ${(r.reason || "").substring(0, 40)}`
                  : (r.reason || "").substring(0, 50),
              }));
            setLabelRefundRequests(rows);
          } catch (e) {
            console.warn("Notifications: collectionGroup labelRefundRequests failed, using per-user.", e);
            try {
              const results = await Promise.all(userIds.map(async (uid) => {
                const snap = await getDocs(
                  query(collection(db, `users/${uid}/${LABEL_REFUND_REQUESTS_COLLECTION}`))
                );
                return snap.docs.map((d) => {
                  const data = d.data() as Omit<LabelRefundRequest, "id">;
                  return {
                    type: "label_refund_request" as const,
                    id: d.id,
                    userId: uid,
                    status: String(data.status || ""),
                    createdAtMs: toMs(data.requestedAt) || Number(data.labelGeneratedAtMs) || 0,
                    title: `Label refund • ${formatLabelMoney(data.paymentAmount, data.paymentCurrency)}`,
                    subtitle: data.trackingNumber
                      ? `Tracking ${data.trackingNumber} • ${(data.reason || "").substring(0, 40)}`
                      : (data.reason || "").substring(0, 50),
                  };
                });
              }));
              setLabelRefundRequests(results.flat());
            } catch (err) {
              console.warn("Notifications: Could not fetch label refund requests.", err);
              setLabelRefundRequests([]);
            }
          }
        })(),

        // Wallet top-up requests
        (async () => {
          try {
            const snap = await getDocs(query(collectionGroup(db, LABEL_WALLET_TOPUP_COLLECTION)));
            const managed = new Set(userIds);
            const rows = snap.docs
              .map((d) => {
                const data = d.data() as Omit<LabelWalletTopupRequest, "id">;
                const uid = String(data.userId || d.ref.parent.parent?.id || "");
                return { id: d.id, ...data, userId: uid };
              })
              .filter((r) => managed.has(String(r.userId || "")))
              .map((r) => ({
                type: "label_wallet_topup" as const,
                id: r.id,
                userId: String(r.userId || ""),
                status: String(r.status || ""),
                createdAtMs: toMs(r.requestedAt),
                title: `Wallet top-up${
                  r.claimedAmountCents
                    ? ` • ${formatLabelBillingMoney(r.claimedAmountCents)}`
                    : ""
                }`,
                subtitle: (r.note || "Receipt uploaded").substring(0, 50),
              }));
            setLabelWalletTopups(rows);
          } catch (e) {
            console.warn("Notifications: collectionGroup labelWalletTopupRequests failed, using per-user.", e);
            try {
              const results = await Promise.all(
                userIds.map(async (uid) => {
                  const snap = await getDocs(
                    query(collection(db, `users/${uid}/${LABEL_WALLET_TOPUP_COLLECTION}`))
                  );
                  return snap.docs.map((d) => {
                    const data = d.data() as Omit<LabelWalletTopupRequest, "id">;
                    return {
                      type: "label_wallet_topup" as const,
                      id: d.id,
                      userId: uid,
                      status: String(data.status || ""),
                      createdAtMs: toMs(data.requestedAt),
                      title: `Wallet top-up${
                        data.claimedAmountCents
                          ? ` • ${formatLabelBillingMoney(data.claimedAmountCents)}`
                          : ""
                      }`,
                      subtitle: (data.note || "Receipt uploaded").substring(0, 50),
                    };
                  });
                })
              );
              setLabelWalletTopups(results.flat());
            } catch (err) {
              console.warn("Notifications: Could not fetch wallet top-ups.", err);
              setLabelWalletTopups([]);
            }
          }
        })(),

        // Buy Labels API fee payment requests
        (async () => {
          try {
            const snap = await getDocs(query(collectionGroup(db, LABEL_API_FEE_PAYMENT_COLLECTION)));
            const managed = new Set(userIds);
            const rows = snap.docs
              .map((d) => {
                const data = d.data() as Omit<LabelApiFeePaymentRequest, "id">;
                const uid = String(data.userId || d.ref.parent.parent?.id || "");
                return { id: d.id, ...data, userId: uid };
              })
              .filter((r) => managed.has(String(r.userId || "")))
              .map((r) => ({
                type: "label_api_fee" as const,
                id: r.id,
                userId: String(r.userId || ""),
                status: String(r.status || ""),
                createdAtMs: toMs(r.requestedAt),
                title: `API fee${
                  r.amountCents ? ` • ${formatLabelBillingMoney(r.amountCents)}` : ""
                }`,
                subtitle: (r.note || `${r.cadence === "onetime" ? "One-time" : "Monthly"} · Receipt uploaded`).substring(
                  0,
                  50
                ),
              }));
            setLabelApiFeePayments(rows);
          } catch (e) {
            console.warn("Notifications: collectionGroup labelApiFeePaymentRequests failed, using per-user.", e);
            try {
              const results = await Promise.all(
                userIds.map(async (uid) => {
                  const snap = await getDocs(
                    query(collection(db, `users/${uid}/${LABEL_API_FEE_PAYMENT_COLLECTION}`))
                  );
                  return snap.docs.map((d) => {
                    const data = d.data() as Omit<LabelApiFeePaymentRequest, "id">;
                    return {
                      type: "label_api_fee" as const,
                      id: d.id,
                      userId: uid,
                      status: String(data.status || ""),
                      createdAtMs: toMs(data.requestedAt),
                      title: `API fee${
                        data.amountCents ? ` • ${formatLabelBillingMoney(data.amountCents)}` : ""
                      }`,
                      subtitle: (
                        data.note ||
                        `${data.cadence === "onetime" ? "One-time" : "Monthly"} · Receipt uploaded`
                      ).substring(0, 50),
                    };
                  });
                })
              );
              setLabelApiFeePayments(results.flat());
            } catch (err) {
              console.warn("Notifications: Could not fetch API fee payments.", err);
              setLabelApiFeePayments([]);
            }
          }
        })(),
        ]);

        // Note: If anyFailed is true, we used per-user fallback instead of collectionGroup
        // This is expected when collectionGroup queries are blocked by Firestore security rules
        // The fallback works correctly and loads all notifications
        if (anyFailed) {
          console.log("Notifications: Using per-user fallback (collectionGroup queries not available)");
        }
      } catch (err) {
        console.error("Notifications: Error loading notifications.", err);
        if (!cancelled) {
          setShipmentRequests((prev) => (prev.length ? prev : []));
          setInventoryRequests((prev) => (prev.length ? prev : []));
          setProductReturns((prev) => (prev.length ? prev : []));
          setDisposeRequests([]);
          setDeleteRequests([]);
          setQuarantineRequests([]);
          setLabelRefundRequests([]);
          setLabelWalletTopups([]);
          toast({
            variant: "destructive",
            title: "Notifications",
            description: err instanceof Error ? err.message : "Failed to load notifications.",
          });
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          if (historyRequested || isPartnerOperator || loadedFullHistory) setHistoryReady(true);
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    user,
    managedUserIdsKey,
    usersLoading,
    isPartnerOperator,
    canSeeAdminNotifications,
    notificationsRefreshKey,
    historyRequested,
  ]);

  useEffect(() => {
    if (!canSeeAdminNotifications) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        setNotificationsRefreshKey((k) => k + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [canSeeAdminNotifications]);

  const allRows = useMemo(() => {
    const managed = new Set(
      users.map((u: any) => String(u?.uid || u?.id || "")).filter((id) => id.trim() !== "")
    );
    return [
      ...shipmentRequests,
      ...inventoryRequests,
      ...productReturns,
      ...disposeRequests,
      ...deleteRequests,
      ...quarantineRequests,
      ...labelRefundRequests,
      ...labelWalletTopups,
      ...labelApiFeePayments,
    ]
      .filter((r) => managed.has(String(r.userId || "")))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
  }, [
    users,
    shipmentRequests,
    inventoryRequests,
    productReturns,
    disposeRequests,
    deleteRequests,
    quarantineRequests,
    labelRefundRequests,
    labelWalletTopups,
    labelApiFeePayments,
  ]);

  const statusCounts = useMemo(() => {
    const scoped = allRows.filter((r) => {
      if (typeFilter !== "all" && r.type !== typeFilter) return false;
      if (userIdFilter && userIdFilter !== "all" && r.userId !== userIdFilter) return false;
      if (!inRange(r.createdAtMs, fromDate, toDate)) return false;
      return true;
    });
    const counts: Record<string, number> = { all: scoped.length };
    const statuses: Exclude<StatusFilter, "all">[] = [
      "pending",
      "partial",
      "paid",
      "approved",
      "confirmed",
      "rejected",
      "in_progress",
      "closed",
      "cancelled",
    ];
    statuses.forEach((s) => {
      counts[s] = scoped.filter((r) => notificationTabStatus(r) === s).length;
    });
    return counts;
  }, [allRows, fromDate, toDate, typeFilter, userIdFilter]);

  const filteredRows = useMemo(() => {
    const byTab = (r: NotificationRow) =>
      activeTab === "all" ? true : notificationTabStatus(r) === activeTab;
    const byType = (r: NotificationRow) => typeFilter === "all" ? true : r.type === typeFilter;
    const byUser = (r: NotificationRow) => {
      if (!userIdFilter || userIdFilter === "all") return true;
      return r.userId === userIdFilter;
    };
    const byDate = (r: NotificationRow) => inRange(r.createdAtMs, fromDate, toDate);

    return allRows.filter((r) => byTab(r) && byType(r) && byUser(r) && byDate(r));
  }, [activeTab, allRows, fromDate, toDate, typeFilter, userIdFilter]);

  // Reset to page 1 when filters or tab change
  useEffect(() => {
    setNotificationPage(1);
  }, [activeTab, typeFilter, userIdFilter, fromDate, toDate, dateRangePreset]);

  const onDateRangePresetChange = (value: NotificationDateRangePreset) => {
    setDateRangePreset(value);
    if (value === "all") {
      setFromDate(undefined);
      setToDate(undefined);
      return;
    }
    const { from, to } = rangeForDatePreset(value);
    setFromDate(from);
    setToDate(to);
  };

  const paginatedResult = useMemo(() => {
    const totalPages = Math.max(1, Math.ceil(filteredRows.length / NOTIFICATION_ITEMS_PER_PAGE));
    const startIndex = (notificationPage - 1) * NOTIFICATION_ITEMS_PER_PAGE;
    const paginatedRows = filteredRows.slice(startIndex, startIndex + NOTIFICATION_ITEMS_PER_PAGE);
    const endIndex = Math.min(startIndex + NOTIFICATION_ITEMS_PER_PAGE, filteredRows.length);
    return { paginatedRows, totalPages, startIndex, endIndex };
  }, [filteredRows, notificationPage]);

  const openInventoryRequest = (userId: string, requestId: string) => {
    setInventoryReview({ userId, requestId });
  };

  const openShipmentRequest = (userId: string, requestId: string) => {
    setShipmentReview({ userId, requestId });
  };

  const openRequest = (row: NotificationRow, viewOnly: boolean) => {
    if (row.type === "inventory_request") {
      openInventoryRequest(row.userId, row.id);
      return;
    }
    if (row.type === "shipment_request") {
      openShipmentRequest(row.userId, row.id);
      return;
    }
    if (row.type === "label_refund_request") {
      setRefundReview({
        userId: row.userId,
        refundRequestId: row.id,
        viewOnly,
      });
      return;
    }
    if (row.type === "label_wallet_topup") {
      setTopupReview({
        userId: row.userId,
        topupRequestId: row.id,
        viewOnly,
      });
      return;
    }
    if (row.type === "label_api_fee") {
      setApiFeeReview({
        userId: row.userId,
        paymentRequestId: row.id,
        viewOnly,
      });
      return;
    }
    const params = new URLSearchParams({
      userId: row.userId,
      section: "user-requests",
      tab: row.type,
      requestId: row.id,
    });
    if (viewOnly) params.set("view", "1");
    router.push(`/admin/dashboard/inventory?${params.toString()}`);
  };

  const renderList = (rows: NotificationRow[]) => {
    const waitingForHistory = activeTab !== "pending" && !historyReady;
    const visibleRows = waitingForHistory ? [] : rows;
    return (
    <div className="space-y-2 sm:space-y-2">
      {visibleRows.map((r) => {
        const u = usersById.get(r.userId);
        const date = r.createdAtMs ? format(new Date(r.createdAtMs), "PP") : "N/A";
        return (
          <div
            key={`${r.type}-${r.userId}-${r.id}`}
            className={cn(
              "flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3 rounded-xl border bg-card p-3 sm:p-4 shadow-sm transition-shadow hover:shadow-md",
              "min-h-[44px] touch-manipulation"
            )}
          >
            <div className="min-w-0 flex-1 space-y-1.5 sm:space-y-2">
              <div className="flex flex-wrap items-center gap-1.5 gap-y-1 sm:gap-2">
                <span className="text-muted-foreground">{typeIcon(r.type)}</span>
                <span className="min-w-0 flex-1 basis-[min(100%,12rem)] break-words font-semibold text-foreground text-sm sm:basis-auto sm:truncate sm:text-base">{r.title}</span>
                <Badge variant="outline" className={cn("shrink-0 text-xs font-medium border", notificationStatusBadgeClass(r))}>
                  {notificationStatusLabel(r)}
                </Badge>
                <Badge variant="outline" className="shrink-0 text-xs bg-muted/50">
                  {r.type === "shipment_request"
                    ? "Shipment"
                    : r.type === "inventory_request"
                      ? "Inventory"
                      : r.type === "product_return"
                        ? "Return"
                        : r.type === "dispose_request"
                          ? "Dispose"
                          : r.type === "quarantine_request"
                            ? "Quarantine"
                            : r.type === "label_refund_request"
                              ? "Label refund"
                              : r.type === "label_wallet_topup"
                                ? "Wallet top-up"
                                : r.type === "label_api_fee"
                                  ? "API fee"
                                  : "Delete"}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5 min-w-0">
                  <User className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{u?.name || "Unknown"}</span>
                  {showOrgBadges ? (
                    <OrganizationLabelBadge
                      organizationId={u?.organizationId}
                      label={labelForUser(u)}
                    />
                  ) : null}
                </span>
                <span className="flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5 shrink-0" />
                  {date}
                </span>
                {r.subtitle && <span className="w-full sm:w-auto">{r.subtitle}</span>}
              </div>
              {r.type === "inventory_request" && (r.inboundTrackings?.length ?? 0) > 0 ? (
                <InventoryRequestTrackingLines
                  trackings={r.inboundTrackings!}
                  onOpenTracking={() =>
                    setInboundTrackingTarget({
                      userId: r.userId,
                      requestIds: r.inboundLineRequestIds || [],
                      productName: r.title
                        .replace(/^Inventory Request •\s*/i, "")
                        .replace(/^Inbound Batch •\s*/i, "Batch: "),
                      trackings: r.inboundTrackings || [],
                    })
                  }
                />
              ) : null}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:shrink-0">
              {canAddInboundTrackingFromNotification(r) ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-9 shrink-0 gap-1"
                  onClick={() =>
                    setInboundTrackingTarget({
                      userId: r.userId,
                      requestIds: r.inboundLineRequestIds || [],
                      productName: r.title
                        .replace(/^Inventory Request •\s*/i, "")
                        .replace(/^Inbound Batch •\s*/i, "Batch: "),
                      trackings: r.inboundTrackings || [],
                    })
                  }
                >
                  <Plus className="h-4 w-4" />
                  {(r.inboundTrackings?.length ?? 0) > 0
                    ? "Update tracking"
                    : "Add tracking"}
                </Button>
              ) : null}
              {!isProcessComplete(r) ? (
              <Button
                size="sm"
                variant="default"
                className="w-full sm:w-auto min-h-[44px] sm:min-h-9 shrink-0 gap-1"
                  onClick={() => openRequest(r, false)}
                >
                  {r.inboundDisplayStatus === "pending_receive" ||
                  r.isInboundPartialReceive ? (
                    <>
                      <PackageCheck className="h-4 w-4" />
                      Receive
                    </>
                  ) : shipmentNeedsFulfillment(r) ? (
                    <>
                      <Truck className="h-4 w-4" />
                      Fulfill
                    </>
                  ) : (
                    <>
                Process
                <ChevronRight className="h-4 w-4" />
                    </>
                  )}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full sm:w-auto min-h-[44px] sm:min-h-9 shrink-0 gap-1"
                  onClick={() => openRequest(r, true)}
                >
                  <Eye className="h-4 w-4" />
                  View
              </Button>
            )}
            </div>
          </div>
        );
      })}
      {visibleRows.length === 0 && (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          {loading || waitingForHistory ? (
            <Loader2 className="h-10 w-10 animate-spin text-muted-foreground mb-3" />
          ) : (
            <Bell className="h-10 w-10 text-muted-foreground/50 mb-3" />
          )}
          <p className="text-sm text-muted-foreground">
          {loading || waitingForHistory
            ? "Loading..."
            : "No notifications found."}
          </p>
        </div>
      )}
    </div>
    );
  };

  const paginationUI = (activeTab === "pending" || historyReady) &&
    filteredRows.length > NOTIFICATION_ITEMS_PER_PAGE ? (
    <div className="mt-4 flex flex-col items-center justify-between gap-2 border-t pt-3 sm:flex-row sm:gap-3 sm:pt-4">
      <div className="text-center text-xs text-muted-foreground sm:text-left sm:text-sm">
        Showing {paginatedResult.startIndex + 1}–{paginatedResult.endIndex} of {filteredRows.length}
      </div>
      <div className="flex w-full items-center justify-center gap-2 sm:w-auto">
        <Button
          variant="outline"
          size="sm"
          className="min-h-[44px] flex-1 sm:min-h-9 sm:flex-none"
          onClick={() => setNotificationPage((p) => Math.max(1, p - 1))}
          disabled={notificationPage === 1}
        >
          <ChevronLeft className="h-4 w-4" />
          <span className="sm:inline">Prev</span>
        </Button>
        <span className="shrink-0 px-1 text-sm tabular-nums">
          {notificationPage} / {paginatedResult.totalPages}
        </span>
        <Button
          variant="outline"
          size="sm"
          className="min-h-[44px] flex-1 sm:min-h-9 sm:flex-none"
          onClick={() => setNotificationPage((p) => Math.min(paginatedResult.totalPages, p + 1))}
          disabled={notificationPage >= paginatedResult.totalPages}
        >
          <span className="sm:inline">Next</span>
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  ) : null;

  return (
    <div className="min-w-0 space-y-4 pb-24 sm:space-y-6 sm:pb-8">
      <Card className="min-w-0 overflow-hidden border-2 shadow-lg">
        <CardHeader className="bg-gradient-to-r from-indigo-600 via-violet-600 to-purple-600 px-4 py-4 text-white sm:px-6 sm:pb-6 sm:pt-6">
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/20 backdrop-blur-sm sm:h-12 sm:w-12">
                <Bell className="h-5 w-5 sm:h-7 sm:w-7" />
              </div>
              <div className="min-w-0">
                <CardTitle className="text-lg font-bold tracking-tight text-white sm:text-2xl">
                  Notifications
          </CardTitle>
                <CardDescription className="mt-0.5 line-clamp-2 text-xs text-indigo-100 sm:text-sm">
                  Process shipment, inventory, inbound batches, return, dispose & delete requests
                </CardDescription>
              </div>
            </div>
            <Badge variant="secondary" className="w-fit border-white/30 bg-white/20 px-3 py-1.5 text-sm font-semibold text-white">
              Total: {historyReady ? allRows.length : "…"}
            </Badge>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 px-3 pt-3 sm:space-y-5 sm:px-6 sm:pt-5">
          {/* Filters: Type, User, Period preset, manual From/To */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 sm:gap-3 lg:grid-cols-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Type</label>
              <Select value={typeFilter} onValueChange={(v) => setTypeFilter(v as any)}>
                <SelectTrigger className="min-h-[44px] w-full sm:min-h-10">
                  <SelectValue placeholder="Type" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="shipment_request">Shipment Requests</SelectItem>
                  <SelectItem value="inventory_request">Inventory Requests</SelectItem>
                  <SelectItem value="product_return">Product Returns</SelectItem>
                  <SelectItem value="dispose_request">Dispose Requests</SelectItem>
                  <SelectItem value="delete_request">Delete Requests</SelectItem>
                  <SelectItem value="quarantine_request">Quarantine Requests</SelectItem>
                  <SelectItem value="label_refund_request">Label Refunds</SelectItem>
                  <SelectItem value="label_wallet_topup">Wallet top-ups</SelectItem>
                  <SelectItem value="label_api_fee">API fee payments</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">User</label>
              <Select value={userIdFilter} onValueChange={setUserIdFilter}>
                <SelectTrigger className="w-full min-h-[44px] sm:min-h-10">
                  <SelectValue placeholder="All users" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All users</SelectItem>
                  {Array.from(usersById.entries())
                    .sort((a, b) => ((a[1].name || "").toLowerCase()).localeCompare((b[1].name || "").toLowerCase()))
                    .map(([id, u]) => {
                      const orgLabel = showOrgBadges ? labelForUser(u) : null;
                      return (
                      <SelectItem key={id} value={id}>
                        <span className="truncate">
                          {(u.name || "Unknown")}
                          {u.email ? ` (${u.email})` : ""}
                          {orgLabel
                            ? ` · ${
                                String(u.organizationId || "").trim() &&
                                String(u.organizationId).trim() !== "prepcorex"
                                  ? `Org: ${orgLabel}`
                                  : orgLabel
                              }`
                            : ""}
                        </span>
                      </SelectItem>
                      );
                    })}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Period</label>
              <Select value={dateRangePreset} onValueChange={(v) => onDateRangePresetChange(v as NotificationDateRangePreset)}>
                <SelectTrigger className="w-full min-h-[44px] sm:min-h-10">
                  <SelectValue placeholder="Period" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All time</SelectItem>
                  <SelectItem value="today">Today</SelectItem>
                  <SelectItem value="this_week">This week</SelectItem>
                  <SelectItem value="this_month">This month</SelectItem>
                  <SelectItem value="this_year">This year</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:col-span-2 sm:grid-cols-2 sm:gap-2 lg:col-span-3">
              <div className="min-w-0 space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">From</label>
                <DatePicker
                  className="min-h-[44px] sm:min-h-10"
                  date={fromDate}
                  setDate={(d) => {
                    setDateRangePreset("all");
                    setFromDate(d);
                  }}
                />
              </div>
              <div className="min-w-0 space-y-1.5">
                <label className="text-xs font-medium text-muted-foreground">To</label>
                <DatePicker
                  className="min-h-[44px] sm:min-h-10"
                  date={toDate}
                  setDate={(d) => {
                    setDateRangePreset("all");
                    setToDate(d);
                  }}
                />
              </div>
            </div>
          </div>

          {/* Status tabs: swipe horizontally on mobile, wrap on md+ */}
          <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as "all" | Exclude<StatusFilter, "all">)} className="w-full min-w-0">
            <div className="-mx-1 overflow-x-auto overscroll-x-contain rounded-lg border bg-muted/30 p-1 [-ms-overflow-style:none] [scrollbar-width:none] md:mx-0 md:overflow-visible [&::-webkit-scrollbar]:hidden">
              <TabsList className="inline-flex h-auto w-max min-w-full gap-1 bg-transparent p-0 md:flex md:w-full md:flex-wrap md:min-w-0">
                <TabsTrigger value="all" className="min-h-[40px] shrink-0 rounded-md border border-transparent px-2.5 py-2 text-xs sm:px-3 sm:text-sm data-[state=active]:border-slate-300 data-[state=active]:bg-slate-100 data-[state=active]:text-slate-900 data-[state=active]:shadow-sm dark:data-[state=active]:border-slate-700 dark:data-[state=active]:bg-slate-900/40 dark:data-[state=active]:text-slate-100">
                  All <Badge variant="secondary" className="ml-1.5 text-[10px] sm:text-xs">{historyReady ? statusCounts.all : "…"}</Badge>
                </TabsTrigger>
                <TabsTrigger value="pending" className="min-h-[40px] shrink-0 rounded-md border border-transparent px-2.5 py-2 text-xs sm:px-3 sm:text-sm data-[state=active]:border-amber-300 data-[state=active]:bg-amber-100 data-[state=active]:text-amber-900 data-[state=active]:shadow-sm dark:data-[state=active]:border-amber-700 dark:data-[state=active]:bg-amber-900/30 dark:data-[state=active]:text-amber-200">
                  Pending <Badge variant="secondary" className="ml-1.5 text-[10px] sm:text-xs">{loading && (statusCounts.pending ?? 0) === 0 ? "…" : statusCounts.pending ?? 0}</Badge>
                </TabsTrigger>
                <TabsTrigger value="partial" className="min-h-[40px] shrink-0 rounded-md border border-transparent px-2.5 py-2 text-xs sm:px-3 sm:text-sm data-[state=active]:border-orange-300 data-[state=active]:bg-orange-100 data-[state=active]:text-orange-900 data-[state=active]:shadow-sm dark:data-[state=active]:border-orange-700 dark:data-[state=active]:bg-orange-900/30 dark:data-[state=active]:text-orange-200">
                  Partial <Badge variant="secondary" className="ml-1.5 text-[10px] sm:text-xs">{historyReady ? statusCounts.partial ?? 0 : "…"}</Badge>
                </TabsTrigger>
                <TabsTrigger value="approved" className="min-h-[40px] shrink-0 rounded-md border border-transparent px-2.5 py-2 text-xs sm:px-3 sm:text-sm data-[state=active]:border-emerald-300 data-[state=active]:bg-emerald-100 data-[state=active]:text-emerald-900 data-[state=active]:shadow-sm dark:data-[state=active]:border-emerald-700 dark:data-[state=active]:bg-emerald-900/30 dark:data-[state=active]:text-emerald-200">
                  Approved <Badge variant="secondary" className="ml-1.5 text-[10px] sm:text-xs">{historyReady ? statusCounts.approved ?? 0 : "…"}</Badge>
                </TabsTrigger>
                <TabsTrigger value="in_progress" className="min-h-[40px] shrink-0 rounded-md border border-transparent px-2.5 py-2 text-xs sm:px-3 sm:text-sm data-[state=active]:border-blue-300 data-[state=active]:bg-blue-100 data-[state=active]:text-blue-900 data-[state=active]:shadow-sm dark:data-[state=active]:border-blue-700 dark:data-[state=active]:bg-blue-900/30 dark:data-[state=active]:text-blue-200">
                  In Progress <Badge variant="secondary" className="ml-1.5 text-[10px] sm:text-xs">{historyReady ? statusCounts.in_progress ?? 0 : "…"}</Badge>
                </TabsTrigger>
                <TabsTrigger value="confirmed" className="min-h-[40px] shrink-0 rounded-md border border-transparent px-2.5 py-2 text-xs sm:px-3 sm:text-sm data-[state=active]:border-green-300 data-[state=active]:bg-green-100 data-[state=active]:text-green-900 data-[state=active]:shadow-sm dark:data-[state=active]:border-green-700 dark:data-[state=active]:bg-green-900/30 dark:data-[state=active]:text-green-200">
                  Confirmed <Badge variant="secondary" className="ml-1.5 text-[10px] sm:text-xs">{historyReady ? statusCounts.confirmed ?? 0 : "…"}</Badge>
                </TabsTrigger>
                <TabsTrigger value="rejected" className="min-h-[40px] shrink-0 rounded-md border border-transparent px-2.5 py-2 text-xs sm:px-3 sm:text-sm data-[state=active]:border-red-300 data-[state=active]:bg-red-100 data-[state=active]:text-red-900 data-[state=active]:shadow-sm dark:data-[state=active]:border-red-700 dark:data-[state=active]:bg-red-900/30 dark:data-[state=active]:text-red-200">
                  Rejected <Badge variant="secondary" className="ml-1.5 text-[10px] sm:text-xs">{historyReady ? statusCounts.rejected ?? 0 : "…"}</Badge>
                </TabsTrigger>
                <TabsTrigger value="closed" className="min-h-[40px] shrink-0 rounded-md border border-transparent px-2.5 py-2 text-xs sm:px-3 sm:text-sm data-[state=active]:border-zinc-300 data-[state=active]:bg-zinc-100 data-[state=active]:text-zinc-900 data-[state=active]:shadow-sm dark:data-[state=active]:border-zinc-700 dark:data-[state=active]:bg-zinc-900/40 dark:data-[state=active]:text-zinc-200">
                  Closed <Badge variant="secondary" className="ml-1.5 text-[10px] sm:text-xs">{historyReady ? statusCounts.closed ?? 0 : "…"}</Badge>
                </TabsTrigger>
                <TabsTrigger value="cancelled" className="min-h-[40px] shrink-0 rounded-md border border-transparent px-2.5 py-2 text-xs sm:px-3 sm:text-sm data-[state=active]:border-rose-300 data-[state=active]:bg-rose-100 data-[state=active]:text-rose-900 data-[state=active]:shadow-sm dark:data-[state=active]:border-rose-700 dark:data-[state=active]:bg-rose-900/30 dark:data-[state=active]:text-rose-200">
                  Cancelled <Badge variant="secondary" className="ml-1.5 text-[10px] sm:text-xs">{historyReady ? statusCounts.cancelled ?? 0 : "…"}</Badge>
                </TabsTrigger>
                <TabsTrigger value="paid" className="min-h-[40px] shrink-0 rounded-md border border-transparent px-2.5 py-2 text-xs sm:px-3 sm:text-sm data-[state=active]:border-violet-300 data-[state=active]:bg-violet-100 data-[state=active]:text-violet-900 data-[state=active]:shadow-sm dark:data-[state=active]:border-violet-700 dark:data-[state=active]:bg-violet-900/30 dark:data-[state=active]:text-violet-200">
                  Paid <Badge variant="secondary" className="ml-1.5 text-[10px] sm:text-xs">{historyReady ? statusCounts.paid ?? 0 : "…"}</Badge>
                </TabsTrigger>
            </TabsList>
            </div>

            <TabsContent value="all" className="mt-4 focus-visible:outline-none">
              {renderList(paginatedResult.paginatedRows)}
              {paginationUI}
            </TabsContent>
            <TabsContent value="pending" className="mt-4 focus-visible:outline-none">
              {renderList(paginatedResult.paginatedRows)}
              {paginationUI}
            </TabsContent>
            <TabsContent value="partial" className="mt-4 focus-visible:outline-none">
              {renderList(paginatedResult.paginatedRows)}
              {paginationUI}
            </TabsContent>
            <TabsContent value="approved" className="mt-4 focus-visible:outline-none">
              {renderList(paginatedResult.paginatedRows)}
              {paginationUI}
            </TabsContent>
            <TabsContent value="in_progress" className="mt-4 focus-visible:outline-none">
              {renderList(paginatedResult.paginatedRows)}
              {paginationUI}
            </TabsContent>
            <TabsContent value="confirmed" className="mt-4 focus-visible:outline-none">
              {renderList(paginatedResult.paginatedRows)}
              {paginationUI}
            </TabsContent>
            <TabsContent value="rejected" className="mt-4 focus-visible:outline-none">
              {renderList(paginatedResult.paginatedRows)}
              {paginationUI}
            </TabsContent>
            <TabsContent value="closed" className="mt-4 focus-visible:outline-none">
              {renderList(paginatedResult.paginatedRows)}
              {paginationUI}
            </TabsContent>
            <TabsContent value="cancelled" className="mt-4 focus-visible:outline-none">
              {renderList(paginatedResult.paginatedRows)}
              {paginationUI}
            </TabsContent>
            <TabsContent value="paid" className="mt-4 focus-visible:outline-none">
              {renderList(paginatedResult.paginatedRows)}
              {paginationUI}
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>

      {inventoryReview ? (
        <InventoryRequestsManagement
          key={`${inventoryReview.userId}:${inventoryReview.requestId}`}
          selectedUser={usersById.get(inventoryReview.userId) ?? null}
          initialRequestId={inventoryReview.requestId}
          standaloneMode
          onStandaloneClose={() => setInventoryReview(null)}
          onStandaloneResolved={() => setNotificationsRefreshKey((k) => k + 1)}
        />
      ) : null}

      {shipmentReview ? (
        <ShipmentRequestsManagement
          key={`${shipmentReview.userId}:${shipmentReview.requestId}`}
          selectedUser={usersById.get(shipmentReview.userId) ?? null}
          initialRequestId={shipmentReview.requestId}
          standaloneMode
          onStandaloneClose={() => setShipmentReview(null)}
          onStandaloneResolved={() => setNotificationsRefreshKey((k) => k + 1)}
        />
      ) : null}

      {inboundTrackingTarget ? (
        <InboundTrackingDetailDialog
          open={Boolean(inboundTrackingTarget)}
          onOpenChange={(open) => {
            if (!open) setInboundTrackingTarget(null);
          }}
          userId={inboundTrackingTarget.userId}
          requestIds={inboundTrackingTarget.requestIds}
          productName={inboundTrackingTarget.productName}
          trackings={inboundTrackingTarget.trackings}
          allowAdminEdit
          onTrackingsUpdated={(next) => {
            setInboundTrackingTarget((prev) =>
              prev ? { ...prev, trackings: next } : prev
            );
            setNotificationsRefreshKey((k) => k + 1);
          }}
        />
      ) : null}

      <LabelRefundReviewDialog
        open={Boolean(refundReview)}
        userId={refundReview?.userId ?? null}
        refundRequestId={refundReview?.refundRequestId ?? null}
        viewOnly={refundReview?.viewOnly}
        onOpenChange={(open) => {
          if (!open) setRefundReview(null);
        }}
        onResolved={() => setNotificationsRefreshKey((k) => k + 1)}
      />
      <LabelWalletTopupReviewDialog
        open={Boolean(topupReview)}
        userId={topupReview?.userId ?? null}
        topupRequestId={topupReview?.topupRequestId ?? null}
        viewOnly={topupReview?.viewOnly}
        onOpenChange={(open) => {
          if (!open) setTopupReview(null);
        }}
        onResolved={() => setNotificationsRefreshKey((k) => k + 1)}
      />
      <LabelApiFeePaymentReviewDialog
        open={Boolean(apiFeeReview)}
        userId={apiFeeReview?.userId ?? null}
        paymentRequestId={apiFeeReview?.paymentRequestId ?? null}
        viewOnly={apiFeeReview?.viewOnly}
        onOpenChange={(open) => {
          if (!open) setApiFeeReview(null);
        }}
        onResolved={() => setNotificationsRefreshKey((k) => k + 1)}
      />
    </div>
  );
}

