"use client";

import React, { createContext, useContext } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useManagedUsers } from "@/hooks/use-managed-users";
import { useAdminSidebarBadges } from "@/hooks/use-admin-sidebar-badges";
import { isPartnerOrganizationOperator, isPlatformStaff } from "@/lib/permissions";

type AdminSidebarBadgesValue = ReturnType<typeof useAdminSidebarBadges>;

const AdminSidebarBadgesContext = createContext<AdminSidebarBadgesValue | null>(
  null
);

/**
 * Owns a single useAdminSidebarBadges subscription for the admin shell
 * so the sidebar and dashboard share counts (no duplicate Firestore listeners).
 */
export function AdminSidebarBadgesProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const { userProfile } = useAuth();
  const { managedUsers } = useManagedUsers();
  // Platform admins can still have organizationRole stamped on their profile.
  // They must keep the platform pending count, not the partner badge path.
  const isPartnerOperator =
    isPartnerOrganizationOperator(userProfile) && !isPlatformStaff(userProfile);
  const badges = useAdminSidebarBadges(managedUsers, Boolean(userProfile?.uid), {
    organizationId: isPartnerOperator ? userProfile?.organizationId : null,
  });

  return (
    <AdminSidebarBadgesContext.Provider value={badges}>
      {children}
    </AdminSidebarBadgesContext.Provider>
  );
}

export function useAdminSidebarBadgesContext(): AdminSidebarBadgesValue {
  const ctx = useContext(AdminSidebarBadgesContext);
  if (!ctx) {
    throw new Error(
      "useAdminSidebarBadgesContext must be used within AdminSidebarBadgesProvider"
    );
  }
  return ctx;
}
