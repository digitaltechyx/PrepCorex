/**
 * White-label data-plane tenancy helpers.
 * Every business document should carry organizationId (master → "prepcorex").
 */
import { doc, getDoc } from "firebase/firestore";
import { db } from "@/lib/firebase";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { resolveUserOrganizationId } from "@/lib/organizations";
import type { UserProfile } from "@/types";

/** Stamp value from an already-loaded profile (client or server). */
export function organizationIdFromProfile(
  user: Pick<UserProfile, "organizationId"> | null | undefined
): string {
  return resolveUserOrganizationId(user);
}

/** Fields to merge into create payloads. */
export function organizationStampFromProfile(
  user: Pick<UserProfile, "organizationId"> | null | undefined
): { organizationId: string } {
  return { organizationId: organizationIdFromProfile(user) };
}

/** Client SDK: resolve org id for a user uid (defaults to prepcorex). */
export async function fetchOrganizationIdForUserClient(userId: string): Promise<string> {
  const uid = String(userId || "").trim();
  if (!uid) return MASTER_ORGANIZATION_ID;
  const snap = await getDoc(doc(db, "users", uid));
  if (!snap.exists()) return MASTER_ORGANIZATION_ID;
  return organizationIdFromProfile(snap.data() as UserProfile);
}

/** Admin SDK: resolve org id for a user uid (defaults to prepcorex). */
export async function fetchOrganizationIdForUserAdmin(userId: string): Promise<string> {
  const uid = String(userId || "").trim();
  if (!uid) return MASTER_ORGANIZATION_ID;
  const { adminDb } = await import("@/lib/firebase-admin");
  const snap = await adminDb().collection("users").doc(uid).get();
  const orgId = String(snap.data()?.organizationId || "").trim();
  return orgId || MASTER_ORGANIZATION_ID;
}

/** True when a record belongs to the given org (missing field treated as master). */
export function recordMatchesOrganization(
  data: { organizationId?: string | null } | null | undefined,
  organizationId: string
): boolean {
  const recordOrg = String(data?.organizationId || MASTER_ORGANIZATION_ID).trim() || MASTER_ORGANIZATION_ID;
  const want = String(organizationId || MASTER_ORGANIZATION_ID).trim() || MASTER_ORGANIZATION_ID;
  return recordOrg === want;
}
