/**
 * Admin dashboard layout preferences (client-side, per user).
 * Free-form: any widget can sit anywhere; width via colSpan; KPI density via columns.
 */

export const ADMIN_DASHBOARD_LAYOUT_VERSION = 2 as const;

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

export type AdminDashboardWidgetId =
  | AdminDashboardKpiId
  | AdminDashboardPanelId;

/** Columns on the 12-col grid this widget spans (1–12). */
export type AdminDashboardColSpan = 1 | 2 | 3 | 4 | 6 | 12;

/** How many KPI-sized cards fit per row when using auto KPI width. */
export type AdminDashboardKpiColumns = 2 | 3 | 4 | 6;

export type AdminDashboardWidgetMeta = {
  id: AdminDashboardWidgetId;
  label: string;
  description: string;
  group: "kpi" | "panel";
  defaultVisible: boolean;
  /** Default span on a 12-column grid. */
  defaultColSpan: AdminDashboardColSpan;
};

export type AdminDashboardLayoutItem = {
  id: AdminDashboardWidgetId;
  visible: boolean;
  colSpan: AdminDashboardColSpan;
};

export type AdminDashboardLayout = {
  version: typeof ADMIN_DASHBOARD_LAYOUT_VERSION;
  /** Single ordered list — KPIs and panels mixed; order = page order. */
  widgets: AdminDashboardLayoutItem[];
  /** Preferred KPI cards per row (used when a KPI has auto/default span). */
  kpiColumns: AdminDashboardKpiColumns;
};

export const ADMIN_DASHBOARD_KPI_CATALOG: AdminDashboardWidgetMeta[] = [
  {
    id: "kpi_pending_users",
    label: "Pending Users",
    description: "Users awaiting approval",
    group: "kpi",
    defaultVisible: true,
    defaultColSpan: 2,
  },
  {
    id: "kpi_active_users",
    label: "Active Users",
    description: "Approved active accounts",
    group: "kpi",
    defaultVisible: true,
    defaultColSpan: 2,
  },
  {
    id: "kpi_pending_invoices",
    label: "Pending Invoices",
    description: "Unpaid / due invoices",
    group: "kpi",
    defaultVisible: true,
    defaultColSpan: 2,
  },
  {
    id: "kpi_pending_requests",
    label: "Pending Requests",
    description: "Open inbound / outbound requests",
    group: "kpi",
    defaultVisible: true,
    defaultColSpan: 2,
  },
  {
    id: "kpi_today_shipped",
    label: "Today Shipped Orders",
    description: "Orders shipped today",
    group: "kpi",
    defaultVisible: true,
    defaultColSpan: 2,
  },
  {
    id: "kpi_today_received",
    label: "Today Received Inventory",
    description: "Units received today",
    group: "kpi",
    defaultVisible: true,
    defaultColSpan: 2,
  },
  {
    id: "kpi_shopify_orders",
    label: "Shopify Orders",
    description: "Pending Shopify orders",
    group: "kpi",
    defaultVisible: false,
    defaultColSpan: 2,
  },
  {
    id: "kpi_ebay_orders",
    label: "eBay Orders",
    description: "Pending eBay orders",
    group: "kpi",
    defaultVisible: false,
    defaultColSpan: 2,
  },
];

export const ADMIN_DASHBOARD_PANEL_CATALOG: AdminDashboardWidgetMeta[] = [
  {
    id: "panel_finance",
    label: "Finance snapshot",
    description: "Billed, paid, due, collection rate",
    group: "panel",
    defaultVisible: true,
    defaultColSpan: 4,
  },
  {
    id: "panel_today_revenue",
    label: "Today's Revenue",
    description: "Paid invoices collected today",
    group: "panel",
    defaultVisible: true,
    defaultColSpan: 4,
  },
  {
    id: "panel_alerts",
    label: "Alerts",
    description: "Items that need attention",
    group: "panel",
    defaultVisible: true,
    defaultColSpan: 4,
  },
  {
    id: "panel_integrations",
    label: "Integrations & Storage",
    description: "Shopify, eBay, OneDrive, Google Drive",
    group: "panel",
    defaultVisible: true,
    defaultColSpan: 12,
  },
  {
    id: "panel_charts",
    label: "Charts",
    description: "Activity, status, requests, and top clients",
    group: "panel",
    defaultVisible: true,
    defaultColSpan: 12,
  },
  {
    id: "panel_recent_activity",
    label: "Recent activity",
    description: "Latest requests table",
    group: "panel",
    defaultVisible: true,
    defaultColSpan: 12,
  },
];

export const ADMIN_DASHBOARD_WIDGET_CATALOG: AdminDashboardWidgetMeta[] = [
  ...ADMIN_DASHBOARD_KPI_CATALOG,
  ...ADMIN_DASHBOARD_PANEL_CATALOG,
];

const WIDGET_IDS = new Set(
  ADMIN_DASHBOARD_WIDGET_CATALOG.map((w) => w.id)
);
const META_BY_ID = new Map(
  ADMIN_DASHBOARD_WIDGET_CATALOG.map((w) => [w.id, w])
);

