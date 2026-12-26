/** Fixed id for the PrepCorex platform organization. */
export const MASTER_ORGANIZATION_ID = "prepcorex";

export const ORGANIZATIONS_COLLECTION = "organizations";

/** White-label orgs have their own id. Missing or master id is PrepCorex. */
export function isWhiteLabelOrganizationId(organizationId?: string | null): boolean {
  const id = String(organizationId || "").trim();
  return Boolean(id) && id !== MASTER_ORGANIZATION_ID;
}
