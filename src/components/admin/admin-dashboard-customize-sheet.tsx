"use client";

import { useState } from "react";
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
  type AdminDashboardLayoutItem,
} from "@/lib/admin-dashboard-layout";
import { cn } from "@/lib/utils";
import { GripVertical, LayoutGrid } from "lucide-react";

type Props = {
  layout: AdminDashboardLayout;
  onToggleKpi: (id: AdminDashboardKpiId) => void;
  onTogglePanel: (id: AdminDashboardPanelId) => void;
  onReorderKpi: (activeId: AdminDashboardKpiId, overId: AdminDashboardKpiId) => void;
  onReorderPanel: (
    activeId: AdminDashboardPanelId,
    overId: AdminDashboardPanelId
  ) => void;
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

function SortableRow<T extends string>({
  item,
  label,
  description,
  draggingId,
  dropTargetId,
  onToggle,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  item: AdminDashboardLayoutItem<T>;
  label: string;
  description: string;
  draggingId: string | null;
  dropTargetId: string | null;
  onToggle: () => void;
  onDragStart: (id: T) => void;
  onDragOver: (id: T) => void;
  onDrop: (id: T) => void;
  onDragEnd: () => void;
}) {
  const isDragging = draggingId === item.id;
  const isDropTarget = dropTargetId === item.id && draggingId !== item.id;

  return (
    <li
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", item.id);
        onDragStart(item.id);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        onDragOver(item.id);
      }}
      onDrop={(e) => {
        e.preventDefault();
        onDrop(item.id);
      }}
      onDragEnd={onDragEnd}
      className={cn(
        "flex cursor-grab items-center gap-2 rounded-lg border bg-white px-3 py-2 active:cursor-grabbing",
        isDragging && "opacity-50 border-dashed border-slate-300",
        isDropTarget
          ? "border-sky-400 bg-sky-50/80 shadow-sm"
          : "border-slate-200"
      )}
    >
      <span
        className="flex shrink-0 touch-none text-slate-400"
        aria-hidden
        title="Drag to reorder"
      >
        <GripVertical className="h-5 w-5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-slate-900">{label}</p>
        <p className="truncate text-xs text-slate-500">{description}</p>
      </div>
      <Switch
        checked={item.visible}
        onCheckedChange={onToggle}
        aria-label={`Show ${label}`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      />
    </li>
  );
}

export function AdminDashboardCustomizeSheet({
  layout,
  onToggleKpi,
  onTogglePanel,
  onReorderKpi,
  onReorderPanel,
  onReset,
}: Props) {
  const [draggingKpiId, setDraggingKpiId] = useState<AdminDashboardKpiId | null>(
    null
  );
  const [dropKpiId, setDropKpiId] = useState<AdminDashboardKpiId | null>(null);
  const [draggingPanelId, setDraggingPanelId] =
    useState<AdminDashboardPanelId | null>(null);
  const [dropPanelId, setDropPanelId] = useState<AdminDashboardPanelId | null>(
    null
  );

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
            Drag cards to rearrange, toggle to show or hide. Saved for your
            admin account on this browser.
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
              {layout.kpis.map((item) => {
                const meta = metaLabel(ADMIN_DASHBOARD_KPI_CATALOG, item.id);
                return (
                  <SortableRow
                    key={item.id}
                    item={item}
                    label={meta.label}
                    description={meta.description}
                    draggingId={draggingKpiId}
                    dropTargetId={dropKpiId}
                    onToggle={() => onToggleKpi(item.id)}
                    onDragStart={(id) => {
                      setDraggingKpiId(id);
                      setDropKpiId(null);
                    }}
                    onDragOver={(id) => setDropKpiId(id)}
                    onDrop={(overId) => {
                      if (draggingKpiId) onReorderKpi(draggingKpiId, overId);
                      setDraggingKpiId(null);
                      setDropKpiId(null);
                    }}
                    onDragEnd={() => {
                      setDraggingKpiId(null);
                      setDropKpiId(null);
                    }}
                  />
                );
              })}
            </ul>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">Panels</h3>
            <ul className="space-y-2">
              {layout.panels.map((item) => {
                const meta = metaLabel(ADMIN_DASHBOARD_PANEL_CATALOG, item.id);
                return (
                  <SortableRow
                    key={item.id}
                    item={item}
                    label={meta.label}
                    description={meta.description}
                    draggingId={draggingPanelId}
                    dropTargetId={dropPanelId}
                    onToggle={() => onTogglePanel(item.id)}
                    onDragStart={(id) => {
                      setDraggingPanelId(id);
                      setDropPanelId(null);
                    }}
                    onDragOver={(id) => setDropPanelId(id)}
                    onDrop={(overId) => {
                      if (draggingPanelId) onReorderPanel(draggingPanelId, overId);
                      setDraggingPanelId(null);
                      setDropPanelId(null);
                    }}
                    onDragEnd={() => {
                      setDraggingPanelId(null);
                      setDropPanelId(null);
                    }}
                  />
                );
              })}
            </ul>
          </section>
        </div>
      </SheetContent>
    </Sheet>
  );
}
