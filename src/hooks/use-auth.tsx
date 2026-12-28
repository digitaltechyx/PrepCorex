"use client";

import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { onAuthStateChanged, signOut as firebaseSignOut, type User } from "firebase/auth";
import {
  doc,
  getDoc,
  getDocFromServer,
  onSnapshot,
  updateDoc,
  arrayUnion,
} from "firebase/firestore";
import { auth, db } from "@/lib/firebase";
import type { UserProfile, AuthContextType } from "@/types";
import { hasRole } from "@/lib/permissions";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";
import {
  findDefaultWarehouseLocationId,
  invalidateDefaultWarehouseLocationCache,
} from "@/lib/default-warehouse";
import { normalizeUserLocationIds } from "@/lib/user-locations";
import { isClientPortalAccount } from "@/lib/client-account-status";
import { isClientDelegateProfile } from "@/lib/client-delegate";
import { ViewAsClientContext } from "@/contexts/view-as-client-context";

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [authInitialized, setAuthInitialized] = useState(false);
  const authUidRef = useRef<string | null>(null);

  useEffect(() => {
    // Set up auth state listener
    // onAuthStateChanged fires immediately with the current user if authenticated
    const unsubscribeAuth = onAuthStateChanged(
      auth,
      async (fbUser) => {
        const prevUid = authUidRef.current;
        const nextUid = fbUser?.uid ?? null;
        authUidRef.current = nextUid;

        // Account switch (admin ↔ impersonated client): drop stale profile immediately
        // so admin layouts do not keep querying with the previous role.
        if (prevUid && nextUid && prevUid !== nextUid) {
          setUserProfile(null);
          setLoading(true);
        }

        setUser(fbUser);
        setAuthInitialized(true);
        if (!fbUser) {
          setUserProfile(null);
          setLoading(false);
        }
        // If user exists, profile will be loaded in the next useEffect
      },
      (error) => {
        console.error("Auth state error:", error);
        authUidRef.current = null;
        setUser(null);
        setUserProfile(null);
        setAuthInitialized(true);
        setLoading(false);
      }
    );
    return () => unsubscribeAuth();
  }, []);

  useEffect(() => {
    // Only proceed if auth has been initialized
    if (!authInitialized) {
      return;
    }

    if (user) {
      setLoading(true);
      const userRef = doc(db, "users", user.uid);

      const normalizeRole = (r: unknown) => String(r ?? "").trim().toLowerCase();
      const buildProfile = (data: Record<string, unknown>) => {
        const roleList = Array.isArray(data.roles) ? data.roles : (data.role != null ? [data.role] : ["user"]);
        const rolesNormalized = roleList.map(normalizeRole).filter(Boolean);
        return {
          ...data,
          // Always prefer Auth uid / doc id — never let a stale Firestore `uid` field win
          // (that breaks isSelf rules and causes permission-denied on /dashboard).
          uid: user.uid,
          email: data.email ?? null,
          name: data.name ?? null,
          phone: data.phone ?? null,
          role: normalizeRole(data.role) || "user",
          status: data.status || "approved",
          roles: rolesNormalized.length ? rolesNormalized : ["user"],
          features: Array.isArray(data.features) ? data.features : [],
          locations: normalizeUserLocationIds((data as Record<string, unknown>).locations),
          assignedWarehouseIds: Array.isArray(data.assignedWarehouseIds)
            ? (data.assignedWarehouseIds as string[]).map((id) => String(id).trim()).filter(Boolean)
            : [],
        } as UserProfile;
      };

      const applyActorProfile = async (raw: Record<string, unknown>) => {
        const actorProfile = buildProfile(raw);
        const ownerUid = String(raw.clientAccountOwnerUid || "").trim();
        const actorStatus = String(raw.status || "approved");
        if (!ownerUid || ownerUid === user.uid) {
          setUserProfile(actorProfile);
          return;
        }
        if (actorStatus === "deleted" || actorStatus === "disabled") {
          setUserProfile({
            ...actorProfile,
            actorUid: user.uid,
            isClientDelegate: true,
            clientAccountOwnerUid: ownerUid,
            status: actorStatus as UserProfile["status"],
          });
          return;
        }
        const applyOwnerOverlay = (ownerRaw: Record<string, unknown>) => {
          const owner = buildProfile(ownerRaw);
          const ownerStatus = String(owner.status || "approved");
          setUserProfile({
            ...owner,
            uid: ownerUid,
            actorUid: user.uid,
            isClientDelegate: true,
            clientAccountOwnerUid: ownerUid,
            email: actorProfile.email,
            name: actorProfile.name,
            phone: actorProfile.phone,
            profilePictureUrl: actorProfile.profilePictureUrl,
            features: Array.isArray(actorProfile.features) ? actorProfile.features : [],
            role: "user",
            roles: ["user"],
            status:
              actorStatus !== "approved"
                ? (actorStatus as UserProfile["status"])
                : ((ownerStatus || "approved") as UserProfile["status"]),
          });
        };

        try {
          const ownerSnap = await getDoc(doc(db, "users", ownerUid));
          if (!ownerSnap.exists()) {
            setUserProfile(null);
            return;
          }
          applyOwnerOverlay(ownerSnap.data() as Record<string, unknown>);
        } catch (ownerErr) {
          try {
            const token = await user.getIdToken();
            const res = await fetch("/api/account/delegate-owner", {
              headers: { Authorization: `Bearer ${token}` },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data?.profile || typeof data.profile !== "object") {
              throw new Error(typeof data?.error === "string" ? data.error : "Owner profile unavailable");
            }
            applyOwnerOverlay(data.profile as Record<string, unknown>);
          } catch (fallbackErr) {
            console.error("Could not load client account for delegated login:", ownerErr, fallbackErr);
            setUserProfile(null);
          }
        }
      };

      (async () => {
        try {
          const serverSnap = await getDocFromServer(userRef);
          if (serverSnap.exists()) {
            await applyActorProfile(serverSnap.data() as Record<string, unknown>);
          } else {
            setUserProfile(null);
          }
        } catch {
          try {
            const fallbackSnap = await getDoc(userRef);
            if (fallbackSnap.exists()) {
              await applyActorProfile(fallbackSnap.data() as Record<string, unknown>);
            } else {
              setUserProfile(null);
            }
          } catch (fallbackErr) {
            console.warn("Could not load user profile:", fallbackErr);
            setUserProfile(null);
          }
        } finally {
          setLoading(false);
        }
      })();

      const unsubProfile = onSnapshot(
        userRef,
        (docSnapshot) => {
          if (docSnapshot.exists()) {
            void applyActorProfile(docSnapshot.data() as Record<string, unknown>).finally(() => {
              setLoading(false);
            });
          } else {
            setUserProfile(null);
            setLoading(false);
          }
        },
        (error) => {
          if (error?.message?.includes('aborted') || error?.message?.includes('user aborted') || error?.code === 'cancelled') return;
          console.error("Error fetching user profile:", error);
          setUserProfile(null);
          setLoading(false);
        }
      );
      return () => unsubProfile();
    } else {
      // If user is null, ensure loading is false
      setUserProfile(null);
      setLoading(false);
    }
  }, [user, authInitialized]);

  useEffect(() => {
    if (!user?.uid || !userProfile) return;
    if (!hasRole(userProfile, "user")) return;
    if (isClientDelegateProfile(userProfile)) return;
    const locs = normalizeUserLocationIds(userProfile.locations);
    let cancelled = false;
    (async () => {
      const partnerOrg = isWhiteLabelOrganizationId(userProfile.organizationId);
      if (partnerOrg && userProfile.organizationWarehouseOpsEnabled !== true) return;
      // Fresh lookup so new/changed `locations` docs pick up the default warehouse.
      invalidateDefaultWarehouseLocationCache();
      const defaultId = await findDefaultWarehouseLocationId(
        partnerOrg
          ? {
              organizationId: userProfile.organizationId,
              warehouseOpsEnabled: true,
            }
          : undefined
      );
      if (cancelled || !defaultId) return;
      if (locs.includes(defaultId)) return;
      try {
        const snap = await getDoc(doc(db, "users", user.uid));
        const fresh = snap.exists()
          ? normalizeUserLocationIds((snap.data() as Record<string, unknown>).locations)
          : [];
        if (fresh.includes(defaultId)) return;
        await updateDoc(doc(db, "users", user.uid), { locations: arrayUnion(defaultId) });
      } catch (err) {
        console.error("Could not merge default warehouse location:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.uid, userProfile]);

  const lastLoginRecordedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!user?.uid || !userProfile) return;
    // Admin client-preview tabs use ?viewAs= — do not record as the client's login.
    if (
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("viewAs")
    ) {
      return;
    }
    if (!isClientPortalAccount(userProfile)) return;
    const status = userProfile.status || "approved";
    if (status !== "approved") return;
    if (lastLoginRecordedRef.current === user.uid) return;

    lastLoginRecordedRef.current = user.uid;
    void (async () => {
      try {
        const token = await user.getIdToken();
        await fetch("/api/account/record-login", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch (error) {
        console.error("Could not record client last login:", error);
      }
    })();
  }, [user, userProfile]);

  const signOut = async () => {
    try {
      if (user) {
        const { clearAuditSession, getAuditSession, logUserAuditEvent } = await import(
          "@/lib/user-audit-trail-client"
        );
        const session = getAuditSession();
        await logUserAuditEvent("sign_out", {
          description: "User signed out.",
          session,
          metadata: {
            userAgent: typeof navigator !== "undefined" ? navigator.userAgent : undefined,
          },
        });
        clearAuditSession();
      }
    } catch {
      // Non-blocking
    }
    await firebaseSignOut(auth);
    setUser(null);
    setUserProfile(null);
  };

  return (
    <AuthContext.Provider value={{ user, userProfile, loading, signOut, actorUid: user?.uid ?? null }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }

  // Optional View-as overlay — only while actively previewing on /dashboard.
  // Never wrap admin routes as the client (that was kicking admins to /login).
  const viewAs = useContext(ViewAsClientContext);

  const delegateOwnerUid =
    !viewAs?.isViewingAsClient && isClientDelegateProfile(context.userProfile)
      ? String(context.userProfile?.clientAccountOwnerUid || "").trim()
      : "";

  const proxiedUser = useMemo(() => {
    const proxyUid = viewAs?.isViewingAsClient && viewAs.targetUid
      ? viewAs.targetUid
      : delegateOwnerUid || null;
    if (!context.user || !proxyUid) {
      return context.user;
    }
    return new Proxy(context.user, {
      get(target, prop, receiver) {
        if (prop === "uid") return proxyUid;
        const value = Reflect.get(target, prop, receiver);
        if (typeof value === "function") {
          return (value as (...args: unknown[]) => unknown).bind(target);
        }
        return value;
      },
    });
  }, [context.user, viewAs?.isViewingAsClient, viewAs?.targetUid, delegateOwnerUid]);

  if (viewAs?.targetLoading) {
    return {
      ...context,
      loading: true,
      actorUid: context.user?.uid ?? null,
    };
  }

  if (viewAs?.isViewingAsClient && viewAs.targetProfile) {
    return {
      user: proxiedUser,
      userProfile: viewAs.targetProfile,
      loading: context.loading,
      signOut: context.signOut,
      actorUid: context.user?.uid ?? null,
    };
  }

  if (delegateOwnerUid && context.user) {
    return {
      user: proxiedUser,
      userProfile: context.userProfile,
      loading: context.loading,
      signOut: context.signOut,
      actorUid: context.user.uid,
    };
  }

  return {
    ...context,
    actorUid: context.user?.uid ?? null,
  };
};

