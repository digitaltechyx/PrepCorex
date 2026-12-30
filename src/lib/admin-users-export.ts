import type { UserProfile } from "@/types";
import { getUserRoles } from "@/lib/permissions";

const CSV_HEADERS = [
  "prepcorexUserId",
  "name",
  "company",
  "email",
  "phone",
  "address",
  "city",
  "state",
  "zip",
  "country",
  "clientId",
  "status",
  "role",
  "notes",
] as const;

function csvEscape(value: unknown): string {
  const s = value == null ? "" : String(value);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function isAddressBookUser(user: UserProfile): boolean {
  const roles = getUserRoles(user);
  return roles.includes("user") || roles.includes("commission_agent");
}

function primaryRole(user: UserProfile): string {
  const roles = getUserRoles(user);
  if (roles.includes("commission_agent") && !roles.includes("user")) return "commission_agent";
  if (roles.includes("user")) return "user";
  return roles[0] || String(user.role || "");
}

function userNotes(user: UserProfile): string {
  const clientId = String(user.clientId || "").trim();
  const status = String(user.status || "approved").trim().toLowerCase() || "approved";
  return [
    clientId ? `Client ID: ${clientId}` : "",
    "PrepCorex user",
    status !== "approved" ? `Account status: ${status}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Clients and commission agents, including pending/locked/disabled/deleted. Staff are omitted. */
export function usersForCrmAddressBookExport(users: UserProfile[]): UserProfile[] {
  return users.filter((user) => Boolean(user.uid) && isAddressBookUser(user));
}

export function buildAdminUsersCsv(users: UserProfile[]): string {
  const rows = usersForCrmAddressBookExport(users).map((user) => {
    const name =
      String(user.name || "").trim() ||
      String(user.companyName || "").trim() ||
      String(user.email || "").trim();
    return [
      user.uid,
      name,
      user.companyName || "",
      user.email || "",
      user.phone || "",
      user.address || "",
      user.city || "",
      user.state || "",
      user.zipCode || "",
      user.country || "",
      user.clientId || "",
      user.status || "approved",
      primaryRole(user),
      userNotes(user),
    ]
      .map(csvEscape)
      .join(",");
  });
  return [`\uFEFF${CSV_HEADERS.join(",")}`, ...rows].join("\r\n");
}

export function downloadAdminUsersCsv(users: UserProfile[], filename = "prepcorex-users.csv"): number {
  const exportable = usersForCrmAddressBookExport(users);
  const csv = buildAdminUsersCsv(exportable);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return exportable.length;
}
