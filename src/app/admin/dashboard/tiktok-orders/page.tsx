"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { useManagedUsers } from "@/hooks/use-managed-users";
import type { UserProfile } from "@/types";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { formatUserDisplayName } from "@/lib/format-user-display";
import { Loader2, ShoppingBag, Truck } from "lucide-react";
import type { TikTokNormalizedOrder } from "@/lib/tiktok-order-normalize";
import { TikTokOrderDetailBody } from "@/components/integrations/tiktok-order-detail";

type TikTokConnectionSummary = {
  id: string;
  shopName?: string;
  shopId?: string;
};

type TikTokShippingProviderOption = { id: string; name: string };

function orderStatusToken(status: string | null | undefined): string {
  return String(status ?? "").toUpperCase();
}

function canMarkTikTokOrderShipped(order: TikTokNormalizedOrder): boolean {
  return order.sellerShippable && orderStatusToken(order.status) === "AWAITING_SHIPMENT";
}

function fulfillBlockedMessage(order: TikTokNormalizedOrder): string | null {
  const status = orderStatusToken(order.status);
  if (status === "ON_HOLD") {
    return "This order is ON_HOLD in TikTok. Release it in TikTok Seller Center before shipping.";
  }
  if (!order.sellerShippable) {
    return "Standard/TikTok platform shipping — TikTok assigns the carrier and label. PrepCorex Mark shipped only works for Ship by seller (SEND_BY_SELLER) orders.";
  }
  if (status !== "AWAITING_SHIPMENT") {
    return `Order status is ${status}. Only AWAITING_SHIPMENT orders can be marked shipped here.`;
  }
  return null;
}

