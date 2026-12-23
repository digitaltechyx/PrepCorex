"use client";

import { useAuth } from "@/hooks/use-auth";
import { ClientTeamAccessPanel } from "@/components/dashboard/client-team-access-panel";
import { isClientDelegateProfile } from "@/lib/client-delegate";
import { hasFeature } from "@/lib/permissions";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export default function TeamAccessPage() {
  const { userProfile } = useAuth();

  if (isClientDelegateProfile(userProfile)) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Team access</CardTitle>
          <CardDescription>Only the client account owner can create or change team logins.</CardDescription>
        </CardHeader>
        <CardContent />
      </Card>
    );
  }

  if (!hasFeature(userProfile, "team_access")) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Team access</CardTitle>
          <CardDescription>Ask PrepCorex admin to enable Team access for this account.</CardDescription>
        </CardHeader>
        <CardContent />
      </Card>
    );
  }

  return <ClientTeamAccessPanel />;
}
