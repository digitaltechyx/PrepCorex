"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { doc, getDoc, onSnapshot } from "firebase/firestore";
import { onAuthStateChanged, type User } from "firebase/auth";
import { auth, db } from "@/lib/firebase";
import { normalizeUserLocationIds } from "@/lib/user-locations";
import { reviveFirestoreJson } from "@/lib/firestore-json-client";
import type { UserProfile } from "@/types";

const VIEW_AS_SESSION_KEY = "pcx_view_as_client_uid_v1";

export type ViewAsClientState = {
  /** True when admin is previewing a client dashboard without switching Firebase Auth. */
  isViewingAsClient: boolean;
  /** URL/session has a viewAs target but profile/staff check is still resolving. */
  isViewAsPending: boolean;
  targetUid: string | null;
  targetProfile: UserProfile | null;
  targetLoading: boolean;
  /**
   * Set when a `?viewAs=` target could not be opened (not in your org, not found, read denied…).
   * The dashboard must show this instead of silently rendering the signed-in admin's own account.
   */
  viewAsError: string | null;
  clearViewAs: () => void;
};

export const ViewAsClientContext = createContext<ViewAsClientState>({
  isViewingAsClient: false,
  isViewAsPending: false,
  targetUid: null,
  targetProfile: null,
  targetLoading: false,
  viewAsError: null,
  clearViewAs: () => {},
});

/**
 * Admin SDK read of the target client's profile (same auth as the impersonate API).
 * Used when the browser's Firestore read of `users/{uid}` is rejected for a partner.
 */
async function fetchViewAsProfileViaApi(targetUid: string): Promise<Record<string, unknown>> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("Not authenticated.");
  const res = await fetch(`/api/admin/users/${encodeURIComponent(targetUid)}/view-as-profile`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const raw = await res.text();
  let body: { error?: string; profile?: Record<string, unknown> } = {};
  try {
    body = raw ? (JSON.parse(raw) as typeof body) : {};
  } catch {
    body = {};
  }
  if (!res.ok || !body.profile) {
    throw new Error(body.error || `Could not load client profile (HTTP ${res.status}).`);
  }
  return reviveFirestoreJson<Record<string, unknown>>(body.profile);
}

function buildTargetProfile(uid: string, data: Record<string, unknown>): UserProfile {
  const normalizeRole = (r: unknown) => String(r ?? "").trim().toLowerCase();
  const roleList = Array.isArray(data.roles) ? data.roles : data.role != null ? [data.role] : ["user"];
  const rolesNormalized = roleList.map(normalizeRole).filter(Boolean);
  return {
    ...data,
    uid,
    email: (data.email as string | null | undefined) ?? null,
    name: (data.name as string | null | undefined) ?? null,
    phone: (data.phone as string | null | undefined) ?? null,
    role: normalizeRole(data.role) || "user",
    status: (data.status as UserProfile["status"]) || "approved",
    roles: rolesNormalized.length ? rolesNormalized : ["user"],
    features: Array.isArray(data.features) ? (data.features as string[]) : [],
    locations: normalizeUserLocationIds(data.locations),
    assignedWarehouseIds: Array.isArray(data.assignedWarehouseIds)
      ? (data.assignedWarehouseIds as string[]).map((id) => String(id).trim()).filter(Boolean)
      : [],
  } as UserProfile;
}

function isPlatformAdminProfile(data: Record<string, unknown> | null | undefined): boolean {
  if (!data) return false;
  if (data.isAdmin === true || data.admin === true || data.is_admin === true) return true;
  if (data.isSubAdmin === true || data.is_sub_admin === true) return true;
  const role = String(data.role || "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (role === "admin" || role === "sub_admin" || role === "subadmin") return true;
  const roles = Array.isArray(data.roles)
    ? data.roles.map((r) =>
        String(r || "")
          .trim()
          .toLowerCase()
          .replace(/[\s-]+/g, "_")
      )
    : [];
  return roles.includes("admin") || roles.includes("sub_admin") || roles.includes("subadmin");
}

/** Platform staff OR white-label partner owner/admin (can open View as client). */
function isAdminLikeProfile(data: Record<string, unknown> | null | undefined): boolean {
  if (isPlatformAdminProfile(data)) return true;
  return partnerOrgIdFromProfile(data) != null;
}

function readSessionViewAs(): string {
  if (typeof window === "undefined") return "";
  try {
    return (sessionStorage.getItem(VIEW_AS_SESSION_KEY) || "").trim();
  } catch {
    return "";
  }
}

function writeSessionViewAs(uid: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (uid) sessionStorage.setItem(VIEW_AS_SESSION_KEY, uid);
    else sessionStorage.removeItem(VIEW_AS_SESSION_KEY);
  } catch {
    // ignore
  }
}

