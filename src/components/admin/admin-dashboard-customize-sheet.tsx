"use client";

import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import {
  ADMIN_DASHBOARD_KPI_CATALOG,
  ADMIN_DASHBOARD_PANEL_CATALOG,
  type AdminDashboardKpiId,
  type AdminDashboardLayout,
  type AdminDashboardPanelId,
} from "@/lib/admin-dashboard-layout";
import { ChevronDown, ChevronUp, LayoutGrid } from "lucide-react";

type Props = {
  layout: AdminDashboardLayout;
  onToggleKpi: (id: AdminDashboardKpiId) => void;
  onTogglePanel: (id: AdminDashboardPanelId) => void;
  onMoveKpi: (id: AdminDashboardKpiId, direction: -1 | 1) => void;
  onMovePanel: (id: AdminDashboardPanelId, direction: -1 | 1) => void;
  onReset: () => void;
};

function metaLabel(
  catalog: { id: string; label: string; description: string }[],
  id: string
) {
  return catalog.find((item) => item.id === id) ?? {
    id,
    label: id,
    description: "",
  };
}

export function AdminDashboardCustomizeSheet({
  layout,
  onToggleKpi,
  onTogglePanel,
  onMoveKpi,
  onMovePanel,
  onReset,
}: Props) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-9 shrink-0 gap-1.5 border-slate-200 bg-white text-slate-700 shadow-sm"
        >
          <LayoutGrid className="h-4 w-4" />
          Customize
        </Button>
      </SheetTrigger>
      <SheetContent className="flex w-full flex-col gap-0 overflow-y-auto sm:max-w-md">
        <SheetHeader className="space-y-1 border-b border-slate-100 pb-4 text-left">
          <SheetTitle>Customize dashboard</SheetTitle>
          <SheetDescription>
            Show, hide, and reorder cards. Saved for your admin account on this
            browser.
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-1 flex-col gap-6 py-4">
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Stat cards</h3>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 text-xs text-slate-500"
                onClick={onReset}
              >
                Reset defaults
              </Button>
            </div>
            <ul className="space-y-2">
              {layout.kpis.map((item, index) => {
                const meta = metaLabel(ADMIN_DASHBOARD_KPI_CATALOG, item.id);
                return (
                  <li
                    key={item.id}
                    className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2"
                  >
                    <div className="flex shrink-0 flex-col">
                      <button
                        type="button"
                        aria-label={`Move ${meta.label} up`}
                        disabled={index === 0}
                        onClick={() => onMoveKpi(item.id, -1)}
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30"
                      >
                        <ChevronUp className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${meta.label} down`}
                        disabled={index === layout.kpis.length - 1}
                        onClick={() => onMoveKpi(item.id, 1)}
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30"
                      >
                        <ChevronDown className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-900">
                        {meta.label}
                      </p>
                      <p className="truncate text-xs text-slate-500">
                        {meta.description}
                      </p>
                    </div>
                    <Switch
                      checked={item.visible}
                      onCheckedChange={() => onToggleKpi(item.id)}
                      aria-label={`Show ${meta.label}`}
                    />
                  </li>
                );
              })}
            </ul>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">Panels</h3>
            <ul className="space-y-2">
              {layout.panels.map((item, index) => {
                const meta = metaLabel(ADMIN_DASHBOARD_PANEL_CATALOG, item.id);
                return (
                  <li
                    key={item.id}
                    className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2"
                  >
                    <div className="flex shrink-0 flex-col">
                      <button
                        type="button"
                        aria-label={`Move ${meta.label} up`}
                        disabled={index === 0}
                        onClick={() => onMovePanel(item.id, -1)}
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30"
                      >
                        <ChevronUp className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${meta.label} down`}
                        disabled={index === layout.panels.length - 1}
                        onClick={() => onMovePanel(item.id, 1)}
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30"
                      >
                        <ChevronDown className="h-4 w-4" />
                      </button>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-900">
                        {meta.label}
                      </p>
                      <p className="truncate text-xs text-slate-500">
                        {meta.description}
                      </p>
                    </div>
                    <Switch
                      checked={item.visible}
                      onCheckedChange={() => onTogglePanel(item.id)}
                      aria-label={`Show ${meta.label}`}
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}
