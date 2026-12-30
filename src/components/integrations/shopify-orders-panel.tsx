"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { format } from "date-fns";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { useManagedUsers } from "@/hooks/use-managed-users";
import { hasRole } from "@/lib/permissions";
import { formatUserDisplayName } from "@/lib/format-user-display";
import type { AdminShopifyOrder } from "@/lib/shopify-admin-orders";
import type { UserProfile } from "@/types";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  normalizeShippoCountry,
  normalizeShippoState,
  US_STATES,
} from "@/lib/location-shipping-address";
import { ShopifyOrderDetailBody } from "@/components/integrations/shopify-order-detail";
import { ShopifyOrderStatusBadges } from "@/components/integrations/shopify-order-status-badges";
import { ShopifyOrdersCsvDownload } from "@/components/integrations/shopify-orders-csv-download";
import { ShopifyCreateLabelDialog } from "@/components/admin/shopify-create-label-dialog";
import { ShopifyLabelSourceDialog } from "@/components/admin/shopify-label-source-dialog";
import { ShopifyQuickFulfillDialog } from "@/components/admin/shopify-quick-fulfill-dialog";
import {
  saveBuyLabelPrefillFromShopifyOrder,
  clearShopifyLabelFulfillHandoff,
  loadShopifyLabelFulfillHandoff,
  type ShopifyLabelFulfillHandoff,
} from "@/lib/shopify-order-buy-label-prefill";
import {
  isShopifyOrderCancelled,
  isShopifyOrderPaid,
  isShopifyOrderRefunded,
  isShopifyOrderUnpaid,
} from "@/lib/shopify-order-status";
import { isPendingShopifyNormalizedOrder } from "@/lib/marketplace-pending-orders";
import {
  ChevronsUpDown,
  Eye,
  Loader2,
  Mail,
  Package,
  RefreshCw,
  Search,
  ShoppingBag,
  Tag,
  Truck,
  Users,
  X,
} from "lucide-react";

type FulfillmentFilter = "all" | "unfulfilled" | "fulfilled";
type CancelledFilter = "all" | "cancelled" | "refunded";
type PaymentFilter = "all" | "paid" | "unpaid";

function formatWhen(raw?: string | null) {
  if (!raw) return "—";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return format(d, "PPp");
}

function formatMoney(amount?: string | null, currency?: string | null) {
  if (!amount) return "—";
  return currency ? `${currency} ${amount}` : amount;
}

