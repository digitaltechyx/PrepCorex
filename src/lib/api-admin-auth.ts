import { NextRequest } from "next/server";
import { adminAuth, adminDb } from "@/lib/firebase-admin";

function normalizeRole(v: unknown): string {
  return String(v || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

export function isAdminLikeToken(claims: Record<string, unknown> | undefined): boolean {
  if (!claims) return false;
  if (claims.admin === true || claims.isAdmin === true) return true;
  if (claims.sub_admin === true || claims.subAdmin === true || claims.isSubAdmin === true) return true;
  const role = normalizeRole(claims.role);
  if (role === "admin" || role === "sub_admin" || role === "subadmin") return true;
  const roles = Array.isArray(claims.roles) ? claims.roles.map(normalizeRole) : [];
  return roles.includes("admin") || roles.includes("sub_admin") || roles.includes("subadmin");
}

export function isPartnerOrgOperatorDoc(
  data: FirebaseFirestore.DocumentData | null | undefined
): boolean {
  if (!data) return false;
  const orgId = String(data.organizationId || "").trim();
  const orgRole = String(data.organizationRole || "").trim();
  return (
    orgId.length > 0 &&
    orgId !== "prepcorex" &&
    (orgRole === "org_owner" || orgRole === "org_admin" || orgRole === "org_staff")
  );
}

function hasLegacyPrepCorexAdminFeatures(data: FirebaseFirestore.DocumentData): boolean {
  // Restore pre-white-label PrepCorex feature elevation — never for partner operators.
  if (isPartnerOrgOperatorDoc(data)) return false;
  const features = data.features;
  if (Array.isArray(features)) {
    return features.some((f) =>
      ["admin_dashboard", "manage_users", "manage_invoices", "manage_quotes", "manage_labels"].includes(
        String(f)
      )
    );
  }
  if (features && typeof features === "object") {
    const map = features as Record<string, unknown>;
    return (
      map.admin_dashboard === true ||
      map.manage_users === true ||
      map.manage_invoices === true ||
      map.manage_quotes === true ||
      map.manage_labels === true
    );
  }
  return false;
}

export function isAdminLikeUserDoc(data: FirebaseFirestore.DocumentData | undefined | null): boolean {
  if (!data) return false;
  if (data.isAdmin === true || data.admin === true || data.is_admin === true) return true;
  if (data.isSubAdmin === true || data.is_sub_admin === true) return true;
  const role = normalizeRole(data.role || data.userRole || data.userType);
  if (role === "admin" || role === "sub_admin" || role === "subadmin") return true;
  const roles = Array.isArray(data.roles) ? data.roles.map(normalizeRole) : [];
  if (roles.includes("admin") || roles.includes("sub_admin") || roles.includes("subadmin")) return true;
  // Legacy PrepCorex feature admins only — partners stay role=user without platform API access.
  return hasLegacyPrepCorexAdminFeatures(data);
}

export function isFullAdminUserDoc(data: FirebaseFirestore.DocumentData | undefined | null): boolean {
  if (!data) return false;
  if (data.isAdmin === true || data.admin === true || data.is_admin === true) return true;
  const role = normalizeRole(data.role || data.userRole || data.userType);
  if (role === "admin") return true;
  const roles = Array.isArray(data.roles) ? data.roles.map(normalizeRole) : [];
  return roles.includes("admin");
}

export function isFullAdminToken(claims: Record<string, unknown> | undefined): boolean {
  if (!claims) return false;
  if (claims.admin === true || claims.isAdmin === true) return true;
  const role = normalizeRole(claims.role);
  if (role === "admin") return true;
  const roles = Array.isArray(claims.roles) ? claims.roles.map(normalizeRole) : [];
  return roles.includes("admin");
}

export async function requireFullAdmin(request: NextRequest) {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) {
    return { ok: false as const, status: 401, error: "Unauthorized" };
  }

  const token = header.slice("Bearer ".length).trim();
  if (!token) {
    return { ok: false as const, status: 401, error: "Unauthorized" };
  }

  try {
    const decoded = await adminAuth().verifyIdToken(token);
    const uid = decoded?.uid;
    if (!uid) {
      return { ok: false as const, status: 401, error: "Unauthorized" };
    }

    if (isFullAdminToken(decoded as Record<string, unknown>)) {
      return { ok: true as const, uid, name: String(decoded.name || decoded.email || "") };
    }

    const snap = await adminDb().collection("users").doc(uid).get();
    const data = snap.exists ? snap.data() : null;
    if (!snap.exists || !isFullAdminUserDoc(data)) {
      return { ok: false as const, status: 403, error: "Admin only" };
    }

    return {
      ok: true as const,
      uid,
      name: String(data?.name || data?.email || ""),
    };
  } catch {
    return { ok: false as const, status: 401, error: "Unauthorized" };
  }
}

export async function requireAdmin(request: NextRequest) {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) {
    return { ok: false as const, status: 401, error: "Unauthorized" };
  }

  const token = header.slice("Bearer ".length).trim();
  if (!token) {
    return { ok: false as const, status: 401, error: "Unauthorized" };
  }

  try {
    const decoded = await adminAuth().verifyIdToken(token);
    const uid = decoded?.uid;
    if (!uid) {
      return { ok: false as const, status: 401, error: "Unauthorized" };
    }

    if (isAdminLikeToken(decoded as Record<string, unknown>)) {
      return { ok: true as const, uid, name: String(decoded.name || decoded.email || "") };
    }

    const snap = await adminDb().collection("users").doc(uid).get();
    const data = snap.exists ? snap.data() : null;
    if (!snap.exists || !isAdminLikeUserDoc(data)) {
      return { ok: false as const, status: 403, error: "Forbidden" };
    }

    return {
      ok: true as const,
      uid,
      name: String(data?.name || data?.email || ""),
    };
  } catch {
    return { ok: false as const, status: 401, error: "Unauthorized" };
  }
}

