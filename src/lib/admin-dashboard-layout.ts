/** Per-admin Admin Dashboard widget order + visibility (localStorage). */

export const ADMIN_DASHBOARD_LAYOUT_VERSION = 1 as const;

export type AdminDashboardKpiId =
  | "kpi_pending_users"
  | "kpi_active_users"
  | "kpi_pending_invoices"
  | "kpi_pending_requests"
  | "kpi_today_shipped"
  | "kpi_today_received"
  | "kpi_shopify_orders"
  | "kpi_ebay_orders";

export type AdminDashboardPanelId =
  | "panel_finance"
  | "panel_today_revenue"
  | "panel_alerts"
  | "panel_integrations"
  | "panel_charts"
  | "panel_recent_activity";

export type AdminDashboardWidgetId = AdminDashboardKpiId | AdminDashboardPanelId;

export type AdminDashboardLayoutItem<T extends string = string> = {
  id: T;
  visible: boolean;
};

export type AdminDashboardLayout = {
  version: typeof ADMIN_DASHBOARD_LAYOUT_VERSION;
  kpis: AdminDashboardLayoutItem<AdminDashboardKpiId>[];
  panels: AdminDashboardLayoutItem<AdminDashboardPanelId>[];
};

export type AdminDashboardWidgetMeta = {
  id: AdminDashboardWidgetId;
  label: string;
  description: string;
  group: "kpi" | "panel";
  /** Marketplace KPIs start hidden so the default dashboard stays lean. */
  defaultVisible: boolean;
};

export const ADMIN_DASHBOARD_KPI_CATALOG: AdminDashboardWidgetMeta[] = [
  {
    id: "kpi_pending_users",
    label: "Pending Users",
    description: "Users awaiting approval",
    group: "kpi",
    defaultVisible: true,
  },
  {
    id: "kpi_active_users",
    label: "Active Users",
    description: "Approved users",
    group: "kpi",
    defaultVisible: true,
  },
  {
    id: "kpi_pending_invoices",
    label: "Pending Invoices",
    description: "Outstanding invoices",
    group: "kpi",
    defaultVisible: true,
  },
  {
    id: "kpi_pending_requests",
    label: "Pending Requests",
    description: "Awaiting admin action",
    group: "kpi",
    defaultVisible: true,
  },
  {
    id: "kpi_today_shipped",
    label: "Today Shipped Orders",
    description: "Shipments recorded today",
    group: "kpi",
    defaultVisible: true,
  },
  {
    id: "kpi_today_received",
    label: "Today Received Inventory",
    description: "Units added today",
    group: "kpi",
    defaultVisible: true,
  },
  {
    id: "kpi_shopify_orders",
    label: "Shopify Orders",
    description: "Unfulfilled Shopify orders",
    group: "kpi",
    defaultVisible: false,
  },
  {
    id: "kpi_ebay_orders",
    label: "eBay Orders",
    description: "Unfulfilled eBay orders",
    group: "kpi",
    defaultVisible: false,
  },
];

export const ADMIN_DASHBOARD_PANEL_CATALOG: AdminDashboardWidgetMeta[] = [
  {
    id: "panel_finance",
    label: "Finance snapshot",
    description: "Billed, paid, due, collection rate",
    group: "panel",
    defaultVisible: true,
  },
  {
    id: "panel_today_revenue",
    label: "Today's Revenue",
    description: "Paid invoices collected today",
    group: "panel",
    defaultVisible: true,
  },
  {
    id: "panel_alerts",
    label: "Alerts",
    description: "Items that need attention",
    group: "panel",
    defaultVisible: true,
  },
  {
    id: "panel_integrations",
    label: "Integrations & Storage",
    description: "Shopify, eBay, OneDrive, Google Drive",
    group: "panel",
    defaultVisible: true,
  },
  {
    id: "panel_charts",
    label: "Charts",
    description: "Activity, status, requests, and top clients",
    group: "panel",
    defaultVisible: true,
  },
  {
    id: "panel_recent_activity",
    label: "Recent activity",
    description: "Latest requests table",
    group: "panel",
    defaultVisible: true,
  },
];

const KPI_IDS = new Set(ADMIN_DASHBOARD_KPI_CATALOG.map((w) => w.id));
const PANEL_IDS = new Set(ADMIN_DASHBOARD_PANEL_CATALOG.map((w) => w.id));

export function getDefaultAdminDashboardLayout(): AdminDashboardLayout {
  return {
    version: ADMIN_DASHBOARD_LAYOUT_VERSION,
    kpis: ADMIN_DASHBOARD_KPI_CATALOG.map((w) => ({
      id: w.id as AdminDashboardKpiId,
      visible: w.defaultVisible,
    })),
    panels: ADMIN_DASHBOARD_PANEL_CATALOG.map((w) => ({
      id: w.id as AdminDashboardPanelId,
      visible: w.defaultVisible,
    })),
  };
}

function storageKey(uid: string): string {
  return `prepcorex.adminDashboardLayout.v${ADMIN_DASHBOARD_LAYOUT_VERSION}.${uid}`;
}