function startOfDay(isoDate: string): Date | null {
  if (!isoDate) return null;
  const d = new Date(`${isoDate}T00:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function endOfDay(isoDate: string): Date | null {
  if (!isoDate) return null;
  const d = new Date(`${isoDate}T23:59:59.999`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function orderShipStateCode(order: AdminShopifyOrder): string {
  const province = order.shippingAddress?.province?.trim();
  if (!province) return "";
  const country = normalizeShippoCountry(order.shippingAddress?.country || undefined) || "US";
  return normalizeShippoState(province, country === "CA" ? "CA" : "US");
}

const US_STATE_LABEL = new Map(US_STATES.map((s) => [s.value, s.label]));

export function ShopifyOrdersPanel() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlUserId = searchParams.get("userId")?.trim() || "";
  const userFilter = urlUserId && urlUserId !== "all" ? urlUserId : "all";

  const { user } = useAuth();
  const { toast } = useToast();
  const { managedUsers: users, loading: usersLoading } = useManagedUsers();

  const [orders, setOrders] = useState<AdminShopifyOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [testingOrderEmail, setTestingOrderEmail] = useState(false);

  const [search, setSearch] = useState("");
  const [fulfillmentFilter, setFulfillmentFilter] = useState<FulfillmentFilter>("all");
  const [cancelledFilter, setCancelledFilter] = useState<CancelledFilter>("all");
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>("all");
  const [shopFilter, setShopFilter] = useState("all");
  const [stateFilters, setStateFilters] = useState<string[]>([]);
  const [statePickerOpen, setStatePickerOpen] = useState(false);
  const [stateSearch, setStateSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 10;

  const [userDialogOpen, setUserDialogOpen] = useState(false);
  const [userSearchQuery, setUserSearchQuery] = useState("");
  const [detailsOrder, setDetailsOrder] = useState<AdminShopifyOrder | null>(null);

  const [fulfillDialogOpen, setFulfillDialogOpen] = useState(false);
  const [fulfillOrder, setFulfillOrder] = useState<AdminShopifyOrder | null>(null);
  const [labelFulfillHandoff, setLabelFulfillHandoff] =
    useState<ShopifyLabelFulfillHandoff | null>(null);

  const [labelSourceDialogOpen, setLabelSourceDialogOpen] = useState(false);
  const [shopifyLabelDialogOpen, setShopifyLabelDialogOpen] = useState(false);
  const [labelOrder, setLabelOrder] = useState<AdminShopifyOrder | null>(null);

  const selectableUsers = useMemo(
    () =>
      users
        .filter((u) => hasRole(u, "user") || hasRole(u, "commission_agent"))
        .filter((u) => u.status === "approved" || !u.status)
        .filter((u) => u.status !== "deleted")
        .sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [users]
  );

  const selectedUser = useMemo(() => {
    if (userFilter === "all") return null;
    return selectableUsers.find((u) => u.uid === userFilter) || null;
  }, [userFilter, selectableUsers]);

  const filteredClients = useMemo(() => {
    const q = userSearchQuery.trim().toLowerCase();
    if (!q) return selectableUsers;
    return selectableUsers.filter((u) => {
      const name = formatUserDisplayName(u).toLowerCase();
      const email = String(u.email || "").toLowerCase();
      const clientId = String(u.clientId || "").toLowerCase();
      return name.includes(q) || email.includes(q) || clientId.includes(q);
    });
  }, [selectableUsers, userSearchQuery]);

  const handleUserSelect = (profile: UserProfile | null) => {
    if (!profile) {
      router.push("/admin/dashboard/shopify-orders?userId=all");
    } else {
      router.push(`/admin/dashboard/shopify-orders?userId=${encodeURIComponent(profile.uid)}`);
    }
    setUserDialogOpen(false);
    setUserSearchQuery("");
    setShopFilter("all");
  };

  const fetchOrders = useCallback(
    async (source: "cache" | "live" = "cache") => {
      if (!user) return;
      setLoading(true);
      try {
        const token = await user.getIdToken();
        const params = new URLSearchParams({
          userId: userFilter,
          source,
        });
        const res = await fetch(`/api/admin/shopify/orders?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(
            [data.error, ...(Array.isArray(data.errors) ? data.errors.slice(0, 2) : [])]
              .filter(Boolean)
              .join(" — ") || "Failed to load orders"
          );
        }
        setOrders(Array.isArray(data.orders) ? data.orders : []);
        if (source === "live" && Array.isArray(data.errors) && data.errors.length) {
          toast({
            variant: "destructive",
            title: "Some stores could not sync",
            description: data.errors.slice(0, 2).join("; "),
          });
        }
      } catch (e) {
        toast({
          variant: "destructive",
          title: "Error",
          description: e instanceof Error ? e.message : "Failed to load Shopify orders.",
        });
        setOrders([]);
      } finally {
        setLoading(false);
      }
    },
    [user, userFilter, toast]
  );

  useEffect(() => {
    void fetchOrders("cache");
  }, [fetchOrders]);

  // Return from PrepCorex Buy Labels → open Quick Fulfill with tracking/product/label price.
  useEffect(() => {
    const orderId = searchParams.get("quickFulfillOrderId")?.trim() || "";
    if (!orderId || loading || orders.length === 0) return;

    const handoff = loadShopifyLabelFulfillHandoff();
    const match =
      orders.find(
        (o) =>
          o.id === orderId &&
          (!handoff?.ownerUserId || o.ownerUserId === handoff.ownerUserId) &&
          (!urlUserId || urlUserId === "all" || o.ownerUserId === urlUserId)
      ) || orders.find((o) => o.id === orderId);

    if (!match) return;

    setLabelFulfillHandoff(
      handoff && handoff.orderId === orderId
        ? handoff
        : {
            ownerUserId: match.ownerUserId,
            orderId: match.id,
            orderName: match.name || `#${match.orderNumber}`,
            shop: match.shop,
          }
    );
    setFulfillOrder(match);
    setFulfillDialogOpen(true);
    clearShopifyLabelFulfillHandoff();

    const params = new URLSearchParams(searchParams.toString());
    params.delete("quickFulfillOrderId");
    const next = params.toString();
    router.replace(
      next ? `/admin/dashboard/shopify-orders?${next}` : "/admin/dashboard/shopify-orders",
      { scroll: false }
    );
  }, [orders, loading, searchParams, urlUserId, router]);

  const syncFromShopify = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!user) return;
      const silent = options?.silent === true;
      setSyncing(true);
      try {
        const token = await user.getIdToken();
        const res = await fetch("/api/admin/shopify/orders", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ userId: userFilter }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Sync failed");
        setOrders(Array.isArray(data.orders) ? data.orders : []);
        try {
          sessionStorage.setItem(
            `prepcorex:admin-shopify-orders-sync:${userFilter}`,
            String(Date.now())
          );
        } catch {
          /* ignore */
        }
        if (!silent) {
          toast({
            title: "Shopify synced",
            description: `${data.orders?.length ?? 0} orders from ${data.syncedUsers ?? 0} client(s)`,
          });
        }
        if (Array.isArray(data.errors) && data.errors.length) {
          toast({
            variant: "destructive",
            title: "Some clients had errors",
            description: data.errors.slice(0, 2).join("; "),
          });
        }
      } catch (e) {
        toast({
          variant: "destructive",
          title: "Sync failed",
          description: e instanceof Error ? e.message : "Could not sync Shopify orders.",
        });
      } finally {
        setSyncing(false);
      }
    },
    [user, userFilter, toast]
  );

  // Auto-sync from Shopify when the admin page opens / client filter changes.
  // Throttle ~90s so revisiting the page quickly does not hammer every store.
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const run = async () => {
      let shouldSync = true;
      try {
        const raw = sessionStorage.getItem(
          `prepcorex:admin-shopify-orders-sync:${userFilter}`
        );
        if (raw) {
          const ageMs = Date.now() - Number(raw);
          if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 90_000) {
            shouldSync = false;
          }
        }
      } catch {
        shouldSync = true;
      }
      if (!shouldSync || cancelled) return;
      await syncFromShopify({ silent: true });
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [user, userFilter, syncFromShopify]);

  const handleSync = async () => {
    await syncFromShopify({ silent: false });
  };

  const handleTestOrderEmail = async () => {
    if (!user) return;
    setTestingOrderEmail(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/admin/shopify/test-order-email", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to send test email");
      }
      toast({
        title: "Test email sent",
        description: `Check ${data.to || "info@prepservicesfba.com"} for the sample Shopify order email.`,
      });
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Test email failed",
        description: e instanceof Error ? e.message : "Could not send test email.",
      });
    } finally {
      setTestingOrderEmail(false);
    }
  };

  const shopOptions = useMemo(() => {
    const set = new Set<string>();
    for (const o of orders) {
      if (o.shop) set.add(o.shop);
    }
    return Array.from(set).sort();
  }, [orders]);

  const stateOrderCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const o of orders) {
      const code = orderShipStateCode(o);
      if (!code || !US_STATE_LABEL.has(code)) continue;
      counts.set(code, (counts.get(code) || 0) + 1);
    }
    return counts;
  }, [orders]);

  const statePickerOptions = useMemo(() => {
    const q = stateSearch.trim().toLowerCase();
    return US_STATES.filter((s) => {
      if (!q) return true;
      return (
        s.value.toLowerCase().includes(q) ||
        s.label.toLowerCase().includes(q)
      );
    }).sort((a, b) => {
      const aCount = stateOrderCounts.get(a.value) || 0;
      const bCount = stateOrderCounts.get(b.value) || 0;
      if (aCount !== bCount) return bCount - aCount;
      return a.label.localeCompare(b.label);
    });
  }, [stateOrderCounts, stateSearch]);

  const stateFilterLabel = useMemo(() => {
    if (stateFilters.length === 0) return "All states";
    if (stateFilters.length === 1) {
      const code = stateFilters[0];
      return `${US_STATE_LABEL.get(code) || code} (${code})`;
    }
    return `${stateFilters.length} states`;
  }, [stateFilters]);

  const toggleStateFilter = (code: string) => {
    setStateFilters((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]
    );
  };

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const from = startOfDay(dateFrom);
    const to = endOfDay(dateTo);
    const selectedStates = new Set(stateFilters);

    const filtered = orders.filter((o) => {
      if (shopFilter !== "all" && o.shop !== shopFilter) return false;

      if (paymentFilter === "paid" && !isShopifyOrderPaid(o)) return false;
      if (paymentFilter === "unpaid" && !isShopifyOrderUnpaid(o)) return false;

      if (cancelledFilter === "cancelled" && !isShopifyOrderCancelled(o)) return false;
      if (cancelledFilter === "refunded" && !isShopifyOrderRefunded(o)) return false;

      if (fulfillmentFilter === "unfulfilled" && !isPendingShopifyNormalizedOrder(o)) {
        return false;
      }
      if (fulfillmentFilter === "fulfilled") {
        const fs = String(o.fulfillmentStatus || "").trim().toLowerCase();
        if (fs !== "fulfilled" || isShopifyOrderCancelled(o)) return false;
      }

      if (selectedStates.size > 0) {
        const code = orderShipStateCode(o);
        if (!code || !selectedStates.has(code)) return false;
      }

      if (from || to) {
        const raw = o.createdAt;
        if (!raw) return false;
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) return false;
        if (from && d < from) return false;
        if (to && d > to) return false;
      }

      if (!q) return true;
      const hay = [
        o.name,
        o.orderNumber,
        o.id,
        o.email,
        o.customerName,
        o.ownerName,
        o.ownerClientId,
        o.ownerEmail,
        o.shopName,
        o.shop,
        o.note,
        o.tags,
        ...o.trackingNumbers,
        ...o.lineItems.flatMap((li) => [li.title, li.sku, li.variantTitle]),
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });

    return filtered.sort((a, b) => {
      const aMs = a.createdAt ? Date.parse(a.createdAt) : 0;
      const bMs = b.createdAt ? Date.parse(b.createdAt) : 0;
      return (Number.isNaN(bMs) ? 0 : bMs) - (Number.isNaN(aMs) ? 0 : aMs);
    });
  }, [
    orders,
    search,
    fulfillmentFilter,
    cancelledFilter,
    paymentFilter,
    shopFilter,
    stateFilters,
    dateFrom,
    dateTo,
  ]);

  // Same rules as Marketplace sidebar Shopify badge.
  const unfulfilledCount = orders.filter((o) => isPendingShopifyNormalizedOrder(o)).length;
  const fulfilledCount = orders.filter((o) => o.fulfillmentStatus === "fulfilled").length;
  const cancelledCount = orders.filter((o) => isShopifyOrderCancelled(o)).length;
  const refundedCount = orders.filter((o) => isShopifyOrderRefunded(o)).length;

  const hasActiveFilters =
    search.trim() !== "" ||
    fulfillmentFilter !== "all" ||
    cancelledFilter !== "all" ||
    paymentFilter !== "all" ||
    shopFilter !== "all" ||
    stateFilters.length > 0 ||
    dateFrom !== "" ||
    dateTo !== "" ||
    userFilter !== "all";

  const clearFilters = () => {
    setSearch("");
    setFulfillmentFilter("all");
    setCancelledFilter("all");
    setPaymentFilter("all");
    setShopFilter("all");
    setStateFilters([]);
    setStateSearch("");
    setDateFrom("");
    setDateTo("");
    setCurrentPage(1);
    if (userFilter !== "all") router.push("/admin/dashboard/shopify-orders?userId=all");
  };

  useEffect(() => {
    setCurrentPage(1);
  }, [
    search,
    fulfillmentFilter,
    cancelledFilter,
    paymentFilter,
    shopFilter,
    stateFilters,
    dateFrom,
    dateTo,
    userFilter,
  ]);

  const totalPages = Math.max(1, Math.ceil(visible.length / itemsPerPage));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * itemsPerPage;
  const endIndex = startIndex + itemsPerPage;
  const pagedOrders = visible.slice(startIndex, endIndex);

  const openFulfillDialog = (order: AdminShopifyOrder) => {
    setLabelFulfillHandoff(null);
    setFulfillOrder(order);
    setFulfillDialogOpen(true);
  };

  const openLabelFlow = (order: AdminShopifyOrder) => {
    setLabelOrder(order);
    setLabelSourceDialogOpen(true);
  };

  const handleChooseShopifyLabel = () => {
    setLabelSourceDialogOpen(false);
    setShopifyLabelDialogOpen(true);
  };

  const handleChoosePrepCorexLabel = () => {
    if (!labelOrder) return;
    const saved = saveBuyLabelPrefillFromShopifyOrder(labelOrder);
    setLabelSourceDialogOpen(false);
    if (!saved) {
      toast({
        variant: "destructive",
        title: "Could not open Buy Labels",
        description: "Missing Shopify order or client reference. Try syncing orders and open Label again.",
      });
      return;
    }
    const hasShipTo =
      Boolean(labelOrder.shippingAddress?.address1?.trim()) ||
      Boolean(labelOrder.billingAddress?.address1?.trim());
    if (!hasShipTo) {
      toast({
        title: "No shipping address on order",
        description:
          "Order details will still show on Buy Labels — enter the ship-to address manually.",
      });
    }
    router.push("/admin/dashboard/buy-labels?from=shopify");
  };

  return (
    <div className="min-w-0 space-y-3 sm:space-y-6">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-xl font-bold tracking-tight sm:text-2xl">
            <ShoppingBag className="h-6 w-6 shrink-0 text-emerald-600 sm:h-7 sm:w-7" />
            Shopify Orders
          </h1>
          <p className="mt-0.5 text-xs text-muted-foreground sm:mt-1 sm:text-sm">
            All client Shopify orders in one place. Orders auto-sync when you open this page.
            Filter by client, store, state, status, or date — then fulfill or purchase labels.
          </p>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          <ShopifyOrdersCsvDownload
            orders={orders}
            filePrefix="shopify-orders-admin"
            disabled={loading || orders.length === 0}
          />
          <Button
            type="button"
            variant="outline"
            className="w-full shrink-0 sm:w-auto"
            size="sm"
            onClick={() => void handleTestOrderEmail()}
            disabled={testingOrderEmail || !user}
          >
            {testingOrderEmail ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <Mail className="mr-2 h-4 w-4" />
            )}
            Test order email
          </Button>
          <Button
            className="w-full shrink-0 sm:w-auto"
            size="sm"
            onClick={() => void handleSync()}
            disabled={syncing || loading || !user}
          >
            {syncing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
            Sync from Shopify
          </Button>
        </div>
      </div>

      <Card className="min-w-0 overflow-hidden">
        <CardContent className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:p-4">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
            <Users className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="text-xs font-medium sm:text-sm">Client:</span>
            <span className="truncate text-xs sm:text-sm">
              {userFilter === "all"
                ? "All clients"
                : usersLoading
                  ? "Loading…"
                  : selectedUser
                    ? formatUserDisplayName(selectedUser)
                    : "Unknown client"}
            </span>
            {selectedUser?.clientId ? (
              <Badge variant="outline" className="text-[10px]">
                {selectedUser.clientId}
              </Badge>
            ) : null}
          </div>
          <Dialog open={userDialogOpen} onOpenChange={setUserDialogOpen}>
            <DialogTrigger asChild>
              <Button variant="outline" size="sm" className="w-full shrink-0 sm:w-auto" disabled={usersLoading}>
                Change client
                <ChevronsUpDown className="ml-2 h-4 w-4 opacity-50" />
              </Button>
            </DialogTrigger>
            <DialogContent className="w-[calc(100%-1.5rem)] max-w-lg p-4 sm:p-6">
              <DialogHeader className="text-left">
                <DialogTitle>Filter by client</DialogTitle>
                <DialogDescription>Choose all clients or one account to narrow the list.</DialogDescription>
              </DialogHeader>
              <Input
                placeholder="Search name, email, or client ID…"
                value={userSearchQuery}
                onChange={(e) => setUserSearchQuery(e.target.value)}
                className="mb-3"
              />
              <div className="max-h-[360px] space-y-1 overflow-y-auto">
                <button
                  type="button"
                  className={`flex w-full flex-col rounded-md px-3 py-2 text-left hover:bg-muted ${userFilter === "all" ? "bg-muted" : ""}`}
                  onClick={() => handleUserSelect(null)}
                >
                  <span className="text-sm font-medium">All clients</span>
                  <span className="text-xs text-muted-foreground">Show every connected Shopify store</span>
                </button>
                {filteredClients.map((u) => (
                  <button
                    key={u.uid}
                    type="button"
                    className={`flex w-full flex-col rounded-md px-3 py-2 text-left hover:bg-muted ${userFilter === u.uid ? "bg-muted" : ""}`}
                    onClick={() => handleUserSelect(u)}
                  >
                    <span className="text-sm font-medium">{formatUserDisplayName(u)}</span>
                    <span className="text-xs text-muted-foreground">
                      {[u.email, u.clientId].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                ))}
              </div>
            </DialogContent>
          </Dialog>
        </CardContent>
      </Card>

      <div className="grid grid-cols-4 gap-1.5 sm:gap-3">
        <Card
          className="min-w-0 cursor-pointer overflow-hidden transition-colors hover:bg-muted/40"
          onClick={() => {
            setFulfillmentFilter("all");
            setCancelledFilter("all");
            setPaymentFilter("all");
            setShopFilter("all");
            setSearch("");
            setDateFrom("");
            setDateTo("");
          }}
        >
          <CardHeader className="space-y-0 p-2 sm:p-4 sm:pb-2">
            <CardDescription className="text-[10px] leading-tight sm:text-sm">Total</CardDescription>
            <CardTitle className="text-base tabular-nums sm:text-2xl">{orders.length}</CardTitle>
          </CardHeader>
        </Card>
        <Card
          className="min-w-0 cursor-pointer overflow-hidden transition-colors hover:bg-muted/40"
          onClick={() => setFulfillmentFilter("unfulfilled")}
        >
          <CardHeader className="space-y-0 p-2 sm:p-4 sm:pb-2">
            <CardDescription className="text-[10px] leading-tight sm:text-sm">Unfulfilled</CardDescription>
            <CardTitle className="text-base tabular-nums text-amber-700 sm:text-2xl">{unfulfilledCount}</CardTitle>
          </CardHeader>
        </Card>
        <Card
          className="min-w-0 cursor-pointer overflow-hidden transition-colors hover:bg-muted/40"
          onClick={() => setFulfillmentFilter("fulfilled")}
        >
          <CardHeader className="space-y-0 p-2 sm:p-4 sm:pb-2">
            <CardDescription className="text-[10px] leading-tight sm:text-sm">Fulfilled</CardDescription>
            <CardTitle className="text-base tabular-nums text-emerald-700 sm:text-2xl">{fulfilledCount}</CardTitle>
          </CardHeader>
        </Card>
        <Card className="min-w-0 overflow-hidden">
          <CardHeader className="space-y-0 p-2 sm:p-4 sm:pb-2">
            <CardDescription className="text-[10px] leading-tight sm:text-sm">
              Showing{hasActiveFilters ? " (filtered)" : ""}
            </CardDescription>
            <CardTitle className="text-base tabular-nums sm:text-2xl">{visible.length}</CardTitle>
          </CardHeader>
        </Card>
      </div>
      <p className="text-[11px] text-muted-foreground sm:text-xs">
        Unfulfilled matches the Marketplace sidebar badge (open work only — not cancelled/refunded).
        Showing is the list after filters. Click a status card to filter.
      </p>

      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="space-y-3 p-3 sm:space-y-4 sm:p-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <CardTitle className="text-base sm:text-lg">Orders</CardTitle>
              <CardDescription className="text-xs sm:text-sm">
                Search and filter, then open details or process unfulfilled orders.
              </CardDescription>
            </div>
            {hasActiveFilters ? (
              <Button variant="ghost" size="sm" className="self-start" onClick={clearFilters}>
                <X className="mr-1 h-4 w-4" />
                Clear filters
              </Button>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-2 sm:gap-3 lg:grid-cols-3 xl:grid-cols-4">
            <div className="col-span-2 space-y-1.5">
              <Label htmlFor="shopify-admin-search">Search</Label>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  id="shopify-admin-search"
                  placeholder="Order #, client, customer, email, SKU…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="pl-9"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label>Fulfillment</Label>
              <Select
                value={fulfillmentFilter}
                onValueChange={(v: FulfillmentFilter) => setFulfillmentFilter(v)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="unfulfilled">Unfulfilled</SelectItem>
                  <SelectItem value="fulfilled">Fulfilled</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>Payment</Label>
              <Select
                value={paymentFilter}
                onValueChange={(v: PaymentFilter) => setPaymentFilter(v)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="paid">Paid</SelectItem>
                  <SelectItem value="unpaid">Unpaid</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>Cancelled / Refunded</Label>
              <Select
                value={cancelledFilter}
                onValueChange={(v: CancelledFilter) => setCancelledFilter(v)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="cancelled">Cancelled ({cancelledCount})</SelectItem>
                  <SelectItem value="refunded">Refunded ({refundedCount})</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>Store</Label>
              <Select value={shopFilter} onValueChange={setShopFilter}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All stores</SelectItem>
                  {shopOptions.map((shop) => (
                    <SelectItem key={shop} value={shop}>
                      {shop.replace(".myshopify.com", "")}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label>State</Label>
              <Popover
                open={statePickerOpen}
                onOpenChange={(open) => {
                  setStatePickerOpen(open);
                  if (!open) setStateSearch("");
                }}
              >
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    className="h-10 w-full justify-between px-3 font-normal"
                  >
                    <span className="truncate">{stateFilterLabel}</span>
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[min(100vw-2rem,20rem)] p-2" align="start">
                  <div className="space-y-2">
                    <Input
                      placeholder="Search states…"
                      value={stateSearch}
                      onChange={(e) => setStateSearch(e.target.value)}
                      className="h-9"
                    />
                    <div className="flex items-center justify-between gap-2 px-1">
                      <p className="text-xs text-muted-foreground">
                        {stateFilters.length === 0
                          ? "Select one or more states"
                          : `${stateFilters.length} selected`}
                      </p>
                      {stateFilters.length > 0 ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          onClick={() => setStateFilters([])}
                        >
                          Clear
                        </Button>
                      ) : null}
                    </div>
                    <div className="max-h-64 space-y-0.5 overflow-y-auto">
                      {statePickerOptions.map((state) => {
                        const checked = stateFilters.includes(state.value);
                        const count = stateOrderCounts.get(state.value) || 0;
                        return (
                          <label
                            key={state.value}
                            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent hover:text-accent-foreground"
                          >
                            <Checkbox
                              checked={checked}
                              onCheckedChange={() => toggleStateFilter(state.value)}
                            />
                            <span className="min-w-0 flex-1 truncate">
                              {state.label}{" "}
                              <span className="text-muted-foreground">({state.value})</span>
                            </span>
                            {count > 0 ? (
                              <Badge variant="secondary" className="tabular-nums text-[10px]">
                                {count}
                              </Badge>
                            ) : null}
                          </label>
                        );
                      })}
                      {statePickerOptions.length === 0 ? (
                        <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                          No states match your search.
                        </p>
                      ) : null}
                    </div>
                  </div>
                </PopoverContent>
              </Popover>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="shopify-from">From</Label>
              <Input id="shopify-from" type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="shopify-to">To</Label>
              <Input id="shopify-to" type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} />
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-3 sm:p-6">
          {loading ? (
            <div className="flex items-center justify-center py-12 text-muted-foreground sm:py-16">
              <Loader2 className="mr-2 h-5 w-5 animate-spin" />
              Loading orders…
            </div>
          ) : visible.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center text-muted-foreground sm:py-16">
              <Package className="h-8 w-8 opacity-40" />
              <p className="font-medium">No orders to show</p>
              <p className="text-sm">Sync from Shopify or adjust filters.</p>
            </div>
          ) : (
            <div className="space-y-1.5 sm:space-y-3">
              {pagedOrders.map((order) => {
                const fulfilled = order.fulfillmentStatus === "fulfilled";
                const cancelled = isShopifyOrderCancelled(order);
                const canProcess = !fulfilled && !cancelled;
                return (
                  <div
                    key={`${order.ownerUserId}-${order.shop}-${order.id}`}
                    className="rounded-lg border px-2.5 py-2 transition-colors hover:bg-muted/30 sm:px-4 sm:py-3"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 space-y-0.5 sm:space-y-1">
                        <div className="flex flex-wrap items-center gap-1 sm:gap-2">
                          <p className="text-sm font-semibold sm:text-base">{order.name || `#${order.orderNumber}`}</p>
                          <Badge variant="outline" className="text-[10px]">
                            {order.ownerName}
                          </Badge>
                          <Badge variant="outline" className="text-[10px]">
                            {order.shopName || order.shop.replace(".myshopify.com", "")}
                          </Badge>
                        </div>
                        <ShopifyOrderStatusBadges order={order} />
                        <p className="truncate text-xs text-muted-foreground sm:text-sm">
                          {order.customerName || order.email || "Customer"}
                          {order.email && order.customerName ? ` · ${order.email}` : ""}
                        </p>
                        {order.lineItems.length > 0 ? (
                          <p className="truncate text-[11px] text-muted-foreground sm:text-xs">
                            {order.lineItems
                              .slice(0, 3)
                              .map((li) => `${li.quantity}× ${li.title}`)
                              .join(" · ")}
                            {order.lineItems.length > 3 ? ` · +${order.lineItems.length - 3} more` : ""}
                          </p>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-col items-stretch gap-1.5 sm:items-end sm:gap-2">
                        <div className="flex items-baseline justify-between gap-2 text-left sm:block sm:text-right">
                          <p className="text-sm font-semibold sm:text-base">
                            {formatMoney(order.totalPrice, order.currency)}
                          </p>
                          <p className="text-[10px] text-muted-foreground sm:text-xs">
                            Placed {formatWhen(order.createdAt)}
                          </p>
                          {order.trackingNumbers[0] ? (
                            <p className="mt-0.5 truncate text-[11px] sm:mt-1 sm:text-xs">
                              Track: <span className="font-medium">{order.trackingNumbers[0]}</span>
                            </p>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap gap-1.5 sm:justify-end">
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-8 flex-1 sm:flex-none"
                            onClick={() => setDetailsOrder(order)}
                          >
                            <Eye className="mr-1.5 h-3.5 w-3.5" />
                            Details
                          </Button>
                          {canProcess ? (
                            <>
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-8 flex-1 sm:flex-none"
                                onClick={() => openFulfillDialog(order)}
                              >
                                <Truck className="mr-1.5 h-3.5 w-3.5" />
                                Fulfill
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-8 flex-1 sm:flex-none"
                                onClick={() => openLabelFlow(order)}
                              >
                                <Tag className="mr-1.5 h-3.5 w-3.5" />
                                Label
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}

              {visible.length > itemsPerPage ? (
                <div className="mt-4 flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-muted-foreground">
                    Showing {startIndex + 1} to {Math.min(endIndex, visible.length)} of {visible.length}{" "}
                    orders
                  </p>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={safePage <= 1}
                    >
                      Previous
                    </Button>
                    <span className="text-sm tabular-nums">
                      Page {safePage} of {totalPages}
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                      disabled={safePage >= totalPages}
                    >
                      Next
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={!!detailsOrder} onOpenChange={(open) => !open && setDetailsOrder(null)}>
        <DialogContent className="max-h-[90vh] w-[calc(100%-1.5rem)] overflow-y-auto p-4 sm:max-w-lg sm:p-6">
          <DialogHeader className="text-left">
            <DialogTitle className="text-base sm:text-lg">{detailsOrder?.name || `Order #${detailsOrder?.orderNumber}`}</DialogTitle>
            <DialogDescription className="text-xs sm:text-sm">
              {detailsOrder
                ? `${detailsOrder.ownerName} · ${detailsOrder.shopName || detailsOrder.shop}`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {detailsOrder ? (
            <ShopifyOrderDetailBody
              order={detailsOrder}
              actions={
                detailsOrder.fulfillmentStatus !== "fulfilled" &&
                !isShopifyOrderCancelled(detailsOrder) ? (
                  <>
                    <Button size="sm" variant="outline" onClick={() => openFulfillDialog(detailsOrder)}>
                      <Truck className="h-4 w-4 mr-1" />
                      Quick Fulfill
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => openLabelFlow(detailsOrder)}>
                      <Tag className="h-4 w-4 mr-1" />
                      Create label
                    </Button>
                  </>
                ) : null
              }
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <ShopifyQuickFulfillDialog
        open={fulfillDialogOpen}
        onOpenChange={(open) => {
          setFulfillDialogOpen(open);
          if (!open) {
            setFulfillOrder(null);
            setLabelFulfillHandoff(null);
          }
        }}
        order={fulfillOrder}
        labelHandoff={labelFulfillHandoff}
        getAuthToken={() => user!.getIdToken()}
        onCompleted={() => void fetchOrders("cache")}
      />

      <ShopifyLabelSourceDialog
        open={labelSourceDialogOpen}
        onOpenChange={setLabelSourceDialogOpen}
        order={labelOrder}
        onChooseShopify={handleChooseShopifyLabel}
        onChoosePrepCorex={handleChoosePrepCorexLabel}
      />

      {labelOrder ? (
        <ShopifyCreateLabelDialog
          open={shopifyLabelDialogOpen}
          onOpenChange={setShopifyLabelDialogOpen}
          order={labelOrder}
          userId={labelOrder.ownerUserId}
          getAuthToken={() => user!.getIdToken()}
          onPurchased={() => void fetchOrders("cache")}
        />
      ) : null}
    </div>
  );
}
