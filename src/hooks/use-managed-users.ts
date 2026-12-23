"use client";

import { useMemo } from "react";
import { collection, query, where } from "firebase/firestore";
import { useAuth } from "@/hooks/use-auth";
import { useCollection } from "@/hooks/use-collection";
import { db } from "@/lib/firebase";
import type { UserProfile } from "@/types";
import {
  getSubAdminManagedUserIds,
  hasRole,
  isPartnerOrganizationOperator,
  isPlatformStaff,
} from "@/lib/permissions";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

/**
 * For admin dashboard: returns users the current user can manage.
 * - Super admin: all users (managedUserIds = null, managedUsers = all except self).
 * - Sub admin: only assigned users + users with matching locations.
 * - Partner operator: only users with the same organizationId (query-scoped).
 */
export function useManagedUsers() {
  const { userProfile } = useAuth();

  const isPartnerOp = Boolean(userProfile && isPartnerOrganizationOperator(userProfile));
  const partnerOrgId = String(userProfile?.organizationId || "").trim();
  const partnerScoped =
    isPartnerOp &&
    partnerOrgId.length > 0 &&
    partnerOrgId !== MASTER_ORGANIZATION_ID &&
    !isPlatformStaff(userProfile);

  const orgUsersQuery = useMemo(() => {
    if (!partnerScoped) return undefined;
    return query(collection(db, "users"), where("organizationId", "==", partnerOrgId));
  }, [partnerScoped, partnerOrgId]);

  const { data: users, loading, error } = useCollection<UserProfile>(
    "users",
    orgUsersQuery
  );

  const isSubAdmin = Boolean(
    userProfile && hasRole(userProfile, "sub_admin") && !hasRole(userProfile, "admin")
  );
  const isSuperAdmin = Boolean(userProfile && hasRole(userProfile, "admin"));

  const managedUserIds = useMemo(() => {
    if (partnerScoped) {
      return users.map((u) => u.uid).filter((uid): uid is string => Boolean(uid));
    }
    return getSubAdminManagedUserIds(userProfile ?? undefined, users);
  }, [userProfile, users, partnerScoped]);

  const managedUsers = useMemo(() => {
    // Partner admins may manage their own inventory account as well as org clients.
    if (partnerScoped) {
      return users.filter((u) => !String(u.clientAccountOwnerUid || "").trim());
    }
    const excludeSelf = userProfile?.uid
      ? users.filter((u) => u.uid !== userProfile.uid)
      : users;
    const withoutDelegates = excludeSelf.filter((u) => !String(u.clientAccountOwnerUid || "").trim());
    if (managedUserIds === null) return withoutDelegates;
    return withoutDelegates.filter((u) => u.uid && managedUserIds.includes(u.uid));
  }, [users, managedUserIds, userProfile?.uid, partnerScoped]);

  return {
    users,
    loading,
    error,
    managedUserIds, // null = no filter (super admin), string[] = scoped
    managedUsers,
    isSubAdmin,
    isSuperAdmin,
    isPartnerOperator: partnerScoped,
  };
}
