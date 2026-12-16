"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  applyKpiColumnsToWidgets,
  getDefaultAdminDashboardLayout,
  loadAdminDashboardLayout,
  moveLayoutItem,
  reorderLayoutItemToId,
  saveAdminDashboardLayout,
  setLayoutItemColSpan,
  toggleLayoutItem,
  visibleOrderedWidgets,
  type AdminDashboardColSpan,
  type AdminDashboardKpiColumns,
  type AdminDashboardLayout,
  type AdminDashboardLayoutItem,
  type AdminDashboardWidgetId,
} from "@/lib/admin-dashboard-layout";

export function useAdminDashboardLayout(uid: string | undefined) {
  const [layout, setLayoutState] = useState<AdminDashboardLayout>(() =>
    getDefaultAdminDashboardLayout()
  );
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    if (!uid) {
      setLayoutState(getDefaultAdminDashboardLayout());
      setHydrated(false);
      return;
    }
    const saved = loadAdminDashboardLayout(uid);
    const next = saved ?? getDefaultAdminDashboardLayout();
    setLayoutState(next);
    // Re-persist so repaired spans (e.g. full-width panels) stick in localStorage.
    if (uid) saveAdminDashboardLayout(uid, next);
    setHydrated(true);
  }, [uid]);

  const persist = useCallback(
    (next: AdminDashboardLayout) => {
      setLayoutState(next);
      if (uid) saveAdminDashboardLayout(uid, next);
    },
    [uid]
  );

  const setLayout = useCallback(
    (next: AdminDashboardLayout) => {
      persist(next);
    },
    [persist]
  );

  const resetLayout = useCallback(() => {
    persist(getDefaultAdminDashboardLayout());
  }, [persist]);

  const toggleWidget = useCallback(
    (id: AdminDashboardWidgetId) => {
      persist({
        ...layout,
        widgets: toggleLayoutItem(layout.widgets, id),
      });
    },
    [layout, persist]
  );

  const moveWidget = useCallback(
    (id: AdminDashboardWidgetId, direction: -1 | 1) => {
      persist({
        ...layout,
        widgets: moveLayoutItem(layout.widgets, id, direction),
      });
    },
    [layout, persist]
  );

  const reorderWidget = useCallback(
    (activeId: AdminDashboardWidgetId, overId: AdminDashboardWidgetId) => {
      persist({
        ...layout,
        widgets: reorderLayoutItemToId(layout.widgets, activeId, overId),
      });
    },
    [layout, persist]
  );

  const setWidgetColSpan = useCallback(
    (id: AdminDashboardWidgetId, colSpan: AdminDashboardColSpan) => {
      persist({
        ...layout,
        widgets: setLayoutItemColSpan(layout.widgets, id, colSpan),
      });
    },
    [layout, persist]
  );

  const setKpiColumns = useCallback(
    (columns: AdminDashboardKpiColumns) => {
      persist({
        ...layout,
        kpiColumns: columns,
        widgets: applyKpiColumnsToWidgets(layout.widgets, columns),
      });
    },
    [layout, persist]
  );

  const visibleWidgets = useMemo(
    () => visibleOrderedWidgets(layout),
    [layout]
  );

  const isWidgetVisible = useCallback(
    (id: AdminDashboardWidgetId) =>
      layout.widgets.some((w) => w.id === id && w.visible),
    [layout.widgets]
  );

  return {
    layout,
    hydrated,
    setLayout,
    resetLayout,
    toggleWidget,
    moveWidget,
    reorderWidget,
    setWidgetColSpan,
    setKpiColumns,
    visibleWidgets,
    isWidgetVisible,
  };
}

export type { AdminDashboardLayoutItem };
