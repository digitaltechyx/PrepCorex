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
  ADMIN_DASHBOARD_WIDGET_CATALOG,
  getWidgetMeta,
  isAdminDashboardKpiId,
  isFullWidthDashboardWidget,
  type AdminDashboardColSpan,
  type AdminDashboardKpiColumns,
  type AdminDashboardLayout,
  type AdminDashboardLayoutItem,
  type AdminDashboardWidgetId,
} from "@/lib/admin-dashboard-layout";
import { cn } from "@/lib/utils";
import { GripVertical, LayoutGrid } from "lucide-react";

const KPI_WIDTH_OPTIONS: { value: AdminDashboardColSpan; label: string }[] = [
  { value: 2, label: "1/6" },
  { value: 3, label: "1/4" },
  { value: 4, label: "1/3" },
  { value: 6, label: "1/2" },
  { value: 12, label: "Full" },
];

const SNAPSHOT_WIDTH_OPTIONS: { value: AdminDashboardColSpan; label: string }[] = [
  { value: 4, label: "1/3" },
  { value: 6, label: "1/2" },
  { value: 12, label: "Full" },
];

const FULL_WIDTH_OPTIONS: { value: AdminDashboardColSpan; label: string }[] = [
  { value: 6, label: "1/2" },
  { value: 12, label: "Full" },
];

function widthOptionsFor(id: AdminDashboardWidgetId) {
  if (isAdminDashboardKpiId(id)) return KPI_WIDTH_OPTIONS;
  if (isFullWidthDashboardWidget(id)) return FULL_WIDTH_OPTIONS;
  return SNAPSHOT_WIDTH_OPTIONS;
}

const KPI_COLUMN_OPTIONS: AdminDashboardKpiColumns[] = [2, 3, 4, 6];

type Props = {
  layout: AdminDashboardLayout;
  onToggleWidget: (id: AdminDashboardWidgetId) => void;
  onReorderWidget: (
    activeId: AdminDashboardWidgetId,
    overId: AdminDashboardWidgetId
  ) => void;
  onSetColSpan: (id: AdminDashboardWidgetId, colSpan: AdminDashboardColSpan) => void;
  onSetKpiColumns: (columns: AdminDashboardKpiColumns) => void;
  onReset: () => void;
};

function SortableRow({
  item,
  label,
  description,
  draggingId,
  dropTargetId,
  onToggle,
  onSetColSpan,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  item: AdminDashboardLayoutItem;
  label: string;
  description: string;
  draggingId: string | null;
  dropTargetId: string | null;
  onToggle: () => void;
  onSetColSpan: (colSpan: AdminDashboardColSpan) => void;
  onDragStart: (id: AdminDashboardWidgetId) => void;
  onDragOver: (id: AdminDashboardWidgetId) => void;
  onDrop: (id: AdminDashboardWidgetId) => void;
  onDragEnd: () => void;
}) {
  const isDragging = draggingId === item.id;
  const isDropTarget = dropTargetId === item.id && draggingId !== item.id;
  const isKpi = isAdminDashboardKpiId(item.id);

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
        "cursor-grab rounded-lg border bg-white px-3 py-2 active:cursor-grabbing",
        isDragging && "opacity-50 border-dashed border-slate-300",
        isDropTarget
          ? "border-sky-400 bg-sky-50/80 shadow-sm"
          : "border-slate-200"
      )}
    >
      <div className="flex items-center gap-2">
        <span
          className="flex shrink-0 touch-none text-slate-400"
          aria-hidden
          title="Drag to reorder"
        >
          <GripVertical className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-slate-900">{label}</p>
          <p className="truncate text-xs text-slate-500">
            {isKpi ? "Stat · " : "Panel · "}
            {description}
          </p>
        </div>
        <Switch
          checked={item.visible}
          onCheckedChange={onToggle}
          aria-label={`Show ${label}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        />
      </div>
      <div
        className="mt-2 flex flex-wrap items-center gap-1 pl-7"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="mr-1 text-[10px] uppercase tracking-wide text-slate-400">
          Width
        </span>
        {widthOptionsFor(item.id).map((opt) => (
          <button
            key={opt.value}
            type="button"
            onClick={() => onSetColSpan(opt.value)}
            className={cn(
              "rounded border px-1.5 py-0.5 text-[10px] font-medium transition",
              item.colSpan === opt.value
                ? "border-sky-400 bg-sky-50 text-sky-800"
                : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-white"
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </li>
  );
}

export function AdminDashboardCustomizeSheet({
  layout,
  onToggleWidget,
  onReorderWidget,
  onSetColSpan,
  onSetKpiColumns,
  onReset,
}: Props) {
  const [draggingId, setDraggingId] = useState<AdminDashboardWidgetId | null>(
    null
  );
  const [dropId, setDropId] = useState<AdminDashboardWidgetId | null>(null);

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
            Drag any card in this list to set page order (stats, finance,
            charts, activity — everything). Width and KPI density control how
            many sit per row. Saved for your admin account on this browser.
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-1 flex-col gap-6 py-4">
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Stat card density
              </h3>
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
            <p className="text-xs text-slate-500">
              Applies width to all stat cards (e.g. 3 = three per row).
            </p>
            <div className="flex flex-wrap gap-1.5">
              {KPI_COLUMN_OPTIONS.map((cols) => (
                <button
                  key={cols}
                  type="button"
                  onClick={() => onSetKpiColumns(cols)}
                  className={cn(
                    "rounded-md border px-2.5 py-1.5 text-xs font-medium transition",
                    layout.kpiColumns === cols
                      ? "border-sky-400 bg-sky-50 text-sky-800"
                      : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  )}
                >
                  {cols} per row
                </button>
              ))}
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">
              All cards (page order)
            </h3>
            <ul className="space-y-2">
              {layout.widgets.map((item) => {
                const meta =
                  getWidgetMeta(item.id) ??
                  ADMIN_DASHBOARD_WIDGET_CATALOG.find((w) => w.id === item.id) ??
                  {
                    id: item.id,
                    label: item.id,
                    description: "",
                  };
                return (
                  <SortableRow
                    key={item.id}
                    item={item}
                    label={meta.label}
                    description={meta.description}
                    draggingId={draggingId}
                    dropTargetId={dropId}
                    onToggle={() => onToggleWidget(item.id)}
                    onSetColSpan={(colSpan) => onSetColSpan(item.id, colSpan)}
                    onDragStart={(id) => {
                      setDraggingId(id);
                      setDropId(null);
                    }}
                    onDragOver={(id) => setDropId(id)}
                    onDrop={(overId) => {
                      if (draggingId) onReorderWidget(draggingId, overId);
                      setDraggingId(null);
                      setDropId(null);
                    }}
                    onDragEnd={() => {
                      setDraggingId(null);
                      setDropId(null);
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