function TikTokOrdersAdminContent() {
  const { user } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const userIdParam = searchParams.get("userId")?.trim() || "";

  const { managedUsers: users, loading: usersLoading } = useManagedUsers();
  const selectableUsers = useMemo(
    () => (users ?? []).filter((u) => u.role === "user" || !u.role),
    [users]
  );

  const [selectedUser, setSelectedUser] = useState<UserProfile | null>(null);
  const [userSearchQuery, setUserSearchQuery] = useState("");
  const [orders, setOrders] = useState<TikTokNormalizedOrder[]>([]);
  const [connections, setConnections] = useState<TikTokConnectionSummary[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [fulfillingId, setFulfillingId] = useState<string | null>(null);
  const [trackingByOrder, setTrackingByOrder] = useState<Record<string, string>>({});
  const [providerByOrder, setProviderByOrder] = useState<Record<string, string>>({});
  const [providersByOrder, setProvidersByOrder] = useState<
    Record<string, TikTokShippingProviderOption[]>
  >({});
  const [providersLoadingByOrder, setProvidersLoadingByOrder] = useState<Record<string, boolean>>(
    {}
  );
  const [providerLoadErrorByOrder, setProviderLoadErrorByOrder] = useState<Record<string, string>>(
    {}
  );
  const loadedProviderOrdersRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!userIdParam || !selectableUsers.length) return;
    const match = selectableUsers.find((u) => u.uid === userIdParam);
    if (match) setSelectedUser(match);
  }, [userIdParam, selectableUsers]);

  const handleUserSelect = (u: UserProfile) => {
    setSelectedUser(u);
    router.push(`/admin/dashboard/tiktok-orders?userId=${u.uid}`);
  };

  const fetchOrders = useCallback(async () => {
    if (!user || !selectedUser?.uid) return;
    setOrdersLoading(true);
    try {
      const token = await user.getIdToken();
      const [connRes, ordersRes] = await Promise.all([
        fetch(`/api/integrations/tiktok-connections?userId=${encodeURIComponent(selectedUser.uid)}`, {
          headers: { Authorization: `Bearer ${token}` },
        }).catch(() => null),
        fetch(`/api/tiktok/orders?userId=${encodeURIComponent(selectedUser.uid)}`, {
          headers: { Authorization: `Bearer ${token}` },
        }),
      ]);
      if (!ordersRes.ok) {
        const data = await ordersRes.json().catch(() => ({}));
        throw new Error(
          [data.error, data.detail].filter(Boolean).join(" — ") || "Failed to load orders"
        );
      }
      const data = await ordersRes.json();
      setOrders(Array.isArray(data.orders) ? data.orders : []);
      setConnections(Array.isArray(data.connections) ? data.connections : []);
      if (connRes?.ok) {
        const c = await connRes.json();
        if (Array.isArray(c.connections)) setConnections(c.connections);
      }
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Error",
        description: e instanceof Error ? e.message : "Failed to load TikTok orders.",
      });
      setOrders([]);
    } finally {
      setOrdersLoading(false);
    }
  }, [user, selectedUser?.uid, toast]);

  useEffect(() => {
    void fetchOrders();
  }, [fetchOrders]);

  useEffect(() => {
    loadedProviderOrdersRef.current = new Set();
    setProvidersByOrder({});
    setProviderByOrder({});
    setProvidersLoadingByOrder({});
    setProviderLoadErrorByOrder({});
  }, [selectedUser?.uid]);

  useEffect(() => {
    if (!user || !selectedUser?.uid || orders.length === 0) return;

    const awaiting = orders.filter(
      (o) => canMarkTikTokOrderShipped(o) && o.connectionId
    );
    if (!awaiting.length) return;

    let cancelled = false;
    (async () => {
      const token = await user.getIdToken();
      for (const order of awaiting) {
        const cacheKey = order.id;
        if (loadedProviderOrdersRef.current.has(cacheKey)) continue;
        loadedProviderOrdersRef.current.add(cacheKey);
        setProvidersLoadingByOrder((prev) => ({ ...prev, [cacheKey]: true }));
        try {
          const qs = new URLSearchParams({
            userId: selectedUser.uid,
            connectionId: order.connectionId,
            orderId: order.id,
          });
          if (order.deliveryOptionId) qs.set("deliveryOptionId", order.deliveryOptionId);
          if (order.deliveryOptionName) qs.set("deliveryOptionName", order.deliveryOptionName);
          const res = await fetch(`/api/tiktok/shipping-providers?${qs.toString()}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          const data = await res.json().catch(() => ({}));
          if (cancelled) return;
          const providers = Array.isArray(data.providers)
            ? (data.providers as TikTokShippingProviderOption[])
            : [];
          const detail =
            typeof data.detail === "string"
              ? data.detail
              : typeof data.error === "string"
                ? data.error
                : "";
          setProvidersByOrder((prev) => ({ ...prev, [cacheKey]: providers }));
          setProviderLoadErrorByOrder((prev) => ({
            ...prev,
            [cacheKey]: providers.length
              ? ""
              : detail ||
                (data.platformShipping
                  ? "Platform shipping order — no seller carriers available."
                  : "No carriers returned from TikTok."),
          }));
          if (providers.length) {
            setProviderByOrder((prev) => {
              if (prev[cacheKey]) return prev;
              const preferred =
                order.shippingProviderId &&
                providers.some((p) => p.id === order.shippingProviderId)
                  ? order.shippingProviderId
                  : providers[0]?.id;
              return preferred ? { ...prev, [cacheKey]: preferred } : prev;
            });
          }
        } catch {
          if (!cancelled) setProvidersByOrder((prev) => ({ ...prev, [cacheKey]: [] }));
        } finally {
          if (!cancelled) {
            setProvidersLoadingByOrder((prev) => ({ ...prev, [cacheKey]: false }));
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user, selectedUser?.uid, orders]);

  const handleFulfill = async (order: TikTokNormalizedOrder) => {
    if (!user || !selectedUser?.uid || !order.connectionId) return;
    if (!canMarkTikTokOrderShipped(order)) {
      toast({
        variant: "destructive",
        title: "Cannot mark shipped",
        description: fulfillBlockedMessage(order) || "This order cannot be marked shipped in PrepCorex.",
      });
      return;
    }
    const trackingNumber = (trackingByOrder[order.id] || "").trim();
    const shippingProviderId = (providerByOrder[order.id] || order.shippingProviderId || "").trim();
    if (!trackingNumber) {
      toast({
        variant: "destructive",
        title: "Tracking required",
        description: "Enter a tracking number before marking shipped.",
      });
      return;
    }
    if (!shippingProviderId) {
      toast({
        variant: "destructive",
        title: "Carrier required",
        description: "Select a shipping carrier before marking shipped.",
      });
      return;
    }
    setFulfillingId(order.id);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/tiktok/fulfill", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          userId: selectedUser.uid,
          connectionId: order.connectionId,
          orderId: order.id,
          trackingNumber,
          shippingProviderId,
          orderLineItemIds: order.lineItems.map((li) => li.id).filter(Boolean),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(
          [data.error, data.detail, data.altDetail].filter(Boolean).join(" — ") || "Fulfill failed"
        );
      }
      toast({ title: "Shipped", description: `Tracking ${trackingNumber} sent to TikTok.` });
      void fetchOrders();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Fulfill failed",
        description: e instanceof Error ? e.message : "Could not update delivery status.",
      });
    } finally {
      setFulfillingId(null);
    }
  };

  return (
    <div className="min-w-0 space-y-3 sm:space-y-6">
      <Card className="min-w-0 overflow-hidden">
        <CardHeader className="p-3 sm:p-6">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-2 text-base sm:text-lg">
                <ShoppingBag className="h-5 w-5 shrink-0 text-fuchsia-600" />
                TikTok Shop Orders
              </CardTitle>
              <CardDescription className="text-xs sm:text-sm">
                Full client order details. Mark shipped with tracking (admin only).
              </CardDescription>
            </div>
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="outline" size="sm" className="w-full justify-start sm:w-auto">
                  <span className="truncate">
                    {selectedUser
                      ? formatUserDisplayName(selectedUser, { showEmail: true })
                      : "Select user"}
                  </span>
                </Button>
              </DialogTrigger>
              <DialogContent className="w-[calc(100%-1.5rem)] p-0 sm:max-w-lg">
                <DialogHeader className="p-4 pb-0 text-left">
                  <DialogTitle>Select user</DialogTitle>
                </DialogHeader>
                <div className="p-3 border-b">
                  <Input
                    placeholder="Search users..."
                    value={userSearchQuery}
                    onChange={(e) => setUserSearchQuery(e.target.value)}
                  />
                </div>
                <div className="max-h-80 overflow-y-auto">
                  {usersLoading ? (
                    <div className="p-4 text-sm text-muted-foreground">Loading users…</div>
                  ) : (
                    selectableUsers
                      .filter(
                        (u) =>
                          !userSearchQuery.trim() ||
                          (u.name || "").toLowerCase().includes(userSearchQuery.trim().toLowerCase()) ||
                          (u.email || "").toLowerCase().includes(userSearchQuery.trim().toLowerCase()) ||
                          (u.clientId || "").toLowerCase().includes(userSearchQuery.trim().toLowerCase())
                      )
                      .map((u) => (
                        <div
                          key={u.uid}
                          role="button"
                          tabIndex={0}
                          className={`flex items-center gap-2 px-3 py-2 text-sm hover:bg-accent hover:text-accent-foreground cursor-pointer ${
                            selectedUser?.uid === u.uid ? "bg-accent text-accent-foreground" : ""
                          }`}
                          onClick={() => handleUserSelect(u)}
                        >
                          <span className="truncate flex-1">
                            {formatUserDisplayName(u, { showEmail: true })}
                          </span>
                          {selectedUser?.uid === u.uid && <span>✓</span>}
                        </div>
                      ))
                  )}
                </div>
              </DialogContent>
            </Dialog>
          </div>
        </CardHeader>
        <CardContent className="p-3 sm:p-6">
          {!selectedUser ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              Select a user to see their TikTok Shop orders.
            </p>
          ) : ordersLoading ? (
            <Skeleton className="h-64 w-full rounded-xl" />
          ) : connections.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              This user has no TikTok Shop connected.
            </p>
          ) : orders.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No TikTok orders found for this user.</p>
          ) : (
            <ul className="space-y-1.5 sm:space-y-4">
              {orders.map((o) => (
                <li key={`${o.connectionId}-${o.id}`} className="space-y-2 rounded-lg border bg-card px-2.5 py-2 shadow-sm sm:space-y-3 sm:rounded-xl sm:p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-all font-mono text-sm font-semibold">{o.id}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {o.createTime
                          ? new Date(Number(o.createTime) * 1000).toLocaleString()
                          : "—"}
                        {o.shopName ? ` · ${o.shopName}` : ""}
                      </p>
                    </div>
                    <Badge variant="outline">{String(o.status ?? "—")}</Badge>
                  </div>

                  <TikTokOrderDetailBody order={o} compact />
                  {(o.deliveryOptionName || o.shippingType || o.fulfillmentType) && (
                    <p className="text-xs text-muted-foreground">
                      {[
                        o.deliveryOptionName ? `Delivery: ${o.deliveryOptionName}` : null,
                        o.shippingType ? `Shipping: ${o.shippingType}` : null,
                        o.fulfillmentType ? `Fulfillment: ${o.fulfillmentType}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                  {!o.sellerShippable ? (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
                      {fulfillBlockedMessage(o) ||
                        "TikTok/platform shipping — labels and tracking are managed in TikTok Seller Center."}
                    </p>
                  ) : orderStatusToken(o.status) === "ON_HOLD" ? (
                    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
                      {fulfillBlockedMessage(o)}
                    </p>
                  ) : null}

                  {canMarkTikTokOrderShipped(o) ? (
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-end border-t pt-3">
                    <div className="flex-1 space-y-1">
                      <Label htmlFor={`carrier-${o.id}`} className="text-xs">
                        Shipping carrier
                      </Label>
                      {providersLoadingByOrder[o.id] ? (
                        <p className="text-xs text-muted-foreground py-2">Loading carriers…</p>
                      ) : (providersByOrder[o.id]?.length ?? 0) > 0 ? (
                        <Select
                          value={providerByOrder[o.id] ?? o.shippingProviderId ?? ""}
                          onValueChange={(value) =>
                            setProviderByOrder((prev) => ({ ...prev, [o.id]: value }))
                          }
                        >
                          <SelectTrigger id={`carrier-${o.id}`}>
                            <SelectValue placeholder="Select carrier" />
                          </SelectTrigger>
                          <SelectContent>
                            {(providersByOrder[o.id] ?? []).map((p) => (
                              <SelectItem key={p.id} value={p.id}>
                                {p.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <p className="text-xs text-amber-700 py-2">
                          {providerLoadErrorByOrder[o.id] ||
                            "No carriers returned. Confirm this is a Ship by seller order."}
                        </p>
                      )}
                    </div>
                    <div className="flex-1 space-y-1">
                      <Label htmlFor={`track-${o.id}`} className="text-xs">
                        Tracking number
                      </Label>
                      <Input
                        id={`track-${o.id}`}
                        placeholder="Tracking number"
                        value={trackingByOrder[o.id] ?? o.trackingNumbers[0] ?? ""}
                        onChange={(e) =>
                          setTrackingByOrder((prev) => ({ ...prev, [o.id]: e.target.value }))
                        }
                      />
                    </div>
                    <Button
                      size="sm"
                      className="shrink-0"
                      disabled={fulfillingId === o.id || !o.connectionId}
                      onClick={() => void handleFulfill(o)}
                    >
                      {fulfillingId === o.id ? (
                        <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Truck className="mr-1 h-3.5 w-3.5" />
                      )}
                      Mark shipped
                    </Button>
                  </div>
                  ) : fulfillBlockedMessage(o) ? (
                    <p className="text-xs text-muted-foreground border-t pt-3">
                      Mark shipped is not available for this order.
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

export default function AdminTikTokOrdersPage() {
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full rounded-xl" />}>
      <TikTokOrdersAdminContent />
    </Suspense>
  );
}