function isPartnerManagerDoc(data: FirebaseFirestore.DocumentData | null | undefined): boolean {
  if (!data || !isPartnerOrgOperatorDoc(data)) return false;
  const orgRole = String(data.organizationRole || "").trim();
  // Owners/admins may approve/lock clients; staff stays read/ops unless product expands later.
  return orgRole === "org_owner" || orgRole === "org_admin";
}

/**
 * Platform admin/sub_admin, or partner owner/admin managing a user in the same organization.
 */
export async function requireAdminOrSameOrgOperator(
  request: NextRequest,
  targetUid: string
) {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) {
    return { ok: false as const, status: 401, error: "Unauthorized" };
  }

  const token = header.slice("Bearer ".length).trim();
  if (!token) {
    return { ok: false as const, status: 401, error: "Unauthorized" };
  }

  const targetId = String(targetUid || "").trim();
  if (!targetId) {
    return { ok: false as const, status: 400, error: "User id is required." };
  }

  try {
    const decoded = await adminAuth().verifyIdToken(token);
    const uid = decoded?.uid;
    if (!uid) {
      return { ok: false as const, status: 401, error: "Unauthorized" };
    }

    const actorSnap = await adminDb().collection("users").doc(uid).get();
    const actor = actorSnap.exists ? actorSnap.data() || null : null;
    const actorName = String(actor?.name || actor?.email || decoded.name || decoded.email || "");

    if (
      isAdminLikeToken(decoded as Record<string, unknown>) ||
      isAdminLikeUserDoc(actor)
    ) {
      return { ok: true as const, uid, name: actorName, scope: "platform" as const };
    }

    if (!isPartnerManagerDoc(actor)) {
      return { ok: false as const, status: 403, error: "Forbidden" };
    }

    const actorOrg = String(actor?.organizationId || "").trim();
    if (!actorOrg || actorOrg === "prepcorex") {
      return { ok: false as const, status: 403, error: "Forbidden" };
    }

    const targetSnap = await adminDb().collection("users").doc(targetId).get();
    if (!targetSnap.exists) {
      return { ok: false as const, status: 404, error: "User not found." };
    }
    const target = targetSnap.data() || {};
    const targetOrg = String(target.organizationId || "").trim();
    // Always allow partner managers to act on their own account.
    if (targetId !== uid) {
      if (!targetOrg || targetOrg !== actorOrg) {
        return {
          ok: false as const,
          status: 403,
          error:
            "This client is not in your organization. Assign them to your org, then try again.",
        };
      }
    }

    // Partners must not manage platform staff accounts even if org ids matched somehow.
    if (isAdminLikeUserDoc(target) && targetId !== uid) {
      return { ok: false as const, status: 403, error: "Forbidden" };
    }

    return { ok: true as const, uid, name: actorName, scope: "partner" as const };
  } catch {
    return { ok: false as const, status: 401, error: "Unauthorized" };
  }
}

/**
 * Platform admin/sub_admin, or any white-label partner owner/admin/staff.
 * Use for org-scoped admin APIs that do not take a target userId
 * (email send, reports, dashboards). Still never elevates partners to platform scope.
 */
export async function requireAdminOrPartnerOperator(request: NextRequest) {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) {
    return { ok: false as const, status: 401, error: "Unauthorized" };
  }
  const token = header.slice("Bearer ".length).trim();
  if (!token) {
    return { ok: false as const, status: 401, error: "Unauthorized" };
  }

  try {
    const decoded = await adminAuth().verifyIdToken(token);
    const uid = decoded?.uid;
    if (!uid) {
      return { ok: false as const, status: 401, error: "Unauthorized" };
    }

    const actorSnap = await adminDb().collection("users").doc(uid).get();
    const actor = actorSnap.exists ? actorSnap.data() || null : null;
    const actorName = String(actor?.name || actor?.email || decoded.name || decoded.email || "");

    if (
      isAdminLikeToken(decoded as Record<string, unknown>) ||
      isAdminLikeUserDoc(actor)
    ) {
      return {
        ok: true as const,
        uid,
        name: actorName,
        scope: "platform" as const,
        organizationId: String(actor?.organizationId || "").trim() || null,
      };
    }

    if (!isPartnerOrgOperatorDoc(actor)) {
      return { ok: false as const, status: 403, error: "Forbidden" };
    }

    const organizationId = String(actor?.organizationId || "").trim();
    if (!organizationId || organizationId === "prepcorex") {
      return { ok: false as const, status: 403, error: "Forbidden" };
    }

    return {
      ok: true as const,
      uid,
      name: actorName,
      scope: "partner" as const,
      organizationId,
    };
  } catch {
    return { ok: false as const, status: 401, error: "Unauthorized" };
  }
}

export async function verifyBearerToken(request: NextRequest) {
  const header = request.headers.get("authorization") || "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  if (!token) return null;
  try {
    return await adminAuth().verifyIdToken(token);
  } catch {
    return null;
  }
}
