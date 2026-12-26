"use client";

import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import {
  Plug,
  Loader2,
  Plus,
  Trash2,
  Package,
  ShoppingBag,
  ShoppingCart,
  Search,
  Store,
  Sparkles,
  Link2,
  Info,
} from "lucide-react";
import { format } from "date-fns";
import Link from "next/link";
import { cn } from "@/lib/utils";
import { PlatformBrandLogo } from "@/components/integrations/platform-brand-logo";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  canConnectIntegrationPlatform,
  canSeeIntegrationPlatformCard,
  INTEGRATION_PLATFORMS,
  type IntegrationPlatformId,
} from "@/lib/integration-permissions";
import { isFeatureAllowedByUserPack } from "@/lib/organization-feature-pack";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";
import {
  featureRestrictedDescription,
  FEATURE_RESTRICTED_TITLE,
} from "@/lib/feature-restriction";

type ShopifySelectedVariant = { variantId: string; productId: string; title: string; sku?: string };

type ShopifyConnectionSummary = {
  id: string;
  shop: string;
  shopName: string;
  connectedAt: { seconds: number; nanoseconds: number } | string;
  selectedVariants?: ShopifySelectedVariant[];
};

type EbayConnectionSummary = {
  id: string;
  connectedAt: { seconds: number; nanoseconds: number } | string;
  environment: string;
  selectedOfferIds?: string[];
};

type ShipStationConnectionSummary = {
  id: string;
  accountLabel?: string;
  connectedAt: { seconds: number; nanoseconds: number } | string;
  lastSyncedAt?: { seconds: number; nanoseconds: number } | string | null;
  lastSyncOrderCount?: number | null;
  lastSyncLabeledCount?: number | null;
  apiKeyHint?: string | null;
};

type VeeqoConnectionSummary = {
  id: string;
  accountLabel?: string;
  connectedAt: { seconds: number; nanoseconds: number } | string;
  lastSyncedAt?: { seconds: number; nanoseconds: number } | string | null;
  lastSyncOrderCount?: number | null;
  lastSyncLabeledCount?: number | null;
  apiKeyHint?: string | null;
};

type WooCommerceConnectionSummary = {
  id: string;
  accountLabel?: string;
  storeUrl?: string | null;
  connectedAt: { seconds: number; nanoseconds: number } | string;
  lastSyncedAt?: { seconds: number; nanoseconds: number } | string | null;
  lastSyncOrderCount?: number | null;
  lastSyncOpenCount?: number | null;
  consumerKeyHint?: string | null;
};

type TikTokSelectedProduct = { productId: string; skuId: string; title: string; sku?: string };

type TikTokConnectionSummary = {
  id: string;
  shopId: string;
  shopName: string;
  region?: string | null;
  connectedAt: { seconds: number; nanoseconds: number } | string;
  selectedProducts?: TikTokSelectedProduct[];
};

type EtsySelectedProduct = { productId: string; skuId: string; title: string; sku?: string };

type EtsyConnectionSummary = {
  id: string;
  shopId: string;
  shopName: string;
  connectedAt: { seconds: number; nanoseconds: number } | string;
  selectedProducts?: EtsySelectedProduct[];
};

type AmazonConnectionSummary = {
  id: string;
  connectedAt: { seconds: number; nanoseconds: number } | string;
  environment: string;
  sellingPartnerId?: string | null;
  storeName?: string | null;
  businessName?: string | null;
  selectedListings?: Array<{ id: string; title?: string; sellerSku?: string }>;
  selectedListingKeys?: string[];
  selectedAsinKeys?: string[];
  marketplaces?: Array<{
    id?: string | null;
    name?: string | null;
    countryCode?: string | null;
    storeName?: string | null;
  }>;
};

type PlatformCategory = "marketplace" | "ecommerce" | "social" | "shipping";
type PlatformStatus = "live" | "coming_soon";
type FilterTab = "all" | "connected" | "available" | "soon";

type PlatformDef = {
  id: string;
  name: string;
  shortName: string;
  category: PlatformCategory;
  categoryLabel: string;
  status: PlatformStatus;
  description: string;
  /** Tailwind gradient for card accent */
  accent: string;
  ring: string;
};

const PLATFORMS: PlatformDef[] = [
  {
    id: "shopify",
    name: "Shopify",
    shortName: "SH",
    category: "ecommerce",
    categoryLabel: "E‑commerce",
    status: "live",
    description: "Sync orders and inventory from your Shopify storefronts. Admins can fulfill from PrepCorex.",
    accent: "from-emerald-500/90 to-teal-600/90",
    ring: "ring-emerald-500/20",
  },
  {
    id: "ebay",
    name: "eBay",
    shortName: "EB",
    category: "marketplace",
    categoryLabel: "Marketplace",
    status: "live",
    description: "Link seller accounts for event-based order sync and listing management.",
    accent: "from-blue-500/90 to-indigo-600/90",
    ring: "ring-blue-500/20",
  },
  {
    id: "amazon",
    name: "Amazon",
    shortName: "AMZ",
    category: "marketplace",
    categoryLabel: "Marketplace",
    status: "live",
    description: "Connect Amazon Seller Central (SP-API) to link products and sync orders from PrepCorex.",
    accent: "from-amber-500/80 to-orange-600/80",
    ring: "ring-amber-500/15",
  },
  {
    id: "etsy",
    name: "Etsy",
    shortName: "ET",
    category: "marketplace",
    categoryLabel: "Marketplace",
    status: "live",
    description: "Connect Etsy shops to sync listings, pull orders, and fulfill from PrepCorex.",
    accent: "from-orange-500/80 to-rose-600/80",
    ring: "ring-orange-500/15",
  },
  {
    id: "tiktok",
    name: "TikTok Shop",
    shortName: "TT",
    category: "social",
    categoryLabel: "Social commerce",
    status: "live",
    description: "Connect TikTok Shop to sync products, pull orders, and fulfill from PrepCorex.",
    accent: "from-fuchsia-500/80 to-pink-600/80",
    ring: "ring-fuchsia-500/15",
  },
  {
    id: "walmart",
    name: "Walmart Marketplace",
    shortName: "WM",
    category: "marketplace",
    categoryLabel: "Marketplace",
    status: "coming_soon",
    description: "Walmart seller integration — planned.",
    accent: "from-sky-500/80 to-blue-700/80",
    ring: "ring-sky-500/15",
  },
  {
    id: "woocommerce",
    name: "WooCommerce",
    shortName: "WC",
    category: "ecommerce",
    categoryLabel: "E‑commerce",
    status: "live",
    description: "Connect your WooCommerce store URL with REST API keys to sync orders, link products, and push inventory.",
    accent: "from-violet-500/80 to-purple-700/80",
    ring: "ring-violet-500/15",
  },
  {
    id: "shipstation",
    name: "ShipStation",
    shortName: "SS",
    category: "shipping",
    categoryLabel: "Shipping",
    status: "live",
    description: "Connect your ShipStation account to sync orders and purchased shipping labels.",
    accent: "from-indigo-500/85 to-violet-600/85",
    ring: "ring-indigo-500/15",
  },
  {
    id: "veeqo",
    name: "Veeqo",
    shortName: "VQ",
    category: "shipping",
    categoryLabel: "Shipping",
    status: "live",
    description: "Connect your Veeqo API key to sync orders and buy shipping labels from PrepCorex.",
    accent: "from-emerald-500/85 to-teal-700/85",
    ring: "ring-emerald-500/15",
  },
];

const LIVE_INTEGRATION_IDS = new Set(INTEGRATION_PLATFORMS.map((p) => p.id));

function isLiveIntegrationPlatform(id: string): id is IntegrationPlatformId {
  return LIVE_INTEGRATION_IDS.has(id as IntegrationPlatformId);
}
const CATEGORY_OPTIONS: { id: "all" | PlatformCategory; label: string }[] = [
  { id: "all", label: "All categories" },
  { id: "marketplace", label: "Marketplaces" },
  { id: "ecommerce", label: "E‑commerce" },
  { id: "social", label: "Social commerce" },
  { id: "shipping", label: "Shipping" },
];

