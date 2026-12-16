"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  getDefaultAdminDashboardLayout,
  loadAdminDashboardLayout,
  moveLayoutItem,
  reorderLayoutItemToId,
  saveAdminDashboardLayout,
  toggleLayoutItem,
  visibleOrderedIds,
  type AdminDashboardKpiId,
  type AdminDashboardLayout,
  type AdminDashboardPanelId,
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
    setLayoutState(saved ?? getDefaultAdminDashboardLayout());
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

  const toggleKpi = useCallback(
    (id: AdminDashboardKpiId) => {
      persist({ ...layout, kpis: toggleLayoutItem(layout.kpis, id) });
    },
    [layout, persist]
  );

  const togglePanel = useCallback(
    (id: AdminDashboardPanelId) => {
      persist({ ...layout, panels: toggleLayoutItem(layout.panels, id) });
    },
    [layout, persist]
  );

  const moveKpi = useCallback(
    (id: AdminDashboardKpiId, direction: -1 | 1) => {
      persist({ ...layout, kpis: moveLayoutItem(layout.kpis, id, direction) });
    },
    [layout, persist]
  );

  const movePanel = useCallback(
    (id: AdminDashboardPanelId, direction: -1 | 1) => {
      persist({
        ...layout,
        panels: moveLayoutItem(layout.panels, id, direction),
      });
    },
    [layout, persist]
  );

  const reorderKpi = useCallback(
    (activeId: AdminDashboardKpiId, overId: AdminDashboardKpiId) => {
      persist({
        ...layout,
        kpis: reorderLayoutItemToId(layout.kpis, activeId, overId),
      });
    },
    [layout, persist]
  );

  const reorderPanel = useCallback(
    (activeId: AdminDashboardPanelId, overId: AdminDashboardPanelId) => {
      persist({
        ...layout,
        panels: reorderLayoutItemToId(layout.panels, activeId, overId),
      });
    },
    [layout, persist]
  );

  const visibleKpiIds = useMemo(
    () => visibleOrderedIds(layout.kpis),
    [layout.kpis]
  );
  const visiblePanelIds = useMemo(
    () => visibleOrderedIds(layout.panels),
    [layout.panels]
  );

  const isPanelVisible = useCallback(
    (id: AdminDashboardPanelId) => visiblePanelIds.includes(id),
    [visiblePanelIds]
  );

  return {
    layout,
    hydrated,
    setLayout,
    resetLayout,
    toggleKpi,
    togglePanel,
    moveKpi,
    movePanel,
    reorderKpi,
    reorderPanel,
    visibleKpiIds,
    visiblePanelIds,
    isPanelVisible,
  };
}