function isKpiId(id: string): id is AdminDashboardKpiId {
  return KPI_IDS.has(id as AdminDashboardKpiId);
}

function isPanelId(id: string): id is AdminDashboardPanelId {
  return PANEL_IDS.has(id as AdminDashboardPanelId);
}

/** Merge saved layout with catalog so new widgets appear with defaults. */
export function normalizeAdminDashboardLayout(
  raw: unknown
): AdminDashboardLayout {
  const defaults = getDefaultAdminDashboardLayout();
  if (!raw || typeof raw !== "object") return defaults;

  const obj = raw as Partial<AdminDashboardLayout>;
  const savedKpis = Array.isArray(obj.kpis) ? obj.kpis : [];
  const savedPanels = Array.isArray(obj.panels) ? obj.panels : [];

  const kpiVisibility = new Map<string, boolean>();
  const kpiOrder: AdminDashboardKpiId[] = [];
  for (const item of savedKpis) {
    if (!item || typeof item !== "object") continue;
    const id = String((item as { id?: unknown }).id || "");
    if (!isKpiId(id) || kpiOrder.includes(id)) continue;
    kpiOrder.push(id);
    kpiVisibility.set(id, Boolean((item as { visible?: unknown }).visible));
  }
  for (const meta of ADMIN_DASHBOARD_KPI_CATALOG) {
    const id = meta.id as AdminDashboardKpiId;
    if (!kpiOrder.includes(id)) kpiOrder.push(id);
  }

  const panelVisibility = new Map<string, boolean>();
  const panelOrder: AdminDashboardPanelId[] = [];
  for (const item of savedPanels) {
    if (!item || typeof item !== "object") continue;
    const id = String((item as { id?: unknown }).id || "");
    if (!isPanelId(id) || panelOrder.includes(id)) continue;
    panelOrder.push(id);
    panelVisibility.set(id, Boolean((item as { visible?: unknown }).visible));
  }
  for (const meta of ADMIN_DASHBOARD_PANEL_CATALOG) {
    const id = meta.id as AdminDashboardPanelId;
    if (!panelOrder.includes(id)) panelOrder.push(id);
  }

  const defaultKpiVis = new Map(
    ADMIN_DASHBOARD_KPI_CATALOG.map((w) => [w.id, w.defaultVisible])
  );
  const defaultPanelVis = new Map(
    ADMIN_DASHBOARD_PANEL_CATALOG.map((w) => [w.id, w.defaultVisible])
  );

  return {
    version: ADMIN_DASHBOARD_LAYOUT_VERSION,
    kpis: kpiOrder.map((id) => ({
      id,
      visible: kpiVisibility.has(id)
        ? Boolean(kpiVisibility.get(id))
        : Boolean(defaultKpiVis.get(id)),
    })),
    panels: panelOrder.map((id) => ({
      id,
      visible: panelVisibility.has(id)
        ? Boolean(panelVisibility.get(id))
        : Boolean(defaultPanelVis.get(id)),
    })),
  };
}

export function loadAdminDashboardLayout(
  uid: string
): AdminDashboardLayout | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(storageKey(uid));
    if (!raw) return null;
    return normalizeAdminDashboardLayout(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveAdminDashboardLayout(
  uid: string,
  layout: AdminDashboardLayout
): void {
  if (typeof window === "undefined") return;
  try {
    const normalized = normalizeAdminDashboardLayout(layout);
    window.localStorage.setItem(storageKey(uid), JSON.stringify(normalized));
  } catch {
    // ignore quota / private mode
  }
}

export function moveLayoutItem<T extends string>(
  items: AdminDashboardLayoutItem<T>[],
  id: T,
  direction: -1 | 1
): AdminDashboardLayoutItem<T>[] {
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) return items;
  const nextIndex = index + direction;
  if (nextIndex < 0 || nextIndex >= items.length) return items;
  const next = [...items];
  const [removed] = next.splice(index, 1);
  next.splice(nextIndex, 0, removed);
  return next;
}

/** Drag-and-drop: move `activeId` to the position of `overId`. */
export function reorderLayoutItemToId<T extends string>(
  items: AdminDashboardLayoutItem<T>[],
  activeId: T,
  overId: T
): AdminDashboardLayoutItem<T>[] {
  if (activeId === overId) return items;
  const from = items.findIndex((item) => item.id === activeId);
  const to = items.findIndex((item) => item.id === overId);
  if (from < 0 || to < 0) return items;
  const next = [...items];
  const [removed] = next.splice(from, 1);
  next.splice(to, 0, removed);
  return next;
}

export function toggleLayoutItem<T extends string>(
  items: AdminDashboardLayoutItem<T>[],
  id: T
): AdminDashboardLayoutItem<T>[] {
  return items.map((item) =>
    item.id === id ? { ...item, visible: !item.visible } : item
  );
}

export function visibleOrderedIds<T extends string>(
  items: AdminDashboardLayoutItem<T>[]
): T[] {
  return items.filter((item) => item.visible).map((item) => item.id);
}
