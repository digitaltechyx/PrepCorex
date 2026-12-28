import {
  MASTER_ORGANIZATION_ID,
  isWhiteLabelOrganizationId,
} from "@/lib/organization-constants";
import { isPartnerOrganizationOperator } from "@/lib/permissions";
import type { UserProfile } from "@/types";

export type OrgScopedRecord = {
  organizationId?: string | null;
};

export type WarehouseOpsSubject = {
  organizationId?: string | null;
  organizationWarehouseOpsEnabled?: boolean | null;
};

/** Missing / blank / master id is PrepCorex. */
export function recordOrganizationId(record: OrgScopedRecord | null | undefined): string {
  const id = String(record?.organizationId || "").trim();
  return id || MASTER_ORGANIZATION_ID;
}

export function isMasterWarehouseRecord(record: OrgScopedRecord | null | undefined): boolean {
  return !isWhiteLabelOrganizationId(recordOrganizationId(record));
}

/**
 * Warehouse Ops floor workflow for this account.
 * PrepCorex / master clients always use Warehouse Ops.
 * Partner clients follow the sold pack flag.
 */
export function clientUsesWarehouseOps(
  subject: WarehouseOpsSubject | null | undefined
): boolean {
  if (!subject) return true;
  if (!isWhiteLabelOrganizationId(subject.organizationId)) return true;
  return subject.organizationWarehouseOpsEnabled === true;
}

/** Partner org with Warehouse Ops sold in the pack. */
export function partnerWarehouseOpsEnabled(
  subject: WarehouseOpsSubject | null | undefined
): boolean {
  if (!subject || !isWhiteLabelOrganizationId(subject.organizationId)) return false;
  return subject.organizationWarehouseOpsEnabled === true;
}

export function viewerOrganizationId(
  user: Pick<UserProfile, "organizationId"> | null | undefined,
  hostOrganizationId?: string | null
): string {
  const hostId = String(hostOrganizationId || "").trim();
  if (isWhiteLabelOrganizationId(hostId)) return hostId;
  const userOrg = String(user?.organizationId || "").trim();
  if (isWhiteLabelOrganizationId(userOrg)) return userOrg;
  return MASTER_ORGANIZATION_ID;
}

export function recordBelongsToViewerOrg(
  record: OrgScopedRecord | null | undefined,
  viewerOrgId: string
): boolean {
  const recordOrg = recordOrganizationId(record);
  if (isWhiteLabelOrganizationId(viewerOrgId)) {
    return recordOrg === viewerOrgId;
  }
  return !isWhiteLabelOrganizationId(recordOrg);
}

export function filterRecordsForViewerOrg<T extends OrgScopedRecord>(
  records: T[],
  viewerOrgId: string
): T[] {
  return records.filter((row) => recordBelongsToViewerOrg(row, viewerOrgId));
}

/**
 * Partner admins run desk fulfillment:
 * - Ops off: pre-Warehouse-Ops admin complete (no floor app)
 * - Ops on: Warehouse Ops receive / pick / pack from the admin desk
 */
export function partnerCanUseAdminDeskFulfillment(
  user: UserProfile | null | undefined
): boolean {
  return Boolean(user && isPartnerOrganizationOperator(user));
}
