/**
 * Server-only tenancy helpers (Admin SDK).
 * Never import this from client components / "use client" pages.
 */
import { adminDb } from "@/lib/firebase-admin";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

/** Admin SDK: resolve org id for a user uid (defaults to prepcorex). */
export async function fetchOrganizationIdForUserAdmin(userId: string): Promise<string> {
  const uid = String(userId || "").trim();
  if (!uid) return MASTER_ORGANIZATION_ID;
  const snap = await adminDb().collection("users").doc(uid).get();
  const orgId = String(snap.data()?.organizationId || "").trim();
  return orgId || MASTER_ORGANIZATION_ID;
}
