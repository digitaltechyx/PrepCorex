"use client";

import { useMemo, useState } from "react";
import { Check, Package, Search } from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useManagedUsers } from "@/hooks/use-managed-users";
import { PurchasedLabelsPanel } from "@/components/labels/purchased-labels-panel";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { formatUserDisplayName } from "@/lib/format-user-display";
import { hasRole } from "@/lib/permissions";

type ViewMode = "mine" | "client";

const viewTabClass =
  "gap-1 px-2 py-1.5 text-xs sm:gap-2 sm:px-3 sm:text-sm";

export function AdminPurchasedLabelsSection() {
  const { userProfile } = useAuth();
  const { managedUsers, loading: usersLoading } = useManagedUsers();
  const [viewMode, setViewMode] = useState<ViewMode>("mine");
  const [selectedUserId, setSelectedUserId] = useState("");
  const [clientSearch, setClientSearch] = useState("");

  const approvedUsers = useMemo(
    () =>
      managedUsers
        .filter((u) => u.uid && u.status !== "deleted" && hasRole(u, "user"))
        .sort((a, b) =>
          formatUserDisplayName(a, { showEmail: false }).localeCompare(
            formatUserDisplayName(b, { showEmail: false })
          )
        ),
    [managedUsers]
  );

  const filteredUsers = useMemo(() => {
    const q = clientSearch.trim().toLowerCase();
    if (!q) return approvedUsers;
    return approvedUsers.filter(
      (user) =>
        formatUserDisplayName(user, { showEmail: true }).toLowerCase().includes(q) ||
        (user.email ?? "").toLowerCase().includes(q) ||
        (user.clientId ?? "").toLowerCase().includes(q)
    );
  }, [approvedUsers, clientSearch]);

  const selectedUser = approvedUsers.find((u) => u.uid === selectedUserId) || null;
  const activeUserId = viewMode === "mine" ? userProfile?.uid : selectedUser?.uid;

  return (
    <div className="min-w-0 space-y-3 sm:space-y-6">
      <Card className="min-w-0 overflow-hidden border border-border/70 shadow-sm">
        <CardHeader className="border-b bg-muted/20 p-3 sm:p-6 sm:pb-4">
          <CardTitle className="text-base sm:text-lg">Whose labels?</CardTitle>
          <CardDescription className="text-xs sm:text-sm">
            Labels you buy here are saved under your admin account. You can also open any
            client&apos;s purchase history.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 p-3 sm:space-y-4 sm:p-6">
          <Tabs value={viewMode} onValueChange={(v) => setViewMode(v as ViewMode)}>
            <TabsList className="grid h-auto w-full grid-cols-2 gap-1 p-1">
              <TabsTrigger value="mine" className={viewTabClass}>
                <span className="sm:hidden">Mine</span>
                <span className="hidden sm:inline">My purchases</span>
              </TabsTrigger>
              <TabsTrigger value="client" className={viewTabClass}>
                <span className="sm:hidden">Client</span>
                <span className="hidden sm:inline">Client purchases</span>
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {viewMode === "client" && (
            <div className="space-y-3 sm:max-w-md">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  placeholder="Search clients…"
                  value={clientSearch}
                  onChange={(e) => setClientSearch(e.target.value)}
                  className="h-9 pl-9 sm:h-10"
                  disabled={usersLoading}
                />
              </div>
              <div className="max-h-56 overflow-y-auto rounded-md border bg-background sm:max-h-64">
                {usersLoading ? (
                  <p className="px-3 py-3 text-sm text-muted-foreground sm:py-4">Loading clients…</p>
                ) : filteredUsers.length === 0 ? (
                  <p className="px-3 py-3 text-sm text-muted-foreground sm:py-4">No client found.</p>
                ) : (
                  filteredUsers.map((user) => {
                    const isSelected = selectedUserId === user.uid;
                    return (
                      <button
                        key={user.uid}
                        type="button"
                        onClick={() => setSelectedUserId(user.uid)}
                        className={cn(
                          "flex w-full items-start gap-2 border-b px-3 py-2 text-left text-sm transition-colors last:border-b-0 hover:bg-accent hover:text-accent-foreground sm:py-2.5",
                          isSelected && "bg-accent text-accent-foreground"
                        )}
                      >
                        <Check
                          className={cn(
                            "mt-0.5 h-4 w-4 shrink-0",
                            isSelected ? "opacity-100" : "opacity-0"
                          )}
                        />
                        <div className="min-w-0">
                          <p className="truncate font-medium">
                            {formatUserDisplayName(user, { showEmail: false })}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
              {selectedUser ? (
                <p className="text-xs text-muted-foreground">
                  Showing labels for{" "}
                  <span className="font-medium text-foreground">
                    {formatUserDisplayName(selectedUser, { showEmail: true })}
                  </span>
                </p>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>

      <PurchasedLabelsPanel
        compactLayout
        userId={activeUserId}
        accountName={
          viewMode === "client" && selectedUser
            ? formatUserDisplayName(selectedUser, { showEmail: false })
            : undefined
        }
        accountEmail={
          viewMode === "client" && selectedUser ? selectedUser.email : undefined
        }
        emptyHint={
          viewMode === "mine"
            ? "Buy a label from the Buy Label tab — completed purchases will appear here for download."
            : selectedUser
              ? "This client has not purchased any labels yet."
              : "Select a client to view their purchased labels."
        }
      />

      {viewMode === "client" && !selectedUser && !usersLoading && (
        <div className="flex items-center justify-center gap-2 px-2 text-center text-sm text-muted-foreground">
          <Package className="h-4 w-4 shrink-0" />
          Pick a client above to load their label history.
        </div>
      )}
    </div>
  );
}