const VALID_COL_SPANS = new Set<number>([1, 2, 3, 4, 6, 12]);
const VALID_KPI_COLUMNS = new Set<number>([2, 3, 4, 6]);

/** Wide panels that break when squeezed into 1/3 or narrower. */
export const ADMIN_DASHBOARD_FULL_WIDTH_IDS = new Set<AdminDashboardWidgetId>([
  "panel_integrations",
  "panel_charts",
  "panel_recent_activity",
]);

export function isAdminDashboardWidgetId(
  id: string
): id is AdminDashboardWidgetId {
  return WIDGET_IDS.has(id as AdminDashboardWidgetId);
}

export function isAdminDashboardKpiId(id: string): id is AdminDashboardKpiId {
  return ADMIN_DASHBOARD_KPI_CATALOG.some((w) => w.id === id);
}

export function isFullWidthDashboardWidget(id: AdminDashboardWidgetId): boolean {
  return ADMIN_DASHBOARD_FULL_WIDTH_IDS.has(id);
}

/** Clamp spans so charts / integrations / activity never sit at 1/3 width. */
export function clampWidgetColSpan(
  id: AdminDashboardWidgetId,
  colSpan: AdminDashboardColSpan
): AdminDashboardColSpan {
  if (isFullWidthDashboardWidget(id) && colSpan < 6) return 12;
  return colSpan;
}

export function getWidgetMeta(
  id: AdminDashboardWidgetId
): AdminDashboardWidgetMeta | undefined {
  return META_BY_ID.get(id);
}

export function kpiColSpanForColumns(
  columns: AdminDashboardKpiColumns
): AdminDashboardColSpan {
  const span = 12 / columns;
  if (span === 1 || span === 2 || span === 3 || span === 4 || span === 6) {
    return span;
  }
  return 2;
}

export function getDefaultAdminDashboardLayout(): AdminDashboardLayout {
  return {
    version: ADMIN_DASHBOARD_LAYOUT_VERSION,
    kpiColumns: 6,
    widgets: ADMIN_DASHBOARD_WIDGET_CATALOG.map((w) => ({
      id: w.id,
      visible: w.defaultVisible,
      colSpan: w.defaultColSpan,
    })),
  };
}

function storageKey(uid: string): string {
  return `prepcorex.adminDashboardLayout.v${ADMIN_DASHBOARD_LAYOUT_VERSION}.${uid}`;
}

function legacyStorageKey(uid: string, version: number): string {
  return `prepcorex.adminDashboardLayout.v${version}.${uid}`;
}

function parseColSpan(
  value: unknown,
  fallback: AdminDashboardColSpan
): AdminDashboardColSpan {
  const n = Number(value);
  if (VALID_COL_SPANS.has(n)) return n as AdminDashboardColSpan;
  return fallback;
}

function parseKpiColumns(value: unknown): AdminDashboardKpiColumns {
  const n = Number(value);
  if (VALID_KPI_COLUMNS.has(n)) return n as AdminDashboardKpiColumns;
  return 6;
}

/** Migrate v1 { kpis, panels } into unified widgets. */
function migrateV1Layout(raw: unknown): AdminDashboardLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as {
    version?: unknown;
    kpis?: unknown;
    panels?: unknown;
  };
  if (obj.version !== 1) return null;
  if (!Array.isArray(obj.kpis) && !Array.isArray(obj.panels)) return null;

  const defaults = getDefaultAdminDashboardLayout();
  const visibility = new Map<string, boolean>();
  const order: AdminDashboardWidgetId[] = [];

  for (const list of [obj.kpis, obj.panels]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const id = String((item as { id?: unknown }).id || "");
      if (!isAdminDashboardWidgetId(id) || order.includes(id)) continue;
      order.push(id);
      visibility.set(id, Boolean((item as { visible?: unknown }).visible));
    }
  }

  for (const meta of ADMIN_DASHBOARD_WIDGET_CATALOG) {
    if (!order.includes(meta.id)) order.push(meta.id);
  }

  const defaultVis = new Map(
    ADMIN_DASHBOARD_WIDGET_CATALOG.map((w) => [w.id, w.defaultVisible])
  );
  const defaultSpan = new Map(
    ADMIN_DASHBOARD_WIDGET_CATALOG.map((w) => [w.id, w.defaultColSpan])
  );

  return {
    version: ADMIN_DASHBOARD_LAYOUT_VERSION,
    kpiColumns: 6,
    widgets: order.map((id) => ({
      id,
      visible: visibility.has(id)
        ? Boolean(visibility.get(id))
        : Boolean(defaultVis.get(id)),
      colSpan: defaultSpan.get(id) ?? 2,
    })),
  };
}