function connectionCountFor(
  platformId: string,
  shopify: ShopifyConnectionSummary[],
  ebay: EbayConnectionSummary[],
  shipstation: ShipStationConnectionSummary[],
  veeqo: VeeqoConnectionSummary[],
  woocommerce: WooCommerceConnectionSummary[],
  tiktok: TikTokConnectionSummary[],
  amazon: AmazonConnectionSummary[],
  etsy: EtsyConnectionSummary[]
): number {
  if (platformId === "shopify") return shopify.length;
  if (platformId === "ebay") return ebay.length;
  if (platformId === "shipstation") return shipstation.length;
  if (platformId === "veeqo") return veeqo.length;
  if (platformId === "woocommerce") return woocommerce.length;
  if (platformId === "tiktok") return tiktok.length;
  if (platformId === "amazon") return amazon.length;
  if (platformId === "etsy") return etsy.length;
  return 0;
}

export default function IntegrationsPage() {
  const { user, userProfile } = useAuth();
  const { toast } = useToast();
  const [shopifyConnections, setShopifyConnections] = useState<ShopifyConnectionSummary[]>([]);
  const [ebayConnections, setEbayConnections] = useState<EbayConnectionSummary[]>([]);
  const [shipstationConnections, setShipstationConnections] = useState<ShipStationConnectionSummary[]>([]);
  const [veeqoConnections, setVeeqoConnections] = useState<VeeqoConnectionSummary[]>([]);
  const [woocommerceConnections, setWoocommerceConnections] = useState<WooCommerceConnectionSummary[]>([]);
  const [tiktokConnections, setTiktokConnections] = useState<TikTokConnectionSummary[]>([]);
  const [etsyConnections, setEtsyConnections] = useState<EtsyConnectionSummary[]>([]);
  const [amazonConnections, setAmazonConnections] = useState<AmazonConnectionSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [tiktokConnectLoading, setTiktokConnectLoading] = useState(false);
  const [tiktokDisconnectId, setTiktokDisconnectId] = useState<string | null>(null);
  const [etsyConnectLoading, setEtsyConnectLoading] = useState(false);
  const [etsyDisconnectId, setEtsyDisconnectId] = useState<string | null>(null);
  const [amazonConnectLoading, setAmazonConnectLoading] = useState(false);
  const [amazonDisconnectId, setAmazonDisconnectId] = useState<string | null>(null);
  const [connectDialogOpen, setConnectDialogOpen] = useState(false);
  const [shopInput, setShopInput] = useState("");
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [disconnectDialogOpen, setDisconnectDialogOpen] = useState(false);
  const [pendingDisconnect, setPendingDisconnect] = useState<{ id: string; shopName: string } | null>(null);
  const [ebayDisconnectId, setEbayDisconnectId] = useState<string | null>(null);
  const [ebayDisconnectDialogOpen, setEbayDisconnectDialogOpen] = useState(false);
  const [pendingEbayDisconnect, setPendingEbayDisconnect] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const [ebayConnectLoading, setEbayConnectLoading] = useState(false);
  const [shipstationDialogOpen, setShipstationDialogOpen] = useState(false);
  const [shipstationApiKey, setShipstationApiKey] = useState("");
  const [shipstationApiSecret, setShipstationApiSecret] = useState("");
  const [shipstationLabel, setShipstationLabel] = useState("");
  const [shipstationConnecting, setShipstationConnecting] = useState(false);
  const [shipstationDisconnectId, setShipstationDisconnectId] = useState<string | null>(null);
  const [veeqoDialogOpen, setVeeqoDialogOpen] = useState(false);
  const [veeqoApiKey, setVeeqoApiKey] = useState("");
  const [veeqoLabel, setVeeqoLabel] = useState("");
  const [veeqoConnecting, setVeeqoConnecting] = useState(false);
  const [veeqoDisconnectId, setVeeqoDisconnectId] = useState<string | null>(null);
  const [woocommerceDialogOpen, setWoocommerceDialogOpen] = useState(false);
  const [woocommerceStoreUrl, setWoocommerceStoreUrl] = useState("");
  const [woocommerceConsumerKey, setWoocommerceConsumerKey] = useState("");
  const [woocommerceConsumerSecret, setWoocommerceConsumerSecret] = useState("");
  const [woocommerceLabel, setWoocommerceLabel] = useState("");
  const [woocommerceConnecting, setWoocommerceConnecting] = useState(false);
  const [woocommerceDisconnectId, setWoocommerceDisconnectId] = useState<string | null>(null);
  const [filterTab, setFilterTab] = useState<FilterTab>("all");
  const [categoryFilter, setCategoryFilter] = useState<"all" | PlatformCategory>("all");
  const [search, setSearch] = useState("");

  const fetchConnections = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const token = await user.getIdToken();
      const [shopifyRes, ebayRes, shipstationRes, veeqoRes, woocommerceRes, tiktokRes, amazonRes, etsyRes] =
        await Promise.all([
        fetch("/api/integrations/shopify-connections", { headers: { Authorization: `Bearer ${token}` } }),
        fetch("/api/integrations/ebay-connections", { headers: { Authorization: `Bearer ${token}` } }),
        fetch("/api/integrations/shipstation-connections", { headers: { Authorization: `Bearer ${token}` } }),
        fetch("/api/integrations/veeqo-connections", { headers: { Authorization: `Bearer ${token}` } }),
        fetch("/api/integrations/woocommerce-connections", { headers: { Authorization: `Bearer ${token}` } }),
        fetch("/api/integrations/tiktok-connections", { headers: { Authorization: `Bearer ${token}` } }),
        fetch("/api/integrations/amazon-connections", { headers: { Authorization: `Bearer ${token}` } }),
        fetch("/api/integrations/etsy-connections", { headers: { Authorization: `Bearer ${token}` } }),
      ]);
      if (shopifyRes.ok) {
        const data = await shopifyRes.json();
        setShopifyConnections(data.connections ?? []);
      }
      if (ebayRes.ok) {
        const data = await ebayRes.json();
        setEbayConnections(data.connections ?? []);
      }
      if (shipstationRes.ok) {
        const data = await shipstationRes.json();
        setShipstationConnections(data.connections ?? []);
      }
      if (veeqoRes.ok) {
        const data = await veeqoRes.json();
        setVeeqoConnections(data.connections ?? []);
      }
      if (woocommerceRes.ok) {
        const data = await woocommerceRes.json();
        setWoocommerceConnections(data.connections ?? []);
      }
      if (tiktokRes.ok) {
        const data = await tiktokRes.json();
        setTiktokConnections(data.connections ?? []);
      }
      if (amazonRes.ok) {
        const data = await amazonRes.json();
        setAmazonConnections(data.connections ?? []);
      }
      if (etsyRes.ok) {
        const data = await etsyRes.json();
        setEtsyConnections(data.connections ?? []);
      }
    } catch {
      setShopifyConnections([]);
      setEbayConnections([]);
      setShipstationConnections([]);
      setVeeqoConnections([]);
      setWoocommerceConnections([]);
      setTiktokConnections([]);
      setAmazonConnections([]);
      setEtsyConnections([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchConnections();
  }, [user?.uid]);

  const totalConnections =
    shopifyConnections.length +
    ebayConnections.length +
    shipstationConnections.length +
    veeqoConnections.length +
    woocommerceConnections.length +
    tiktokConnections.length +
    amazonConnections.length +
    etsyConnections.length;

  const liveConnectedPlatforms = [
    shopifyConnections.length > 0,
    ebayConnections.length > 0,
    shipstationConnections.length > 0,
    veeqoConnections.length > 0,
    woocommerceConnections.length > 0,
    tiktokConnections.length > 0,
    amazonConnections.length > 0,
    etsyConnections.length > 0,
  ].filter(Boolean).length;

  const grantedPlatforms = useMemo(() => {
    return PLATFORMS.filter((p) => {
      if (p.status === "coming_soon") return false;
      if (!isLiveIntegrationPlatform(p.id)) return false;
      // Keep pack-sold platforms visible even when the admin has not granted connect yet.
      if (canSeeIntegrationPlatformCard(userProfile, p.id)) return true;
      const cfg = INTEGRATION_PLATFORMS.find((x) => x.id === p.id);
      if (!cfg) return false;
      return (
        isFeatureAllowedByUserPack(userProfile, "integrations") ||
        isFeatureAllowedByUserPack(userProfile, cfg.integrationFeature) ||
        isFeatureAllowedByUserPack(userProfile, cfg.ordersFeature)
      );
    });
  }, [userProfile]);

  const notifyPlatformRestricted = () => {
    toast({
      variant: "destructive",
      title: FEATURE_RESTRICTED_TITLE,
      description: featureRestrictedDescription(userProfile?.organizationId),
    });
  };

  const ensureCanConnectPlatform = (platformId: IntegrationPlatformId) => {
    if (canConnectIntegrationPlatform(userProfile, platformId)) return true;
    notifyPlatformRestricted();
    return false;
  };

  const visiblePlatforms = useMemo(() => {
    const q = search.trim().toLowerCase();
    return grantedPlatforms.filter((p) => {
      if (categoryFilter !== "all" && p.category !== categoryFilter) return false;
      if (q && !`${p.name} ${p.description} ${p.categoryLabel}`.toLowerCase().includes(q)) return false;
      const n = connectionCountFor(
        p.id,
        shopifyConnections,
        ebayConnections,
        shipstationConnections,
        veeqoConnections,
        woocommerceConnections,
        tiktokConnections,
        amazonConnections,
        etsyConnections
      );
      if (filterTab === "connected") return p.status === "live" && n > 0;
      if (filterTab === "available") return p.status === "live" && n === 0;
      if (filterTab === "soon") return p.status === "coming_soon";
      return true;
    });
  }, [
    search,
    categoryFilter,
    filterTab,
    shopifyConnections,
    ebayConnections,
    shipstationConnections,
    veeqoConnections,
    woocommerceConnections,
    tiktokConnections,
    amazonConnections,
    etsyConnections,
    grantedPlatforms,
    userProfile,
  ]);

  const handleConnectTikTok = () => {
    if (!ensureCanConnectPlatform("tiktok")) return;
    setTiktokConnectLoading(true);
    window.location.href = "/api/tiktok/install";
  };

  const handleConnectEtsy = () => {
    if (!ensureCanConnectPlatform("etsy")) return;
    setEtsyConnectLoading(true);
    window.location.href = "/api/etsy/install";
  };

  const handleDisconnectTikTok = async (id: string) => {
    if (!user) return;
    setTiktokDisconnectId(id);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/integrations/tiktok-connections?id=${encodeURIComponent(id)}&removeInventory=true`,
        { method: "DELETE", headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to disconnect");
      }
      toast({ title: "Disconnected", description: "TikTok Shop has been disconnected." });
      fetchConnections();
    } catch (err: unknown) {
      toast({
        variant: "destructive",
        title: "Error",
        description: err instanceof Error ? err.message : "Could not disconnect.",
      });
    } finally {
      setTiktokDisconnectId(null);
    }
  };

  const handleDisconnectEtsy = async (id: string) => {
    if (!user) return;
    setEtsyDisconnectId(id);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/integrations/etsy-connections?id=${encodeURIComponent(id)}&removeInventory=true`,
        { method: "DELETE", headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to disconnect");
      }
      toast({ title: "Disconnected", description: "Etsy shop has been disconnected." });
      fetchConnections();
    } catch (err: unknown) {
      toast({
        variant: "destructive",
        title: "Error",
        description: err instanceof Error ? err.message : "Could not disconnect.",
      });
    } finally {
      setEtsyDisconnectId(null);
    }
  };

  const handleConnectShopify = () => {
    if (!ensureCanConnectPlatform("shopify")) return;
    let shop = shopInput.trim().toLowerCase().replace(/\.myshopify\.com$/i, "");
    shop = shop.replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "");
    if (!shop) {
      toast({
        variant: "destructive",
        title: "Enter your store name",
        description: "Use only letters, numbers, or hyphens (e.g. mystore or my-store). No spaces.",
      });
      return;
    }
    const shopDomain = shop.includes(".myshopify.com") ? shop : `${shop}.myshopify.com`;
    setConnectDialogOpen(false);
    setShopInput("");
    window.location.href = `/api/shopify/install?shop=${encodeURIComponent(shopDomain)}`;
  };

  const handleDisconnect = async (id: string, removeInventory: boolean) => {
    if (!user) return;
    setDisconnectingId(id);
    try {
      const token = await user.getIdToken();
      const url = `/api/integrations/shopify-connections?id=${encodeURIComponent(id)}${removeInventory ? "&removeInventory=true" : ""}`;
      const res = await fetch(url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to disconnect");
      }
      const data = await res.json().catch(() => ({}));
      const removed = (data.removedInventoryCount as number) ?? 0;
      toast({
        title: "Disconnected",
        description:
          removed > 0
            ? `Shopify store disconnected. ${removed} linked product(s) removed from your inventory.`
            : "Shopify store has been disconnected.",
      });
      setDisconnectDialogOpen(false);
      setPendingDisconnect(null);
      fetchConnections();
    } catch (err: unknown) {
      toast({
        variant: "destructive",
        title: "Error",
        description: err instanceof Error ? err.message : "Could not disconnect.",
      });
    } finally {
      setDisconnectingId(null);
    }
  };

  const openDisconnectDialog = (conn: ShopifyConnectionSummary) => {
    setPendingDisconnect({
      id: conn.id,
      shopName: conn.shopName || conn.shop?.replace(".myshopify.com", "") || "this store",
    });
    setDisconnectDialogOpen(true);
  };

  const handleConnectEbay = async (addNew?: boolean) => {
    if (!ensureCanConnectPlatform("ebay")) return;
    if (!user) return;
    setEbayConnectLoading(true);
    try {
      const token = await user.getIdToken();
      const url = addNew ? "/api/integrations/ebay/authorize-url?addNew=true" : "/api/integrations/ebay/authorize-url";
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({ variant: "destructive", title: "eBay", description: data.error || "Could not start connection." });
        return;
      }
      if (data.url) window.location.href = data.url;
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Error",
        description: e instanceof Error ? e.message : "Failed to connect eBay.",
      });
    } finally {
      setEbayConnectLoading(false);
    }
  };

  const handleDisconnectEbay = async (id: string, removeInventory: boolean) => {
    if (!user) return;
    setEbayDisconnectId(id);
    try {
      const token = await user.getIdToken();
      const url = `/api/integrations/ebay-connections?id=${encodeURIComponent(id)}${
        removeInventory ? "&removeInventory=true" : ""
      }`;
      const res = await fetch(url, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to disconnect");
      }
      const data = await res.json().catch(() => ({}));
      toast({
        title: "Disconnected",
        description:
          removeInventory && data.removedInventoryCount
            ? `eBay disconnected and ${data.removedInventoryCount} linked product(s) removed.`
            : "eBay account has been disconnected.",
      });
      setEbayDisconnectDialogOpen(false);
      setPendingEbayDisconnect(null);
      fetchConnections();
    } catch (err: unknown) {
      toast({
        variant: "destructive",
        title: "Error",
        description: err instanceof Error ? err.message : "Could not disconnect.",
      });
    } finally {
      setEbayDisconnectId(null);
    }
  };

  const handleConnectAmazon = async (addNew?: boolean) => {
    if (!ensureCanConnectPlatform("amazon")) return;
    if (!user) return;
    setAmazonConnectLoading(true);
    try {
      const token = await user.getIdToken();
      const url = addNew
        ? "/api/integrations/amazon/authorize-url?addNew=true"
        : "/api/integrations/amazon/authorize-url";
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast({
          variant: "destructive",
          title: "Amazon",
          description: data.error || "Could not start connection.",
        });
        return;
      }
      if (data.url) {
        try {
          const consent = new URL(data.url);
          const state = consent.searchParams.get("state");
          if (state) sessionStorage.setItem("amazon_oauth_state", state);
        } catch {
          /* ignore */
        }
        window.location.href = data.url;
      }
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Error",
        description: e instanceof Error ? e.message : "Failed to connect Amazon.",
      });
    } finally {
      setAmazonConnectLoading(false);
    }
  };

  const handleDisconnectAmazon = async (id: string) => {
    if (!user) return;
    setAmazonDisconnectId(id);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/integrations/amazon-connections?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to disconnect");
      }
      toast({ title: "Disconnected", description: "Amazon account has been disconnected." });
      fetchConnections();
    } catch (err: unknown) {
      toast({
        variant: "destructive",
        title: "Error",
        description: err instanceof Error ? err.message : "Could not disconnect.",
      });
    } finally {
      setAmazonDisconnectId(null);
    }
  };

  const handleConnectShipStation = async () => {
    if (!ensureCanConnectPlatform("shipstation")) return;
    if (!user) return;
    if (!shipstationApiKey.trim() || !shipstationApiSecret.trim()) {
      toast({
        variant: "destructive",
        title: "Missing credentials",
        description: "Enter both API Key and API Secret from ShipStation Settings → API.",
      });
      return;
    }
    setShipstationConnecting(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/integrations/shipstation/connect", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          apiKey: shipstationApiKey.trim(),
          apiSecret: shipstationApiSecret.trim(),
          accountLabel: shipstationLabel.trim() || "ShipStation",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to connect ShipStation");
      toast({
        title: "ShipStation connected",
        description: `Synced ${data.synced ?? 0} orders (${data.withLabels ?? 0} with purchased labels).`,
      });
      setShipstationDialogOpen(false);
      setShipstationApiKey("");
      setShipstationApiSecret("");
      setShipstationLabel("");
      fetchConnections();
    } catch (err: unknown) {
      toast({
        variant: "destructive",
        title: "ShipStation",
        description: err instanceof Error ? err.message : "Could not connect.",
      });
    } finally {
      setShipstationConnecting(false);
    }
  };

  const handleDisconnectShipStation = async (id: string) => {
    if (!user) return;
    setShipstationDisconnectId(id);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/integrations/shipstation-connections?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to disconnect");
      }
      toast({ title: "Disconnected", description: "ShipStation account removed." });
      fetchConnections();
    } catch (err: unknown) {
      toast({
        variant: "destructive",
        title: "Error",
        description: err instanceof Error ? err.message : "Could not disconnect.",
      });
    } finally {
      setShipstationDisconnectId(null);
    }
  };

  const handleConnectVeeqo = async () => {
    if (!ensureCanConnectPlatform("veeqo")) return;
    if (!user) return;
    if (!veeqoApiKey.trim()) {
      toast({
        variant: "destructive",
        title: "Missing API key",
        description: "Enter your Veeqo private API key from Veeqo Settings → API.",
      });
      return;
    }
    setVeeqoConnecting(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/integrations/veeqo/connect", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          apiKey: veeqoApiKey.trim(),
          accountLabel: veeqoLabel.trim() || "Veeqo",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to connect Veeqo");
      toast({
        title: "Veeqo connected",
        description: `Synced ${data.synced ?? 0} orders${
          data.withLabels != null ? ` (${data.withLabels} with labels)` : ""
        }.`,
      });
      setVeeqoDialogOpen(false);
      setVeeqoApiKey("");
      setVeeqoLabel("");
      fetchConnections();
    } catch (err: unknown) {
      toast({
        variant: "destructive",
        title: "Veeqo",
        description: err instanceof Error ? err.message : "Could not connect.",
      });
    } finally {
      setVeeqoConnecting(false);
    }
  };

  const handleDisconnectVeeqo = async (id: string) => {
    if (!user) return;
    setVeeqoDisconnectId(id);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/integrations/veeqo-connections?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to disconnect");
      }
      toast({ title: "Disconnected", description: "Veeqo account removed." });
      fetchConnections();
    } catch (err: unknown) {
      toast({
        variant: "destructive",
        title: "Error",
        description: err instanceof Error ? err.message : "Could not disconnect.",
      });
    } finally {
      setVeeqoDisconnectId(null);
    }
  };

  const handleConnectWooCommerce = async () => {
    if (!ensureCanConnectPlatform("woocommerce")) return;
    if (!user) return;
    if (!woocommerceStoreUrl.trim() || !woocommerceConsumerKey.trim() || !woocommerceConsumerSecret.trim()) {
      toast({
        variant: "destructive",
        title: "Missing credentials",
        description: "Enter store URL, Consumer Key, and Consumer Secret from WooCommerce → Settings → Advanced → REST API.",
      });
      return;
    }
    setWoocommerceConnecting(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch("/api/integrations/woocommerce/connect", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          storeUrl: woocommerceStoreUrl.trim(),
          consumerKey: woocommerceConsumerKey.trim(),
          consumerSecret: woocommerceConsumerSecret.trim(),
          accountLabel: woocommerceLabel.trim() || "WooCommerce",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to connect WooCommerce");
      toast({
        title: "WooCommerce connected",
        description: `Synced ${data.synced ?? 0} orders (${data.openCount ?? 0} open).`,
      });
      setWoocommerceDialogOpen(false);
      setWoocommerceStoreUrl("");
      setWoocommerceConsumerKey("");
      setWoocommerceConsumerSecret("");
      setWoocommerceLabel("");
      fetchConnections();
    } catch (err: unknown) {
      toast({
        variant: "destructive",
        title: "WooCommerce",
        description: err instanceof Error ? err.message : "Could not connect.",
      });
    } finally {
      setWoocommerceConnecting(false);
    }
  };

  const handleDisconnectWooCommerce = async (id: string) => {
    if (!user) return;
    setWoocommerceDisconnectId(id);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/integrations/woocommerce-connections?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Failed to disconnect");
      }
      toast({ title: "Disconnected", description: "WooCommerce store removed." });
      fetchConnections();
    } catch (err: unknown) {
      toast({
        variant: "destructive",
        title: "Error",
        description: err instanceof Error ? err.message : "Could not disconnect.",
      });
    } finally {
      setWoocommerceDisconnectId(null);
    }
  };

  const formatConnectedAt = (raw: ShopifyConnectionSummary["connectedAt"]) => {
    if (!raw) return "—";
    if (typeof raw === "string") return format(new Date(raw), "PP");
    if (typeof raw === "object" && "seconds" in raw && raw.seconds) return format(new Date(raw.seconds * 1000), "PP");
    return "—";
  };

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-6 sm:space-y-8 pb-2 sm:pb-4">
      {/* Hero */}
      <div className="relative overflow-hidden rounded-2xl border border-border/60 bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 px-4 py-6 text-white shadow-xl sm:px-8 sm:py-8 md:px-10 md:py-10">
        <div
          className="pointer-events-none absolute -right-20 -top-20 h-64 w-64 rounded-full bg-emerald-500/20 blur-3xl"
          aria-hidden
        />
        <div
          className="pointer-events-none absolute -bottom-24 -left-16 h-56 w-56 rounded-full bg-violet-500/15 blur-3xl"
          aria-hidden
        />
        <div className="relative flex flex-col gap-6 md:flex-row md:items-center md:justify-between md:gap-8">
          <div className="min-w-0 max-w-2xl space-y-3 md:flex-1">
            <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-emerald-200/90 backdrop-blur-sm">
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              Connected commerce
            </div>
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl md:text-4xl lg:text-[2.5rem] lg:leading-tight">
              Integrations hub
            </h1>
            <p className="text-sm leading-relaxed text-slate-300 sm:text-base md:max-w-xl lg:max-w-2xl">
              One place to connect marketplaces, storefronts, and shipping tools. Live channels sync orders automatically;
              upcoming platforms are shown so you can plan ahead.
            </p>
          </div>
          <div className="grid w-full grid-cols-3 gap-2 sm:gap-3 md:w-auto md:min-w-[min(100%,20rem)] md:max-w-md md:shrink-0 lg:min-w-[22rem] lg:max-w-none">
            <div
              className="rounded-xl border border-white/10 bg-white/5 px-2 py-2.5 backdrop-blur-sm sm:px-4 sm:py-3"
              title="Total connected store and marketplace links"
            >
              <p className="text-[10px] font-semibold uppercase leading-tight tracking-wider text-slate-400 sm:text-[11px]">
                Active links
              </p>
              <p className="text-xl font-bold tabular-nums sm:text-2xl">{loading ? "—" : totalConnections}</p>
            </div>
            <div
              className="rounded-xl border border-white/10 bg-white/5 px-2 py-2.5 backdrop-blur-sm sm:px-4 sm:py-3"
              title="Live platforms in use"
            >
              <p className="text-[10px] font-semibold uppercase leading-tight tracking-wider text-slate-400 sm:text-[11px]">
                <span className="sm:hidden">Live use</span>
                <span className="hidden sm:inline">Live platforms</span>
              </p>
              <p className="text-xl font-bold tabular-nums sm:text-2xl">{loading ? "—" : liveConnectedPlatforms}</p>
            </div>
            <div
              className="rounded-xl border border-white/10 bg-white/5 px-2 py-2.5 backdrop-blur-sm sm:px-4 sm:py-3"
              title="Platforms in catalog"
            >
              <p className="text-[10px] font-semibold uppercase leading-tight tracking-wider text-slate-400 sm:text-[11px]">
                <span className="sm:hidden">Catalog</span>
                <span className="hidden sm:inline">Catalog size</span>
              </p>
              <p className="text-xl font-bold tabular-nums sm:text-2xl">{grantedPlatforms.length}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Toolbar */}
      <Card className="border-border/80 shadow-sm">
        <CardContent className="flex flex-col gap-4 p-4 sm:p-5 md:p-6">
          <div className="relative min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search platforms (Shopify, ShipStation, TikTok…)"
              className="h-11 min-h-11 pl-10 text-base sm:text-sm"
            />
          </div>
          <div className="flex min-w-0 flex-col gap-4 md:flex-row md:items-start md:justify-between md:gap-6">
            <Tabs value={filterTab} onValueChange={(v) => setFilterTab(v as FilterTab)} className="w-full min-w-0 md:max-w-[min(100%,36rem)]">
              <TabsList className="grid h-auto w-full grid-cols-2 gap-1 p-1 sm:inline-flex sm:w-full sm:flex-wrap sm:justify-start md:w-auto md:flex-nowrap">
                <TabsTrigger
                  value="all"
                  className="min-h-10 flex-1 px-2 text-xs sm:min-h-9 sm:flex-none sm:px-3 sm:text-sm"
                >
                  All
                </TabsTrigger>
                <TabsTrigger
                  value="connected"
                  className="min-h-10 flex-1 px-2 text-xs sm:min-h-9 sm:flex-none sm:px-3 sm:text-sm"
                >
                  Connected
                </TabsTrigger>
                <TabsTrigger
                  value="available"
                  className="min-h-10 flex-1 px-2 text-xs sm:min-h-9 sm:flex-none sm:px-3 sm:text-sm"
                >
                  <span className="sm:hidden">Ready</span>
                  <span className="hidden sm:inline">Ready to connect</span>
                </TabsTrigger>
                <TabsTrigger
                  value="soon"
                  className="min-h-10 flex-1 px-2 text-xs sm:min-h-9 sm:flex-none sm:px-3 sm:text-sm"
                >
                  <span className="sm:hidden">Soon</span>
                  <span className="hidden sm:inline">Coming soon</span>
                </TabsTrigger>
              </TabsList>
            </Tabs>
            <div className="flex min-w-0 flex-wrap gap-2 md:max-w-[min(100%,28rem)] md:justify-end lg:max-w-none">
              {CATEGORY_OPTIONS.map((c) => (
                <Button
                  key={c.id}
                  type="button"
                  size="sm"
                  variant={categoryFilter === c.id ? "default" : "outline"}
                  className={cn(
                    "min-h-9 shrink-0 rounded-full text-xs touch-manipulation",
                    categoryFilter === c.id && "shadow-md"
                  )}
                  onClick={() => setCategoryFilter(c.id)}
                >
                  {c.label}
                </Button>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Grid */}
      {loading ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed py-20 text-muted-foreground">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-sm">Loading your connections…</p>
        </div>
      ) : grantedPlatforms.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center justify-center gap-2 py-16 text-center">
            <Plug className="h-10 w-10 text-muted-foreground/50" />
            <p className="font-medium">No integrations enabled</p>
            <p className="max-w-md text-sm text-muted-foreground">
              Your account does not have access to any integration platforms yet.{" "}
              {isWhiteLabelOrganizationId(userProfile?.organizationId)
                ? "Contact the sales team"
                : "Contact your admin"}{" "}
              to enable Shopify, TikTok, or other channels.
            </p>
          </CardContent>
        </Card>
      ) : visiblePlatforms.length === 0 ? (
        <Card className="border-dashed">
          <CardContent className="flex flex-col items-center justify-center gap-2 py-16 text-center">
            <Plug className="h-10 w-10 text-muted-foreground/50" />
            <p className="font-medium">No platforms match your filters</p>
            <p className="text-sm text-muted-foreground">Try &quot;All&quot; or clear search.</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={() => {
                setFilterTab("all");
                setCategoryFilter("all");
                setSearch("");
              }}
            >
              Reset filters
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3 lg:gap-6">
          {visiblePlatforms.map((p) => {
            const count = connectionCountFor(
              p.id,
              shopifyConnections,
              ebayConnections,
              shipstationConnections,
              veeqoConnections,
              woocommerceConnections,
              tiktokConnections,
              amazonConnections,
              etsyConnections
            );
            const isLive = p.status === "live";
            const isSoon = p.status === "coming_soon";

            return (
              <Card
                key={p.id}
                className={cn(
                  "group relative flex flex-col overflow-hidden border-0 bg-card shadow-md ring-1 transition-shadow hover:shadow-lg",
                  p.ring
                )}
              >
                <div
                  className={cn(
                    "h-1.5 w-full bg-gradient-to-r opacity-90",
                    p.accent
                  )}
                />
                <CardHeader className="space-y-3 px-4 pb-3 pt-4 sm:px-6 sm:pt-6">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                    <div className="flex min-w-0 flex-1 items-start gap-3">
                      <div
                        className={cn(
                          "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white shadow-sm ring-1 ring-black/[0.06] sm:h-12 sm:w-12 dark:bg-slate-50 dark:ring-white/10"
                        )}
                      >
                        <PlatformBrandLogo platformId={p.id} shortName={p.shortName} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <CardTitle className="text-base leading-tight sm:text-lg">{p.name}</CardTitle>
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          <Badge variant="outline" className="text-[10px] font-normal text-muted-foreground">
                            {p.categoryLabel}
                          </Badge>
                          {isLive ? (
                            <Badge className="border-0 bg-sky-600 text-[10px] hover:bg-sky-600/90">Live</Badge>
                          ) : (
                            <Badge variant="secondary" className="text-[10px]">
                              Roadmap
                            </Badge>
                          )}
                          {isLive && count > 0 ? (
                            <Badge className="border-0 bg-emerald-600 text-[10px] hover:bg-emerald-600/90">
                              <Link2 className="mr-1 h-3 w-3" />
                              Connected · {count}
                            </Badge>
                          ) : isLive ? (
                            <Badge variant="outline" className="text-[10px] text-amber-700 border-amber-200 bg-amber-50">
                              Not connected
                            </Badge>
                          ) : null}
                        </div>
                      </div>
                    </div>
                    {isLive && p.id === "shopify" && (
                      <Button
                        size="sm"
                        className="h-10 w-full shrink-0 touch-manipulation shadow-sm sm:h-9 sm:w-auto"
                        onClick={() => {
                          if (!ensureCanConnectPlatform("shopify")) return;
                          setConnectDialogOpen(true);
                        }}
                      >
                        <Plus className="h-4 w-4 sm:mr-1" />
                        {count > 0 ? "Add store" : "Connect"}
                      </Button>
                    )}
                    {isLive && p.id === "ebay" && (
                      <Button
                        size="sm"
                        className="h-10 w-full shrink-0 touch-manipulation shadow-sm sm:h-9 sm:w-auto"
                        onClick={() => handleConnectEbay(ebayConnections.length > 0)}
                        disabled={ebayConnectLoading}
                      >
                        {ebayConnectLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <>
                            <Plus className="h-4 w-4 sm:mr-1" />
                            {count > 0 ? "Add account" : "Connect"}
                          </>
                        )}
                      </Button>
                    )}
                    {isLive && p.id === "shipstation" && (
                      <Button
                        size="sm"
                        className="h-10 w-full shrink-0 touch-manipulation shadow-sm sm:h-9 sm:w-auto"
                        onClick={() => {
                          if (!ensureCanConnectPlatform("shipstation")) return;
                          setShipstationDialogOpen(true);
                        }}
                      >
                        <Plus className="h-4 w-4 sm:mr-1" />
                        {count > 0 ? "Add account" : "Connect"}
                      </Button>
                    )}
                    {isLive && p.id === "veeqo" && (
                      <Button
                        size="sm"
                        className="h-10 w-full shrink-0 touch-manipulation shadow-sm sm:h-9 sm:w-auto"
                        onClick={() => {
                          if (!ensureCanConnectPlatform("veeqo")) return;
                          setVeeqoDialogOpen(true);
                        }}
                      >
                        <Plus className="h-4 w-4 sm:mr-1" />
                        {count > 0 ? "Add account" : "Connect"}
                      </Button>
                    )}
                    {isLive && p.id === "woocommerce" && (
                      <Button
                        size="sm"
                        className="h-10 w-full shrink-0 touch-manipulation shadow-sm sm:h-9 sm:w-auto"
                        onClick={() => {
                          if (!ensureCanConnectPlatform("woocommerce")) return;
                          setWoocommerceDialogOpen(true);
                        }}
                      >
                        <Plus className="h-4 w-4 sm:mr-1" />
                        {count > 0 ? "Add store" : "Connect"}
                      </Button>
                    )}
                    {isLive && p.id === "tiktok" && (
                      <Button
                        size="sm"
                        className="h-10 w-full shrink-0 touch-manipulation shadow-sm sm:h-9 sm:w-auto"
                        onClick={handleConnectTikTok}
                        disabled={tiktokConnectLoading}
                      >
                        {tiktokConnectLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <>
                            <Plus className="h-4 w-4 sm:mr-1" />
                            {count > 0 ? "Add shop" : "Connect"}
                          </>
                        )}
                      </Button>
                    )}
                    {isLive && p.id === "etsy" && (
                      <Button
                        size="sm"
                        className="h-10 w-full shrink-0 touch-manipulation shadow-sm sm:h-9 sm:w-auto"
                        onClick={handleConnectEtsy}
                        disabled={etsyConnectLoading}
                      >
                        {etsyConnectLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <>
                            <Plus className="h-4 w-4 sm:mr-1" />
                            {count > 0 ? "Add shop" : "Connect"}
                          </>
                        )}
                      </Button>
                    )}
                    {isLive && p.id === "amazon" && (
                      <Button
                        size="sm"
                        className="h-10 w-full shrink-0 touch-manipulation shadow-sm sm:h-9 sm:w-auto"
                        onClick={() => handleConnectAmazon(amazonConnections.length > 0)}
                        disabled={amazonConnectLoading}
                      >
                        {amazonConnectLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <>
                            <Plus className="h-4 w-4 sm:mr-1" />
                            {count > 0 ? "Add account" : "Connect"}
                          </>
                        )}
                      </Button>
                    )}
                  </div>
                  <CardDescription className="text-sm leading-relaxed">{p.description}</CardDescription>
                </CardHeader>
                <CardContent className="mt-auto flex flex-1 flex-col gap-3 px-4 pb-4 pt-0 sm:px-6 sm:pb-6">
                  {isSoon && (
                    <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-muted-foreground/20 bg-muted/20 px-4 py-8 text-center">
                      <Store className="mb-2 h-8 w-8 text-muted-foreground/40" />
                      <p className="text-sm font-medium text-muted-foreground">Coming soon</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        We&apos;ll announce when {p.name} is available for your workspace.
                      </p>
                    </div>
                  )}

                  {p.id === "shipstation" && isLive && (
                    <>
                      {shipstationConnections.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                          No ShipStation account linked. Use <strong className="text-foreground">Connect</strong> with
                          your API Key and Secret from ShipStation Settings → Account → API Settings.
                          After connect, orders and labels sync automatically.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {shipstationConnections.map((conn) => (
                            <div
                              key={conn.id}
                              className="flex flex-col gap-2 rounded-lg border px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium">{conn.accountLabel || "ShipStation"}</p>
                                <p className="text-[11px] text-muted-foreground">
                                  Since {formatConnectedAt(conn.connectedAt)}
                                  {conn.apiKeyHint ? ` · Key ${conn.apiKeyHint}` : ""}
                                  {conn.lastSyncLabeledCount != null
                                    ? ` · ${conn.lastSyncLabeledCount} labeled`
                                    : ""}
                                </p>
                              </div>
                              <div className="flex flex-wrap gap-2">
                                <Button variant="outline" size="sm" className="h-8" asChild>
                                  <Link
                                    href={`/dashboard/shipstation-orders?connectionId=${encodeURIComponent(conn.id)}`}
                                  >
                                    <Package className="mr-1 h-3.5 w-3.5" />
                                    Orders
                                  </Link>
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 text-destructive"
                                  disabled={shipstationDisconnectId === conn.id}
                                  onClick={() => void handleDisconnectShipStation(conn.id)}
                                >
                                  {shipstationDisconnectId === conn.id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-3.5 w-3.5" />
                                  )}
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {p.id === "veeqo" && isLive && (
                    <>
                      {veeqoConnections.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                          No Veeqo account linked. Use <strong className="text-foreground">Connect</strong> with
                          your private API key from Veeqo Settings → API. After connect, sync orders and buy labels
                          from PrepCorex.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {veeqoConnections.map((conn) => (
                            <div
                              key={conn.id}
                              className="flex flex-col gap-2 rounded-lg border px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium">{conn.accountLabel || "Veeqo"}</p>
                                <p className="text-[11px] text-muted-foreground">
                                  Since {formatConnectedAt(conn.connectedAt)}
                                  {conn.apiKeyHint ? ` · Key ${conn.apiKeyHint}` : ""}
                                  {conn.lastSyncOrderCount != null
                                    ? ` · ${conn.lastSyncOrderCount} synced`
                                    : ""}
                                </p>
                              </div>
                              <div className="flex flex-wrap gap-2">
                                <Button variant="outline" size="sm" className="h-8" asChild>
                                  <Link
                                    href={`/dashboard/veeqo-orders?connectionId=${encodeURIComponent(conn.id)}`}
                                  >
                                    <Package className="mr-1 h-3.5 w-3.5" />
                                    Orders
                                  </Link>
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 text-destructive"
                                  disabled={veeqoDisconnectId === conn.id}
                                  onClick={() => void handleDisconnectVeeqo(conn.id)}
                                >
                                  {veeqoDisconnectId === conn.id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-3.5 w-3.5" />
                                  )}
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {p.id === "woocommerce" && isLive && (
                    <>
                      {woocommerceConnections.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                          No WooCommerce store linked. Use <strong className="text-foreground">Connect</strong> with
                          your store URL and REST API keys from WooCommerce → Settings → Advanced → REST API.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {woocommerceConnections.map((conn) => (
                            <div
                              key={conn.id}
                              className="flex flex-col gap-2 rounded-lg border px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium">{conn.accountLabel || "WooCommerce"}</p>
                                <p className="text-[11px] text-muted-foreground">
                                  {conn.storeUrl ? `${conn.storeUrl} · ` : ""}
                                  Since {formatConnectedAt(conn.connectedAt)}
                                  {conn.consumerKeyHint ? ` · Key ${conn.consumerKeyHint}` : ""}
                                  {conn.lastSyncOpenCount != null
                                    ? ` · ${conn.lastSyncOpenCount} open`
                                    : ""}
                                </p>
                              </div>
                              <div className="flex flex-wrap gap-2">
                                <Button variant="outline" size="sm" className="h-8" asChild>
                                  <Link
                                    href={`/dashboard/woocommerce-orders?connectionId=${encodeURIComponent(conn.id)}`}
                                  >
                                    <Package className="mr-1 h-3.5 w-3.5" />
                                    Orders
                                  </Link>
                                </Button>
                                <Button variant="outline" size="sm" className="h-8" asChild>
                                  <Link
                                    href={`/dashboard/integrations/woocommerce/products?connectionId=${encodeURIComponent(conn.id)}`}
                                  >
                                    Products
                                  </Link>
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 text-destructive"
                                  disabled={woocommerceDisconnectId === conn.id}
                                  onClick={() => void handleDisconnectWooCommerce(conn.id)}
                                >
                                  {woocommerceDisconnectId === conn.id ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-3.5 w-3.5" />
                                  )}
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {p.id === "shopify" && isLive && (
                    <>
                      {shopifyConnections.length === 0 ? (
                        <div className="rounded-xl border border-dashed bg-muted/15 px-4 py-6 text-center text-sm text-muted-foreground">
                          No stores linked yet. Use <strong className="text-foreground">Connect</strong> to add one.
                        </div>
                      ) : (
                        <ul className="space-y-2">
                          {shopifyConnections.map((conn) => (
                            <li
                              key={conn.id}
                              className="rounded-lg border bg-background/80 p-3 shadow-sm ring-1 ring-border/50"
                            >
                              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                <div className="min-w-0">
                                  <p className="truncate font-medium">{conn.shopName || conn.shop}</p>
                                  <p className="truncate text-xs text-muted-foreground">{conn.shop}</p>
                                  <p className="text-[11px] text-muted-foreground">Since {formatConnectedAt(conn.connectedAt)}</p>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  <Button variant="secondary" size="sm" className="h-8" asChild>
                                    <Link
                                      href={`/dashboard/integrations/shopify/products?shop=${encodeURIComponent(conn.shop)}`}
                                    >
                                      <Package className="h-3.5 w-3.5 mr-1" />
                                      {Array.isArray(conn.selectedVariants) && conn.selectedVariants.length > 0
                                        ? `${conn.selectedVariants.length} products`
                                        : "Products"}
                                    </Link>
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-8 text-destructive hover:text-destructive"
                                    onClick={() => openDisconnectDialog(conn)}
                                    disabled={disconnectingId === conn.id}
                                  >
                                    {disconnectingId === conn.id ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Trash2 className="h-3.5 w-3.5" />
                                    )}
                                  </Button>
                                </div>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}

                  {p.id === "ebay" && isLive && (
                    <>
                      {ebayConnections.length === 0 ? (
                        <div className="rounded-xl border border-dashed bg-muted/15 px-4 py-6 text-center text-sm text-muted-foreground">
                          No seller account linked. Use <strong className="text-foreground">Connect</strong> to authorize
                          eBay.
                        </div>
                      ) : (
                        <ul className="space-y-2">
                          {ebayConnections.map((conn) => (
                            <li
                              key={conn.id}
                              className="rounded-lg border bg-background/80 p-3 shadow-sm ring-1 ring-border/50"
                            >
                              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                <div className="min-w-0">
                                  <p className="font-medium">eBay · {conn.environment}</p>
                                  <p className="text-[11px] text-muted-foreground">Since {formatConnectedAt(conn.connectedAt)}</p>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  <Button variant="secondary" size="sm" className="h-8" asChild>
                                    <Link
                                      href={`/dashboard/integrations/ebay/listings?connectionId=${encodeURIComponent(conn.id)}`}
                                    >
                                      <ShoppingBag className="h-3.5 w-3.5 mr-1" />
                                      Listings
                                    </Link>
                                  </Button>
                                  <Button variant="secondary" size="sm" className="h-8" asChild>
                                    <Link
                                      href={`/dashboard/ebay-orders?connectionId=${encodeURIComponent(conn.id)}`}
                                    >
                                      <ShoppingCart className="h-3.5 w-3.5 mr-1" />
                                      Orders
                                    </Link>
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-8 text-destructive hover:text-destructive"
                                    onClick={() => {
                                      setPendingEbayDisconnect({
                                        id: conn.id,
                                        label: `eBay · ${conn.environment}`,
                                      });
                                      setEbayDisconnectDialogOpen(true);
                                    }}
                                    disabled={ebayDisconnectId === conn.id}
                                  >
                                    {ebayDisconnectId === conn.id ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Trash2 className="h-3.5 w-3.5" />
                                    )}
                                  </Button>
                                </div>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}

                  {p.id === "amazon" && isLive && (
                    <>
                      {amazonConnections.length === 0 ? (
                        <div className="rounded-xl border border-dashed bg-muted/15 px-4 py-6 text-center text-sm text-muted-foreground">
                          No Amazon seller linked yet. Use{" "}
                          <strong className="text-foreground">Connect</strong> to authorize Seller Central.
                        </div>
                      ) : (
                        <ul className="space-y-2">
                          {amazonConnections.map((conn) => (
                            <li
                              key={conn.id}
                              className="rounded-lg border bg-background/80 p-3 shadow-sm ring-1 ring-border/50"
                            >
                              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                <div className="min-w-0">
                                  <p className="font-medium truncate">
                                    {conn.storeName ||
                                      conn.marketplaces
                                        ?.map((m) => m.storeName || m.name || m.countryCode)
                                        .filter(Boolean)
                                        .slice(0, 2)
                                        .join(", ") ||
                                      (conn.sellingPartnerId
                                        ? `Seller ${conn.sellingPartnerId}`
                                        : "Amazon seller")}
                                  </p>
                                  <p className="text-[11px] text-muted-foreground">
                                    {conn.environment === "sandbox" ? "Sandbox" : "Production"}
                                    {" · "}
                                    Since {formatConnectedAt(conn.connectedAt)}
                                    {conn.marketplaces && conn.marketplaces.length > 0
                                      ? ` · ${conn.marketplaces
                                          .map((m) => m.countryCode || m.name || m.id)
                                          .filter(Boolean)
                                          .slice(0, 4)
                                          .join(", ")}`
                                      : ""}
                                  </p>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  <Button variant="secondary" size="sm" className="h-8" asChild>
                                    <Link
                                      href={`/dashboard/integrations/amazon/listings?connectionId=${encodeURIComponent(conn.id)}`}
                                    >
                                      <Package className="h-3.5 w-3.5 mr-1" />
                                      {Array.isArray(conn.selectedListings) && conn.selectedListings.length > 0
                                        ? `${conn.selectedListings.length} products`
                                        : Array.isArray(conn.selectedListingKeys) && conn.selectedListingKeys.length > 0
                                          ? `${conn.selectedListingKeys.length} products`
                                          : Array.isArray(conn.selectedAsinKeys) && conn.selectedAsinKeys.length > 0
                                            ? `${conn.selectedAsinKeys.length} products`
                                            : "Products"}
                                    </Link>
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-8 text-destructive hover:text-destructive"
                                    onClick={() => handleDisconnectAmazon(conn.id)}
                                    disabled={amazonDisconnectId === conn.id}
                                  >
                                    {amazonDisconnectId === conn.id ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Trash2 className="h-3.5 w-3.5" />
                                    )}
                                  </Button>
                                </div>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}

                  {p.id === "tiktok" && isLive && (
                    <>
                      <Alert className="border-fuchsia-200 bg-fuchsia-50/80 text-fuchsia-950 dark:border-fuchsia-900 dark:bg-fuchsia-950/40 dark:text-fuchsia-50">
                        <Info className="h-4 w-4 text-fuchsia-700 dark:text-fuchsia-300" />
                        <AlertTitle className="text-fuchsia-900 dark:text-fuchsia-100">
                          TikTok Shop · Partner Center review in progress
                        </AlertTitle>
                        <AlertDescription className="text-fuchsia-800/90 dark:text-fuchsia-200/90">
                          Connect a seller shop via TikTok OAuth to select products and pull orders. Public App Store
                          listing unlocks after TikTok approves PrepCoreX.
                        </AlertDescription>
                      </Alert>
                      {tiktokConnections.length === 0 ? (
                        <div className="rounded-xl border border-dashed bg-muted/15 px-4 py-6 text-center text-sm text-muted-foreground">
                          No TikTok Shop linked yet. Use <strong className="text-foreground">Connect</strong> to authorize.
                        </div>
                      ) : (
                        <ul className="space-y-2">
                          {tiktokConnections.map((conn) => (
                            <li
                              key={conn.id}
                              className="rounded-lg border bg-background/80 p-3 shadow-sm ring-1 ring-border/50"
                            >
                              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                <div className="min-w-0">
                                  <p className="truncate font-medium">{conn.shopName || conn.shopId}</p>
                                  <p className="truncate text-xs text-muted-foreground">
                                    {conn.region ? `${conn.region} · ` : ""}
                                    {conn.shopId}
                                  </p>
                                  <p className="text-[11px] text-muted-foreground">
                                    Since {formatConnectedAt(conn.connectedAt)}
                                  </p>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  <Button variant="secondary" size="sm" className="h-8" asChild>
                                    <Link
                                      href={`/dashboard/integrations/tiktok/products?connectionId=${encodeURIComponent(conn.id)}`}
                                    >
                                      <Package className="h-3.5 w-3.5 mr-1" />
                                      {Array.isArray(conn.selectedProducts) && conn.selectedProducts.length > 0
                                        ? `${conn.selectedProducts.length} products`
                                        : "Products"}
                                    </Link>
                                  </Button>
                                  <Button variant="secondary" size="sm" className="h-8" asChild>
                                    <Link
                                      href={`/dashboard/tiktok-orders?connectionId=${encodeURIComponent(conn.id)}`}
                                    >
                                      <ShoppingCart className="h-3.5 w-3.5 mr-1" />
                                      Orders
                                    </Link>
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-8 text-destructive hover:text-destructive"
                                    onClick={() => void handleDisconnectTikTok(conn.id)}
                                    disabled={tiktokDisconnectId === conn.id}
                                  >
                                    {tiktokDisconnectId === conn.id ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Trash2 className="h-3.5 w-3.5" />
                                    )}
                                  </Button>
                                </div>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}

                  {p.id === "etsy" && isLive && (
                    <>
                      <Alert className="border-orange-200 bg-orange-50/80 text-orange-950 dark:border-orange-900 dark:bg-orange-950/40 dark:text-orange-50">
                        <Info className="h-4 w-4 text-orange-700 dark:text-orange-300" />
                        <AlertTitle className="text-orange-900 dark:text-orange-100">
                          Etsy · OAuth connect
                        </AlertTitle>
                        <AlertDescription className="text-orange-800/90 dark:text-orange-200/90">
                          Connect your Etsy shop via OAuth to select listings and pull open orders into PrepCorex.
                        </AlertDescription>
                      </Alert>
                      {etsyConnections.length === 0 ? (
                        <div className="rounded-xl border border-dashed bg-muted/15 px-4 py-6 text-center text-sm text-muted-foreground">
                          No Etsy shop linked yet. Use <strong className="text-foreground">Connect</strong> to authorize.
                        </div>
                      ) : (
                        <ul className="space-y-2">
                          {etsyConnections.map((conn) => (
                            <li
                              key={conn.id}
                              className="rounded-lg border bg-background/80 p-3 shadow-sm ring-1 ring-border/50"
                            >
                              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                                <div className="min-w-0">
                                  <p className="truncate font-medium">{conn.shopName || conn.shopId}</p>
                                  <p className="truncate text-xs text-muted-foreground">{conn.shopId}</p>
                                  <p className="text-[11px] text-muted-foreground">
                                    Since {formatConnectedAt(conn.connectedAt)}
                                  </p>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                  <Button variant="secondary" size="sm" className="h-8" asChild>
                                    <Link
                                      href={`/dashboard/integrations/etsy/products?connectionId=${encodeURIComponent(conn.id)}`}
                                    >
                                      <Package className="h-3.5 w-3.5 mr-1" />
                                      {Array.isArray(conn.selectedProducts) && conn.selectedProducts.length > 0
                                        ? `${conn.selectedProducts.length} listings`
                                        : "Listings"}
                                    </Link>
                                  </Button>
                                  <Button variant="secondary" size="sm" className="h-8" asChild>
                                    <Link
                                      href={`/dashboard/etsy-orders?connectionId=${encodeURIComponent(conn.id)}`}
                                    >
                                      <ShoppingCart className="h-3.5 w-3.5 mr-1" />
                                      Orders
                                    </Link>
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-8 text-destructive hover:text-destructive"
                                    onClick={() => void handleDisconnectEtsy(conn.id)}
                                    disabled={etsyDisconnectId === conn.id}
                                  >
                                    {etsyDisconnectId === conn.id ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Trash2 className="h-3.5 w-3.5" />
                                    )}
                                  </Button>
                                </div>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog open={connectDialogOpen} onOpenChange={setConnectDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Connect Shopify store</DialogTitle>
            <DialogDescription>
              Enter your store name to connect via Shopify&apos;s secure OAuth flow. You will approve permissions on
              Shopify&apos;s screen.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-2">
              <Label>Store name</Label>
              <Input
                placeholder="e.g. mystore or my-store"
                value={shopInput}
                onChange={(e) => setShopInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleConnectShopify()}
              />
              <p className="text-xs text-muted-foreground">
                From <span className="font-mono">mystore.myshopify.com</span> use <span className="font-mono">mystore</span>.
                Letters, numbers, and hyphens only.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setConnectDialogOpen(false)}>
                Cancel
              </Button>
              <Button onClick={handleConnectShopify}>
                <ShoppingBag className="mr-2 h-4 w-4" />
                Continue to Shopify
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={shipstationDialogOpen} onOpenChange={setShipstationDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Connect ShipStation</DialogTitle>
            <DialogDescription>
              Paste your API Key and API Secret from ShipStation → Settings → Account → API Settings. We sync your
              orders and purchased labels into PrepCorex.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-2">
              <Label>Account label (optional)</Label>
              <Input
                placeholder="e.g. Main ShipStation"
                value={shipstationLabel}
                onChange={(e) => setShipstationLabel(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label>API Key</Label>
              <Input
                placeholder="API Key"
                value={shipstationApiKey}
                onChange={(e) => setShipstationApiKey(e.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="space-y-2">
              <Label>API Secret</Label>
              <Input
                type="password"
                placeholder="API Secret"
                value={shipstationApiSecret}
                onChange={(e) => setShipstationApiSecret(e.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShipstationDialogOpen(false)}>
                Cancel
              </Button>
              <Button onClick={() => void handleConnectShipStation()} disabled={shipstationConnecting}>
                {shipstationConnecting ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="mr-2 h-4 w-4" />
                )}
                Connect & sync
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={veeqoDialogOpen} onOpenChange={setVeeqoDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Connect Veeqo</DialogTitle>
            <DialogDescription>
              Paste your private API key from Veeqo → Settings → API. We sync recent orders into PrepCorex so you can
              buy shipping labels.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-2">
              <Label>Account label (optional)</Label>
              <Input
                placeholder="e.g. Main Veeqo"
                value={veeqoLabel}
                onChange={(e) => setVeeqoLabel(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label>API Key</Label>
              <Input
                type="password"
                placeholder="Veeqo private API key"
                value={veeqoApiKey}
                onChange={(e) => setVeeqoApiKey(e.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setVeeqoDialogOpen(false)}>
                Cancel
              </Button>
              <Button onClick={() => void handleConnectVeeqo()} disabled={veeqoConnecting}>
                {veeqoConnecting ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="mr-2 h-4 w-4" />
                )}
                Connect & sync
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={woocommerceDialogOpen} onOpenChange={setWoocommerceDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Connect WooCommerce</DialogTitle>
            <DialogDescription>
              Enter your store URL and REST API Consumer Key / Secret from WooCommerce → Settings → Advanced → REST
              API. We sync recent orders into PrepCorex.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 pt-2">
            <div className="space-y-2">
              <Label>Account label (optional)</Label>
              <Input
                placeholder="e.g. Main store"
                value={woocommerceLabel}
                onChange={(e) => setWoocommerceLabel(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label>Store URL</Label>
              <Input
                placeholder="https://yourstore.com"
                value={woocommerceStoreUrl}
                onChange={(e) => setWoocommerceStoreUrl(e.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="space-y-2">
              <Label>Consumer Key</Label>
              <Input
                placeholder="ck_…"
                value={woocommerceConsumerKey}
                onChange={(e) => setWoocommerceConsumerKey(e.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="space-y-2">
              <Label>Consumer Secret</Label>
              <Input
                type="password"
                placeholder="cs_…"
                value={woocommerceConsumerSecret}
                onChange={(e) => setWoocommerceConsumerSecret(e.target.value)}
                autoComplete="off"
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setWoocommerceDialogOpen(false)}>
                Cancel
              </Button>
              <Button onClick={() => void handleConnectWooCommerce()} disabled={woocommerceConnecting}>
                {woocommerceConnecting ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="mr-2 h-4 w-4" />
                )}
                Connect & sync
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={ebayDisconnectDialogOpen}
        onOpenChange={(open) => {
          setEbayDisconnectDialogOpen(open);
          if (!open) setPendingEbayDisconnect(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Disconnect eBay account?</DialogTitle>
            <DialogDescription>
              This will remove {pendingEbayDisconnect?.label ?? "this eBay account"}. You can keep linked listings in
              PrepCorex inventory, or remove them.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 pt-2">
            <Button
              variant="outline"
              onClick={() =>
                pendingEbayDisconnect && handleDisconnectEbay(pendingEbayDisconnect.id, false)
              }
              disabled={!pendingEbayDisconnect || ebayDisconnectId === pendingEbayDisconnect.id}
            >
              {pendingEbayDisconnect && ebayDisconnectId === pendingEbayDisconnect.id ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : null}
              Disconnect only (keep linked products)
            </Button>
            <Button
              variant="destructive"
              onClick={() =>
                pendingEbayDisconnect && handleDisconnectEbay(pendingEbayDisconnect.id, true)
              }
              disabled={!pendingEbayDisconnect || ebayDisconnectId === pendingEbayDisconnect.id}
            >
              Disconnect and remove linked products
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setEbayDisconnectDialogOpen(false);
                setPendingEbayDisconnect(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog
        open={disconnectDialogOpen}
        onOpenChange={(open) => {
          setDisconnectDialogOpen(open);
          if (!open) setPendingDisconnect(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Disconnect Shopify store?</DialogTitle>
            <DialogDescription>
              This will remove the connection to {pendingDisconnect?.shopName ?? "this store"}. You can either keep the
              products that were linked to this store in your PrepCorex inventory, or remove them.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-2 pt-2">
            <Button
              variant="outline"
              onClick={() => pendingDisconnect && handleDisconnect(pendingDisconnect.id, false)}
              disabled={!pendingDisconnect || disconnectingId === pendingDisconnect.id}
            >
              {pendingDisconnect && disconnectingId === pendingDisconnect.id ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : null}
              Disconnect only (keep linked products in inventory)
            </Button>
            <Button
              variant="destructive"
              onClick={() => pendingDisconnect && handleDisconnect(pendingDisconnect.id, true)}
              disabled={!pendingDisconnect || disconnectingId === pendingDisconnect.id}
            >
              Disconnect and remove linked products from inventory
            </Button>
            <Button
              variant="ghost"
              onClick={() => {
                setDisconnectDialogOpen(false);
                setPendingDisconnect(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