function partnerOrgIdFromProfile(data: Record<string, unknown> | null | undefined): string | null {
  if (!data) return null;
  const orgId = String(data.organizationId || "").trim();
  const orgRole = String(data.organizationRole || "").trim();
  if (
    orgId &&
    orgId !== "prepcorex" &&
    (orgRole === "org_owner" || orgRole === "org_admin")
  ) {
    return orgId;
  }
  return null;
}

export function ViewAsClientProvider({ children }: { children: ReactNode }) {
  const [adminUser, setAdminUser] = useState<User | null>(null);
  const [adminIsStaff, setAdminIsStaff] = useState(false);
  const [adminPartnerOrgId, setAdminPartnerOrgId] = useState<string | null>(null);
  const [staffResolved, setStaffResolved] = useState(false);
  const [authReady, setAuthReady] = useState(false);

  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const viewAsFromUrl = (searchParams.get("viewAs") || "").trim();
  // Seed from the URL so the very first render already knows a client preview was requested.
  // Starting at "" left a window where /dashboard painted (and ran its redirect effects as)
  // the signed-in partner's own account — "White Lable #10184" + Unlock — before the target loaded.
  const [viewAsUid, setViewAsUid] = useState<string>(viewAsFromUrl);
  const [viewAsError, setViewAsError] = useState<string | null>(null);

  const onClientDashboard = (pathname || "").startsWith("/dashboard");

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      setAdminUser(fbUser);
      setAuthReady(true);
      if (!fbUser) {
        setAdminIsStaff(false);
        setStaffResolved(true);
        writeSessionViewAs(null);
        setViewAsUid("");
      } else {
        setStaffResolved(false);
      }
    });
    return () => unsubAuth();
  }, []);

  useEffect(() => {
    if (!adminUser?.uid) {
      setAdminIsStaff(false);
      setStaffResolved(true);
      return;
    }
    const unsub = onSnapshot(
      doc(db, "users", adminUser.uid),
      (snap) => {
        const data = snap.exists() ? (snap.data() as Record<string, unknown>) : null;
        setAdminIsStaff(Boolean(data && isAdminLikeProfile(data)));
        setAdminPartnerOrgId(partnerOrgIdFromProfile(data));
        setStaffResolved(true);
      },
      () => {
        setAdminIsStaff(false);
        setAdminPartnerOrgId(null);
        setStaffResolved(true);
      }
    );
    return () => unsub();
  }, [adminUser?.uid]);

  // URL wins on first load; otherwise keep per-tab sessionStorage (survives in-app navigation).
  useEffect(() => {
    if (!authReady) return;
    if (viewAsFromUrl) {
      writeSessionViewAs(viewAsFromUrl);
      setViewAsError(null);
      setViewAsUid(viewAsFromUrl);
      return;
    }
    // On admin routes, do not resurrect a previous viewAs session — admin must stay admin.
    if ((pathname || "").startsWith("/admin")) {
      return;
    }
    const fromSession = readSessionViewAs();
    setViewAsUid(fromSession);
  }, [authReady, viewAsFromUrl, pathname]);

  const canViewAs = authReady && !!adminUser && adminIsStaff;

  const [targetProfile, setTargetProfile] = useState<UserProfile | null>(null);

  // A profile only counts for the uid it was loaded for (guards A→B switches).
  const activeTargetProfile =
    targetProfile && viewAsUid && targetProfile.uid === viewAsUid ? targetProfile : null;
  // Derived (not an effect-set flag) so there is no render where a viewAs target exists but
  // nothing reports "loading" — that gap painted the admin's own account under ?viewAs=.
  const targetLoading = Boolean(viewAsUid) && !activeTargetProfile;

  // Visiting admin while a viewAs session exists: clear it so admin UI is never wrapped as client.
  useEffect(() => {
    if (!(pathname || "").startsWith("/admin")) return;
    if (!viewAsFromUrl && readSessionViewAs()) {
      writeSessionViewAs(null);
      setViewAsUid("");
      setTargetProfile(null);
    }
  }, [pathname, viewAsFromUrl]);

  useEffect(() => {
    if (!viewAsUid) {
      setTargetProfile(null);
      return;
    }

    // Still figuring out whether the signed-in user is admin/staff.
    if (!staffResolved) {
      return;
    }

    if (!canViewAs) {
      // Non-admin with ?viewAs= — ignore quietly.
      setTargetProfile(null);
      writeSessionViewAs(null);
      setViewAsUid("");
      return;
    }

    if (viewAsUid === adminUser?.uid) {
      setTargetProfile(null);
      writeSessionViewAs(null);
      setViewAsUid("");
      return;
    }

    let cancelled = false;

    /** Stop the preview and say why — never fall through to the admin's own account. */
    const failView = (message: string) => {
      if (cancelled) return;
      console.warn("[view-as]", message);
      setTargetProfile(null);
      writeSessionViewAs(null);
      setViewAsUid("");
      setViewAsError(message);
    };

    (async () => {
      try {
        let data: Record<string, unknown> | null = null;
        let notFound = false;
        try {
          const snap = await getDoc(doc(db, "users", viewAsUid));
          if (snap.exists()) data = snap.data() as Record<string, unknown>;
          else notFound = true;
        } catch (readErr) {
          // Partner operators can be denied by browser Firestore rules (permission-denied for
          // same-org clients). Retry through the Admin SDK before giving up.
          console.warn("[view-as] browser read of target profile failed; using Admin SDK", readErr);
        }
        if (cancelled) return;

        if (notFound) {
          failView("Client account not found.");
          return;
        }
        if (!data) {
          data = await fetchViewAsProfileViaApi(viewAsUid);
          if (cancelled) return;
        }

        // Never view-as platform staff or partner operators — clients only.
        const targetOrgRole = String(data.organizationRole || "").trim();
        if (
          isPlatformAdminProfile(data) ||
          targetOrgRole === "org_owner" ||
          targetOrgRole === "org_admin" ||
          targetOrgRole === "org_staff"
        ) {
          failView("You can only view client accounts, not admin or partner operator accounts.");
          return;
        }
        if (adminPartnerOrgId) {
          const targetOrg = String(data.organizationId || "").trim();
          if (!targetOrg || targetOrg !== adminPartnerOrgId) {
            failView("This client is not in your organization.");
            return;
          }
        }
        setViewAsError(null);
        setTargetProfile(buildTargetProfile(viewAsUid, data));
      } catch (e) {
        failView(e instanceof Error && e.message ? e.message : "Could not open this client account.");
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [viewAsUid, canViewAs, staffResolved, adminUser?.uid, adminPartnerOrgId]);

  const clearViewAs = useCallback(() => {
    writeSessionViewAs(null);
    setViewAsUid("");
    setTargetProfile(null);
    setViewAsError(null);
    router.push("/admin/dashboard/users");
  }, [router]);

  const isViewingAsClient = Boolean(
    onClientDashboard && canViewAs && viewAsUid && activeTargetProfile
  );

  const value = useMemo<ViewAsClientState>(
    () => ({
      isViewingAsClient,
      isViewAsPending: Boolean(viewAsUid && onClientDashboard && !isViewingAsClient && targetLoading),
      targetUid: isViewingAsClient ? viewAsUid : null,
      targetProfile: isViewingAsClient ? activeTargetProfile : null,
      targetLoading: Boolean(viewAsUid && onClientDashboard && targetLoading),
      viewAsError: onClientDashboard ? viewAsError : null,
      clearViewAs,
    }),
    [
      isViewingAsClient,
      viewAsUid,
      onClientDashboard,
      targetLoading,
      activeTargetProfile,
      viewAsError,
      clearViewAs,
    ]
  );

  return (
    <ViewAsClientContext.Provider value={value}>{children}</ViewAsClientContext.Provider>
  );
}

export function useViewAsClient(): ViewAsClientState {
  return useContext(ViewAsClientContext);
}
