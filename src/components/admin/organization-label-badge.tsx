"use client";

import { Badge } from "@/components/ui/badge";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { cn } from "@/lib/utils";

/**
 * Same org chip used on Super Admin Users list.
 * PrepCorex / missing org → slate "PrepCorex"; partner org → violet "Org: {name}".
 */
export function OrganizationLabelBadge({
  organizationId,
  label,
  className,
}: {
  organizationId?: string | null;
  /** Resolved display name (appName / org name / id). */
  label: string | null | undefined;
  className?: string;
}) {
  if (!label) return null;
  const orgId = String(organizationId || "").trim();
  const isMaster = !orgId || orgId === MASTER_ORGANIZATION_ID;

  if (isMaster) {
    return (
      <Badge
        variant="outline"
        className={cn(
          "h-5 shrink-0 px-1.5 text-[10px] bg-slate-50 text-slate-700 border-slate-200",
          className
        )}
        title="PrepCorex / master organization"
      >
        PrepCorex
      </Badge>
    );
  }

  return (
    <Badge
      variant="outline"
      className={cn(
        "h-5 shrink-0 px-1.5 text-[10px] bg-violet-50 text-violet-900 border-violet-200",
        className
      )}
      title={`Partner organization: ${orgId}`}
    >
      Org: {label}
    </Badge>
  );
}