/** Merge saved layout with catalog so new widgets appear with defaults. */
export function normalizeAdminDashboardLayout(
  raw: unknown
): AdminDashboardLayout {
  const defaults = getDefaultAdminDashboardLayout();
  if (!raw || typeof raw !== "object") return defaults;

  const obj = raw as Partial<AdminDashboardLayout> & {
    kpis?: unknown;
    panels?: unknown;
  };

  // Accept v1 shape if still passed in
  if (obj.version === 1 || (Array.isArray(obj.kpis) && !Array.isArray(obj.widgets))) {
    const migrated = migrateV1Layout({ ...obj, version: 1 });
    if (migrated) return normalizeAdminDashboardLayout(migrated);
  }

  const savedWidgets = Array.isArray(obj.widgets) ? obj.widgets : [];
  const visibility = new Map<string, boolean>();
  const colSpans = new Map<string, AdminDashboardColSpan>();
  const order: AdminDashboardWidgetId[] = [];

  for (const item of savedWidgets) {
    if (!item || typeof item !== "object") continue;
    const id = String((item as { id?: unknown }).id || "");
    if (!isAdminDashboardWidgetId(id) || order.includes(id)) continue;
    order.push(id);
    visibility.set(id, Boolean((item as { visible?: unknown }).visible));
    const meta = META_BY_ID.get(id);
    colSpans.set(
      id,
      parseColSpan(
        (item as { colSpan?: unknown }).colSpan,
        meta?.defaultColSpan ?? 2
      )
    );
  }

  for (const meta of ADMIN_DASHBOARD_WIDGET_CATALOG) {
    if (!order.includes(meta.id)) order.push(meta.id);
  }

  const defaultVis = new Map(
    ADMIN_DASHBOARD_WIDGET_CATALOG.map((w) => [w.id, w.defaultVisible])
  );
  const defaultSpan = new Map(
    ADMIN_DASHBOARD_WIDGET_CATALOG.map((w) => [w.id, w.defaultColSpan])
  );

  return {
    version: ADMIN_DASHBOARD_LAYOUT_VERSION,
    kpiColumns: parseKpiColumns(obj.kpiColumns),
    widgets: order.map((id) => ({
      id,
      visible: visibility.has(id)
        ? Boolean(visibility.get(id))
        : Boolean(defaultVis.get(id)),
      colSpan: clampWidgetColSpan(
        id,
        colSpans.get(id) ?? defaultSpan.get(id) ?? 2
      ),
    })),
  };
}

export function loadAdminDashboardLayout(
  uid: string
): AdminDashboardLayout | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(storageKey(uid));
    if (raw) return normalizeAdminDashboardLayout(JSON.parse(raw));

    // One-time migrate from v1 key
    const legacy = window.localStorage.getItem(legacyStorageKey(uid, 1));
    if (legacy) {
      const migrated = migrateV1Layout(JSON.parse(legacy));
      if (migrated) {
        const normalized = normalizeAdminDashboardLayout(migrated);
        saveAdminDashboardLayout(uid, normalized);
        return normalized;
      }
    }
    return null;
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

export function moveLayoutItem(
  items: AdminDashboardLayoutItem[],
  id: AdminDashboardWidgetId,
  direction: -1 | 1
): AdminDashboardLayoutItem[] {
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
export function reorderLayoutItemToId(
  items: AdminDashboardLayoutItem[],
  activeId: AdminDashboardWidgetId,
  overId: AdminDashboardWidgetId
): AdminDashboardLayoutItem[] {
  if (activeId === overId) return items;
  const from = items.findIndex((item) => item.id === activeId);
  const to = items.findIndex((item) => item.id === overId);
  if (from < 0 || to < 0) return items;
  const next = [...items];
  const [removed] = next.splice(from, 1);
  next.splice(to, 0, removed);
  return next;
}

export function toggleLayoutItem(
  items: AdminDashboardLayoutItem[],
  id: AdminDashboardWidgetId
): AdminDashboardLayoutItem[] {
  return items.map((item) =>
    item.id === id ? { ...item, visible: !item.visible } : item
  );
}

export function setLayoutItemColSpan(
  items: AdminDashboardLayoutItem[],
  id: AdminDashboardWidgetId,
  colSpan: AdminDashboardColSpan
): AdminDashboardLayoutItem[] {
  const nextSpan = clampWidgetColSpan(id, colSpan);
  return items.map((item) =>
    item.id === id ? { ...item, colSpan: nextSpan } : item
  );
}

export function applyKpiColumnsToWidgets(
  items: AdminDashboardLayoutItem[],
  columns: AdminDashboardKpiColumns
): AdminDashboardLayoutItem[] {
  const span = kpiColSpanForColumns(columns);
  return items.map((item) =>
    isAdminDashboardKpiId(item.id) ? { ...item, colSpan: span } : item
  );
}

export function visibleOrderedWidgets(
  layout: AdminDashboardLayout
): AdminDashboardLayoutItem[] {
  return layout.widgets.filter((item) => item.visible);
}

/** Tailwind class for col-span on a 12-col grid. */
export function colSpanClass(colSpan: AdminDashboardColSpan): string {
  switch (colSpan) {
    case 1:
      return "col-span-full sm:col-span-1";
    case 2:
      return "col-span-full sm:col-span-6 lg:col-span-2";
    case 3:
      return "col-span-full sm:col-span-6 lg:col-span-3";
    case 4:
      return "col-span-full sm:col-span-6 lg:col-span-4";
    case 6:
      return "col-span-full sm:col-span-6";
    case 12:
    default:
      return "col-span-full";
  }
}
