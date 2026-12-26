"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useToast } from "@/hooks/use-toast";
import { hasRole } from "@/lib/permissions";
import {
  assignUserToOrganization,
  defaultPartnerFeaturePack,
  ensureMasterOrganization,
  listOrganizations,
  updateOrganization,
} from "@/lib/organizations";
import {
  expandImpliedPackFeatures,
  PACK_FEATURE_OPTIONS,
  syncOrganizationPackToMembers,
} from "@/lib/organization-feature-pack";
import type {
  AgencyStaffRole,
  Organization,
  OrganizationAgencyStaff,
  OrganizationAuditEvent,
  OrganizationMemberRole,
  OrganizationModel,
  OrganizationStatus,
  OrganizationUsageLimits,
  UsageLimitPeriod,
  UserFeature,
} from "@/types";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Building2,
  Loader2,
  Plus,
  RefreshCw,
  UserPlus,
  Package,
  Cable,
  Users,
  ScrollText,
  MoreHorizontal,
  Wand2,
  Ban,
  CirclePause,
  CircleCheck,
  Gauge,
} from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import {
  OrganizationSetupWizard,
  type OrganizationSetupPrefill,
} from "@/components/admin/organization-setup-wizard";
import { defaultPartnerUsageLimits } from "@/lib/org-usage-limits";

function statusBadge(status: OrganizationStatus) {
  if (status === "active") return "bg-emerald-100 text-emerald-900 border-emerald-200";
  if (status === "suspended") return "bg-red-100 text-red-900 border-red-200";
  return "bg-amber-100 text-amber-900 border-amber-200";
}

function PeriodLimitFields({
  id,
  label,
  value,
  period,
  onValue,
  onPeriod,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  period: UsageLimitPeriod;
  onValue: (value: string) => void;
  onPeriod: (value: UsageLimitPeriod) => void;
  hint?: string;
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Input
          id={id}
          type="number"
          min={0}
          value={value}
          disabled={period === "unlimited"}
          onChange={(e) => onValue(e.target.value)}
        />
        <Select value={period} onValueChange={(v) => onPeriod(v as UsageLimitPeriod)}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="monthly">Per month</SelectItem>
            <SelectItem value="lifetime">Lifetime</SelectItem>
            <SelectItem value="unlimited">Unlimited</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

export function OrganizationsManagement({
  applicationPrefill,
  onApplicationPrefillConsumed,
}: {
  applicationPrefill?: OrganizationSetupPrefill | null;
  onApplicationPrefillConsumed?: () => void;
} = {}) {
  const { user, userProfile } = useAuth();
  const { toast } = useToast();
  const isAdmin = hasRole(userProfile, "admin");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [orgs, setOrgs] = useState<Organization[]>([]);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardMode, setWizardMode] = useState<"create" | "continue">("create");
  const [wizardOrg, setWizardOrg] = useState<Organization | null>(null);
  const [wizardPrefill, setWizardPrefill] = useState<OrganizationSetupPrefill | null>(null);

  const [assignOpen, setAssignOpen] = useState(false);
  const [assignOrgId, setAssignOrgId] = useState<string | null>(null);
  const [assignUserId, setAssignUserId] = useState("");

  const [createUserOpen, setCreateUserOpen] = useState(false);
  const [createUserOrg, setCreateUserOrg] = useState<Organization | null>(null);
  const [createUserName, setCreateUserName] = useState("");
  const [createUserEmail, setCreateUserEmail] = useState("");
  const [createUserPassword, setCreateUserPassword] = useState("");
  const [createUserPhone, setCreateUserPhone] = useState("");
  const [createUserCompany, setCreateUserCompany] = useState("");
  const [createUserRole, setCreateUserRole] =
    useState<OrganizationMemberRole>("org_owner");

  const [editOrg, setEditOrg] = useState<Organization | null>(null);

  const [packOrg, setPackOrg] = useState<Organization | null>(null);
  const [packFeatures, setPackFeatures] = useState<UserFeature[]>([]);
  const [packOpsEnabled, setPackOpsEnabled] = useState(false);

  const [limitsOrg, setLimitsOrg] = useState<Organization | null>(null);
  const [limitMaxClients, setLimitMaxClients] = useState("0");
  const [limitInbounds, setLimitInbounds] = useState("10");
  const [limitInboundPeriod, setLimitInboundPeriod] = useState<UsageLimitPeriod>("monthly");
  const [limitOutbounds, setLimitOutbounds] = useState("10");
  const [limitOutboundPeriod, setLimitOutboundPeriod] = useState<UsageLimitPeriod>("monthly");
  const [limitProductSkus, setLimitProductSkus] = useState("5");
  const [limitDispose, setLimitDispose] = useState("10");
  const [limitDisposePeriod, setLimitDisposePeriod] = useState<UsageLimitPeriod>("monthly");
  const [limitQuarantine, setLimitQuarantine] = useState("10");
  const [limitQuarantinePeriod, setLimitQuarantinePeriod] = useState<UsageLimitPeriod>("monthly");
  const [limitReturns, setLimitReturns] = useState("10");
  const [limitReturnsPeriod, setLimitReturnsPeriod] = useState<UsageLimitPeriod>("monthly");
  const [limitBuyLabelsSpend, setLimitBuyLabelsSpend] = useState("");
  const [limitBuyLabelsMarkup, setLimitBuyLabelsMarkup] = useState("");
  const [limitStoreConnections, setLimitStoreConnections] = useState("1");
  const [limitInboundTracker, setLimitInboundTracker] = useState("10");
  const [limitOutboundTracker, setLimitOutboundTracker] = useState("10");
  const [limitAffiliates, setLimitAffiliates] = useState("0");

  const [connectorsOrg, setConnectorsOrg] = useState<Organization | null>(null);
  const [smtpEnabled, setSmtpEnabled] = useState(false);
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("587");
  const [smtpSecure, setSmtpSecure] = useState(false);
  const [smtpUser, setSmtpUser] = useState("");
  const [smtpFromEmail, setSmtpFromEmail] = useState("");
  const [smtpFromName, setSmtpFromName] = useState("");
  const [smtpPassword, setSmtpPassword] = useState("");
  const [smtpTestTo, setSmtpTestTo] = useState("");

  const [agencyOrg, setAgencyOrg] = useState<Organization | null>(null);
  const [agencyStaff, setAgencyStaff] = useState<OrganizationAgencyStaff[]>([]);
  const [agencyLoading, setAgencyLoading] = useState(false);
  const [agencyUserId, setAgencyUserId] = useState("");
  const [agencyRole, setAgencyRole] = useState<AgencyStaffRole>("ops");
  const [auditOrg, setAuditOrg] = useState<Organization | null>(null);
  const [auditEvents, setAuditEvents] = useState<OrganizationAuditEvent[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);

  const reload = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      await ensureMasterOrganization(user.uid);
      const rows = await listOrganizations();
      setOrgs(rows);
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Could not load organizations",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setLoading(false);
    }
  }, [user, toast]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!applicationPrefill) return;
    setWizardMode("create");
    setWizardOrg(null);
    setWizardPrefill(applicationPrefill);
    setWizardOpen(true);
    onApplicationPrefillConsumed?.();
  }, [applicationPrefill, onApplicationPrefillConsumed]);

  if (!isAdmin) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Organizations</CardTitle>
          <CardDescription>Only PrepCorex platform admins can manage white-label organizations.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  function openCreateWizard() {
    setWizardMode("create");
    setWizardOrg(null);
    setWizardPrefill(null);
    setWizardOpen(true);
  }

  function openContinueSetup(org: Organization) {
    setWizardMode("continue");
    setWizardOrg(org);
    setWizardPrefill(null);
    setWizardOpen(true);
  }

  async function handleStatusChange(org: Organization, status: OrganizationStatus) {
    if (!user || saving || org.isMaster) return;
    setSaving(true);
    try {
      await updateOrganization(org.id, { status });
      toast({
        title:
          status === "active"
            ? "Organization activated"
            : status === "suspended"
              ? "Organization blocked"
              : "Organization set inactive (Draft)",
        description: `${org.name} is now ${status}.`,
      });
      await reload();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Status update failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleAssign() {
    if (!assignOrgId || !assignUserId.trim() || saving) return;
    setSaving(true);
    try {
      await assignUserToOrganization({
        userId: assignUserId.trim(),
        organizationId: assignOrgId,
        organizationRole: "org_client",
      });
      toast({
        title: "User linked",
        description: `User assigned to organization ${assignOrgId}.`,
      });
      setAssignOpen(false);
      setAssignUserId("");
      setAssignOrgId(null);
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Assign failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  function openCreatePartnerUser(org: Organization) {
    setCreateUserOrg(org);
    setCreateUserName("");
    setCreateUserEmail(org.ownerEmail || "");
    setCreateUserPassword("");
    setCreateUserPhone("");
    setCreateUserCompany(org.name || "");
    setCreateUserRole("org_owner");
    setCreateUserOpen(true);
  }

  function resetCreatePartnerUser() {
    setCreateUserOpen(false);
    setCreateUserOrg(null);
    setCreateUserName("");
    setCreateUserEmail("");
    setCreateUserPassword("");
    setCreateUserPhone("");
    setCreateUserCompany("");
    setCreateUserRole("org_owner");
  }

  async function handleProvisionOperators(org: Organization) {
    if (!user || saving || org.isMaster) return;
    setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(org.id)}/provision-operators`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String(data.error || "Failed to refresh operators"));
      toast({
        title: "Operators refreshed",
        description: `Updated ${Number(data.updated) || 0} owner/admin/staff account(s) with partner-admin features.`,
      });
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Refresh failed",
        description: e instanceof Error ? e.message : "Unknown error",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleCreatePartnerUser() {
    if (!user || !createUserOrg || saving) return;
    if (!createUserName.trim() || !createUserEmail.trim() || createUserPassword.length < 6) {
      toast({
        variant: "destructive",
        title: "Missing fields",
        description: "Name, email, and a password of at least 6 characters are required.",
      });
      return;
    }
    setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(createUserOrg.id)}/users`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            name: createUserName.trim(),
            email: createUserEmail.trim(),
            password: createUserPassword,
            phone: createUserPhone.trim() || undefined,
            companyName: createUserCompany.trim() || createUserOrg.name,
            organizationRole: createUserRole,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(String(data.error || "Failed to create partner user"));
      }
      toast({
        title: "Partner user created",
        description: `${data.user?.email || createUserEmail} can sign in now (admin stays signed in).`,
      });
      resetCreatePartnerUser();
      await reload();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Create user failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveEdit() {
    if (!editOrg || saving) return;
    setSaving(true);
    try {
      await updateOrganization(editOrg.id, {
        name: editOrg.name,
        model: editOrg.model,
        status: editOrg.status,
        primaryDomain: editOrg.primaryDomain || null,
        domainVerified: Boolean(editOrg.domainVerified),
        ownerEmail: editOrg.ownerEmail || null,
        notes: editOrg.notes || null,
        branding: editOrg.branding || null,
      });
      toast({ title: "Organization updated" });
      setEditOrg(null);
      await reload();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Update failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  function limitField(value: number | null | undefined, fallback: string): string {
    return value != null && value >= 0 ? String(value) : fallback;
  }

  function openLimitsEditor(org: Organization) {
    const limits = org.usageLimits || defaultPartnerUsageLimits();
    setLimitMaxClients(limitField(limits.maxClientUsers, "0"));
    setLimitInbounds(limitField(limits.maxInboundsPerUser, "10"));
    setLimitInboundPeriod(limits.inboundLimitPeriod || "monthly");
    setLimitOutbounds(limitField(limits.maxOutboundsPerUser, "10"));
    setLimitOutboundPeriod(limits.outboundLimitPeriod || "monthly");
    setLimitProductSkus(limitField(limits.maxProductSkusPerUser, "5"));
    setLimitDispose(limitField(limits.maxDisposePerUser, "10"));
    setLimitDisposePeriod(limits.disposeLimitPeriod || "monthly");
    setLimitQuarantine(limitField(limits.maxQuarantinePerUser, "10"));
    setLimitQuarantinePeriod(limits.quarantineLimitPeriod || "monthly");
    setLimitReturns(limitField(limits.maxProductReturnsPerUser, "10"));
    setLimitReturnsPeriod(limits.productReturnsLimitPeriod || "monthly");
    setLimitBuyLabelsSpend(
      limits.maxBuyLabelsSpendDollars != null ? String(limits.maxBuyLabelsSpendDollars) : ""
    );
    setLimitBuyLabelsMarkup(
      limits.buyLabelsMarkupDollars != null ? String(limits.buyLabelsMarkupDollars) : ""
    );
    setLimitStoreConnections(limitField(limits.maxStoreConnectionsPerUser, "1"));
    setLimitInboundTracker(limitField(limits.maxInboundTrackerEntries, "10"));
    setLimitOutboundTracker(limitField(limits.maxOutboundTrackerEntries, "10"));
    setLimitAffiliates(limitField(limits.maxAffiliates, "0"));
    setLimitsOrg(org);
  }

  function openPackEditor(org: Organization) {
    const pack = org.featurePack || defaultPartnerFeaturePack();
    setPackOrg(org);
    setPackFeatures([...(pack.allowedFeatures || [])]);
    setPackOpsEnabled(Boolean(pack.warehouseOpsEnabled));
  }

  async function handleSaveLimits() {
    if (!limitsOrg || saving) return;
    setSaving(true);
    try {
      const usageLimits: OrganizationUsageLimits = {
        maxClientUsers: limitMaxClients.trim() === "" ? null : Number(limitMaxClients),
        maxInboundsPerUser: limitInbounds.trim() === "" ? null : Number(limitInbounds),
        inboundLimitPeriod: limitInboundPeriod,
        maxOutboundsPerUser: limitOutbounds.trim() === "" ? null : Number(limitOutbounds),
        outboundLimitPeriod: limitOutboundPeriod,
        maxProductSkusPerUser: limitProductSkus.trim() === "" ? null : Number(limitProductSkus),
        maxDisposePerUser: limitDispose.trim() === "" ? null : Number(limitDispose),
        disposeLimitPeriod: limitDisposePeriod,
        maxQuarantinePerUser: limitQuarantine.trim() === "" ? null : Number(limitQuarantine),
        quarantineLimitPeriod: limitQuarantinePeriod,
        maxProductReturnsPerUser: limitReturns.trim() === "" ? null : Number(limitReturns),
        productReturnsLimitPeriod: limitReturnsPeriod,
        maxBuyLabelsSpendDollars:
          limitBuyLabelsSpend.trim() === "" ? null : Number(limitBuyLabelsSpend),
        buyLabelsMarkupDollars:
          limitBuyLabelsMarkup.trim() === "" ? null : Number(limitBuyLabelsMarkup),
        maxStoreConnectionsPerUser:
          limitStoreConnections.trim() === "" ? null : Number(limitStoreConnections),
        maxInboundTrackerEntries:
          limitInboundTracker.trim() === "" ? null : Number(limitInboundTracker),
        maxOutboundTrackerEntries:
          limitOutboundTracker.trim() === "" ? null : Number(limitOutboundTracker),
        maxAffiliates: limitAffiliates.trim() === "" ? null : Number(limitAffiliates),
      };
      await updateOrganization(limitsOrg.id, { usageLimits });
      toast({
        title: "Usage limits saved",
        description: `Limits updated for ${limitsOrg.name}. Choose Unlimited on a period to remove that cap.`,
      });
      setLimitsOrg(null);
      await reload();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Could not save limits",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  function openConnectors(org: Organization) {
    const smtp = org.connectors?.smtp;
    setConnectorsOrg(org);
    setSmtpEnabled(Boolean(smtp?.enabled));
    setSmtpHost(smtp?.host || "");
    setSmtpPort(String(smtp?.port || 587));
    setSmtpSecure(Boolean(smtp?.secure));
    setSmtpUser(smtp?.user || "");
    setSmtpFromEmail(smtp?.fromEmail || "");
    setSmtpFromName(smtp?.fromName || org.branding?.emailFromName || org.name || "");
    setSmtpPassword("");
    setSmtpTestTo(org.ownerEmail || user?.email || "");
  }

  async function handleSaveSmtp() {
    if (!connectorsOrg || !user || saving) return;
    setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(connectorsOrg.id)}/connectors`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action: "save_smtp",
            enabled: smtpEnabled,
            host: smtpHost,
            port: Number(smtpPort) || 587,
            secure: smtpSecure,
            user: smtpUser,
            fromEmail: smtpFromEmail,
            fromName: smtpFromName,
            password: smtpPassword || undefined,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not save SMTP");
      const hadTypedPassword = Boolean(smtpPassword.trim());
      setSmtpPassword("");
      await reload();
      const refreshed = (await listOrganizations()).find((o) => o.id === connectorsOrg.id);
      if (refreshed) setConnectorsOrg(refreshed);
      toast({
        title: "SMTP saved",
        description: hadTypedPassword
          ? "Password stored securely. The box clears on purpose — Send test can use the saved password without typing it again."
          : "Partner email connector updated.",
      });
    } catch (e) {
      toast({
        variant: "destructive",
        title: "SMTP save failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleTestSmtp() {
    if (!connectorsOrg || !user || saving) return;
    // Stored ciphertext may be unlockable only after a typed Send test re-encrypts it.
    // Always require a typed password here so the test never depends on decrypt alone.
    const typedPassword = smtpPassword;
    if (!typedPassword) {
      toast({
        variant: "destructive",
        title: "Type the mailbox password",
        description:
          "Click Password, type the real mailbox password, then click Send test while it is still filled in. Do not click Save first — Save clears the box.",
      });
      return;
    }
    setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(connectorsOrg.id)}/connectors`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action: "test_smtp",
            to: smtpTestTo,
            password: typedPassword,
            enabled: smtpEnabled,
            host: smtpHost,
            port: Number(smtpPort) || 587,
            secure: smtpSecure,
            user: smtpUser,
            fromEmail: smtpFromEmail,
            fromName: smtpFromName,
          }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Test email failed");
      if (smtpPassword) setSmtpPassword("");
      toast({
        title: "Test email sent",
        description: `Check ${smtpTestTo}. From should be ${smtpFromEmail || smtpUser}, not info@prepservicesfba.com.`,
      });
    } catch (e) {
      toast({
        variant: "destructive",
        title: "SMTP test failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function openAgencyStaff(org: Organization) {
    if (!user) return;
    setAgencyOrg(org);
    setAgencyUserId("");
    setAgencyRole("ops");
    setAgencyLoading(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(org.id)}/agency-staff`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load agency staff");
      setAgencyStaff(Array.isArray(data.staff) ? data.staff : []);
    } catch (e) {
      setAgencyStaff([]);
      toast({
        variant: "destructive",
        title: "Agency staff",
        description: e instanceof Error ? e.message : "Failed to load.",
      });
    } finally {
      setAgencyLoading(false);
    }
  }

  async function handleAssignAgencyStaff() {
    if (!agencyOrg || !user || saving || !agencyUserId.trim()) return;
    setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(agencyOrg.id)}/agency-staff`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ userId: agencyUserId.trim(), role: agencyRole }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Assign failed");
      toast({ title: "Agency staff assigned" });
      setAgencyUserId("");
      await openAgencyStaff(agencyOrg);
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Assign failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleRevokeAgencyStaff(staffUid: string) {
    if (!agencyOrg || !user || saving) return;
    setSaving(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(agencyOrg.id)}/agency-staff`,
        {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ userId: staffUid }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Revoke failed");
      toast({ title: "Agency access revoked" });
      await openAgencyStaff(agencyOrg);
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Revoke failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function openAuditLog(org: Organization) {
    if (!user) return;
    setAuditOrg(org);
    setAuditLoading(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/organizations/${encodeURIComponent(org.id)}/audit-log?limit=50`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not load audit log");
      setAuditEvents(Array.isArray(data.events) ? data.events : []);
    } catch (e) {
      setAuditEvents([]);
      toast({
        variant: "destructive",
        title: "Audit log",
        description: e instanceof Error ? e.message : "Failed to load.",
      });
    } finally {
      setAuditLoading(false);
    }
  }

  async function handleSavePack() {
    if (!packOrg || saving) return;
    setSaving(true);
    try {
      await updateOrganization(packOrg.id, {
        featurePack: {
          allowedFeatures: expandImpliedPackFeatures(packFeatures),
          warehouseOpsEnabled: packOpsEnabled,
        },
      });
      const sync = await syncOrganizationPackToMembers(packOrg.id);
      toast({
        title: "Feature pack saved",
        description: `Synced ceiling to ${sync.updated} linked user(s).`,
      });
      setPackOrg(null);
      await reload();
    } catch (e) {
      toast({
        variant: "destructive",
        title: "Pack update failed",
        description: e instanceof Error ? e.message : "Please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2">
            <Building2 className="h-6 w-6" />
            White-label organizations
          </h1>
          <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
            Use the setup wizard for partner go-live (domain, branding, owner). Admin actions
            (activate / inactive / block) stay separate after setup. PrepCorex.com remains master.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={() => void reload()} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            <span className="ml-1.5">Refresh</span>
          </Button>
          <Button type="button" size="sm" onClick={openCreateWizard}>
            <Plus className="h-4 w-4 mr-1" />
            New organization
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Organizations</CardTitle>
          <CardDescription>
            One-shot load (no live listener) to keep Firestore reads predictable.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-8 justify-center">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading…
            </div>
          ) : orgs.length === 0 ? (
            <p className="text-sm text-muted-foreground py-6 text-center">No organizations yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Name</th>
                    <th className="py-2 pr-3 font-medium">Model</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 pr-3 font-medium">Domain</th>
                    <th className="py-2 pr-3 font-medium">Pack</th>
                    <th className="py-2 pr-3 font-medium">Stripe</th>
                    <th className="py-2 pr-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {orgs.map((org) => (
                    <tr key={org.id} className="border-b last:border-0 align-top">
                      <td className="py-3 pr-3">
                        <div className="font-medium">{org.name}</div>
                        <div className="text-xs text-muted-foreground font-mono">{org.id}</div>
                        {org.isMaster ? (
                          <Badge variant="outline" className="mt-1 text-[10px]">
                            Master
                          </Badge>
                        ) : null}
                      </td>
                      <td className="py-3 pr-3 capitalize">{org.model}</td>
                      <td className="py-3 pr-3">
                        <Badge variant="outline" className={statusBadge(org.status)}>
                          {org.status}
                        </Badge>
                      </td>
                      <td className="py-3 pr-3">
                        <div>{org.primaryDomain || "—"}</div>
                        {org.primaryDomain ? (
                          <div className="text-[11px] text-muted-foreground">
                            {org.domainVerified ? "Verified" : "DNS pending"}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 pr-3 text-xs text-muted-foreground">
                        {org.isMaster
                          ? "Full platform"
                          : `${org.featurePack?.allowedFeatures?.length ?? 0} features` +
                            (org.featurePack?.warehouseOpsEnabled ? " · Ops on" : " · Ops off")}
                      </td>
                      <td className="py-3 pr-3 text-xs">
                        {org.isMaster ? (
                          <span className="text-muted-foreground">Platform</span>
                        ) : (
                          <div className="space-y-1">
                            <Badge variant="outline" className="text-[10px] capitalize">
                              {org.connectors?.stripe?.connected ? "connected" : "not connected"}
                            </Badge>
                            {org.connectors?.stripe?.connected ? (
                              <div className="text-[10px] text-muted-foreground truncate max-w-[9rem]">
                                {org.connectors.stripe.mode || "keys saved"}
                                {org.connectors.stripe.accountName
                                  ? ` · ${org.connectors.stripe.accountName}`
                                  : ""}
                              </div>
                            ) : null}
                          </div>
                        )}
                      </td>
                      <td className="py-3 pr-0">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          {!org.isMaster ? (
                            <Button
                              type="button"
                              size="sm"
                              className="h-8"
                              onClick={() => openContinueSetup(org)}
                            >
                              <Wand2 className="h-3.5 w-3.5 mr-1" />
                              {org.status === "draft" ? "Continue setup" : "Setup"}
                            </Button>
                          ) : null}
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button type="button" size="sm" variant="outline" className="h-8">
                                <MoreHorizontal className="h-4 w-4 mr-1" />
                                Admin
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-56">
                              <DropdownMenuLabel>Admin only</DropdownMenuLabel>
                              {!org.isMaster ? (
                                <>
                                  <DropdownMenuItem
                                    disabled={saving || org.status === "active"}
                                    onClick={() => void handleStatusChange(org, "active")}
                                  >
                                    <CircleCheck className="h-4 w-4 mr-2" />
                                    Activate (go live)
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    disabled={saving || org.status === "draft"}
                                    onClick={() => void handleStatusChange(org, "draft")}
                                  >
                                    <CirclePause className="h-4 w-4 mr-2" />
                                    Set inactive (Draft)
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    disabled={saving || org.status === "suspended"}
                                    onClick={() => void handleStatusChange(org, "suspended")}
                                    className="text-destructive focus:text-destructive"
                                  >
                                    <Ban className="h-4 w-4 mr-2" />
                                    Block (Suspended)
                                  </DropdownMenuItem>
                                  <DropdownMenuSeparator />
                                </>
                              ) : null}
                              <DropdownMenuItem onClick={() => setEditOrg({ ...org })}>
                                Edit details
                              </DropdownMenuItem>
                              {!org.isMaster ? (
                                <>
                                  <DropdownMenuItem onClick={() => openPackEditor(org)}>
                                    <Package className="h-4 w-4 mr-2" />
                                    Feature pack
                                  </DropdownMenuItem>
                                  <DropdownMenuItem onClick={() => openLimitsEditor(org)}>
                                    <Gauge className="h-4 w-4 mr-2" />
                                    Usage limits
                                  </DropdownMenuItem>
                                  <DropdownMenuItem onClick={() => openConnectors(org)}>
                                    <Cable className="h-4 w-4 mr-2" />
                                    Connectors
                                  </DropdownMenuItem>
                                  {org.model === "agency" ? (
                                    <DropdownMenuItem onClick={() => void openAgencyStaff(org)}>
                                      <Users className="h-4 w-4 mr-2" />
                                      Agency staff
                                    </DropdownMenuItem>
                                  ) : null}
                                  <DropdownMenuSeparator />
                                  <DropdownMenuItem onClick={() => openCreatePartnerUser(org)}>
                                    <UserPlus className="h-4 w-4 mr-2" />
                                    Create user
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    disabled={saving}
                                    onClick={() => void handleProvisionOperators(org)}
                                  >
                                    Refresh operators
                                  </DropdownMenuItem>
                                  <DropdownMenuItem
                                    onClick={() => {
                                      setAssignOrgId(org.id);
                                      setAssignOpen(true);
                                    }}
                                  >
                                    Link UID
                                  </DropdownMenuItem>
                                  <DropdownMenuItem onClick={() => void openAuditLog(org)}>
                                    <ScrollText className="h-4 w-4 mr-2" />
                                    Audit log
                                  </DropdownMenuItem>
                                </>
                              ) : null}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <OrganizationSetupWizard
        open={wizardOpen}
        onOpenChange={(open) => {
          setWizardOpen(open);
          if (!open) setWizardPrefill(null);
        }}
        mode={wizardMode}
        organization={wizardOrg}
        prefill={wizardPrefill}
        user={user}
        onComplete={async (org) => {
          toast({
            title: wizardMode === "create" ? "Organization created" : "Setup saved",
            description:
              org.status === "active"
                ? `${org.name} is Active.`
                : `${org.name} is Draft — activate from Admin when ready.`,
          });
          await reload();
        }}
      />

      <Dialog
        open={assignOpen}
        onOpenChange={(open) => {
          setAssignOpen(open);
          if (!open) {
            setAssignOrgId(null);
            setAssignUserId("");
          }
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Link user to organization</DialogTitle>
            <DialogDescription>
              Sets <span className="font-mono">organizationId</span> on the user profile. Use the
              Firebase Auth UID for now.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Organization</Label>
              <Input value={assignOrgId || ""} disabled className="font-mono text-xs" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="assign-uid">User UID</Label>
              <Input
                id="assign-uid"
                value={assignUserId}
                onChange={(e) => setAssignUserId(e.target.value)}
                placeholder="Firebase user uid"
                className="font-mono text-sm"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAssignOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={saving || !assignUserId.trim()}
              onClick={() => void handleAssign()}
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Link UID
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={createUserOpen}
        onOpenChange={(open) => {
          if (!open) resetCreatePartnerUser();
          else setCreateUserOpen(true);
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Create partner user</DialogTitle>
            <DialogDescription>
              Creates Auth + profile for{" "}
              <span className="font-medium text-foreground">
                {createUserOrg?.name || "this organization"}
              </span>
              . You stay signed in as admin.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1.5">
              <Label htmlFor="partner-user-name">Full name</Label>
              <Input
                id="partner-user-name"
                value={createUserName}
                onChange={(e) => setCreateUserName(e.target.value)}
                placeholder="Partner owner name"
                autoComplete="off"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="partner-user-email">Email (sign-in)</Label>
              <Input
                id="partner-user-email"
                type="email"
                value={createUserEmail}
                onChange={(e) => setCreateUserEmail(e.target.value)}
                placeholder="owner@partner.com"
                autoComplete="off"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="partner-user-password">Temporary password</Label>
              <Input
                id="partner-user-password"
                type="text"
                value={createUserPassword}
                onChange={(e) => setCreateUserPassword(e.target.value)}
                placeholder="Min 6 characters"
                autoComplete="new-password"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="partner-user-phone">Phone (optional)</Label>
              <Input
                id="partner-user-phone"
                value={createUserPhone}
                onChange={(e) => setCreateUserPhone(e.target.value)}
                placeholder="+1..."
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="partner-user-company">Company name</Label>
              <Input
                id="partner-user-company"
                value={createUserCompany}
                onChange={(e) => setCreateUserCompany(e.target.value)}
                placeholder={createUserOrg?.name || "Company"}
              />
            </div>
            <div className="space-y-1.5">
              <Label>Org role</Label>
              <Select
                value={createUserRole}
                onValueChange={(v) => setCreateUserRole(v as OrganizationMemberRole)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="org_owner">Owner</SelectItem>
                  <SelectItem value="org_admin">Admin</SelectItem>
                  <SelectItem value="org_staff">Staff</SelectItem>
                  <SelectItem value="org_client">Client</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={resetCreatePartnerUser}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={
                saving ||
                !createUserName.trim() ||
                !createUserEmail.trim() ||
                createUserPassword.length < 6
              }
              onClick={() => void handleCreatePartnerUser()}
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Create & assign
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(editOrg)}
        onOpenChange={(open) => {
          if (!open) setEditOrg(null);
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit organization</DialogTitle>
            <DialogDescription className="font-mono text-xs">{editOrg?.id}</DialogDescription>
          </DialogHeader>
          {editOrg ? (
            <div className="space-y-3 py-1">
              <div className="space-y-1.5">
                <Label>Name</Label>
                <Input
                  value={editOrg.name}
                  onChange={(e) => setEditOrg({ ...editOrg, name: e.target.value })}
                  disabled={Boolean(editOrg.isMaster)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Status</Label>
                <Select
                  value={editOrg.status}
                  onValueChange={(v) =>
                    setEditOrg({ ...editOrg, status: v as OrganizationStatus })
                  }
                  disabled={Boolean(editOrg.isMaster)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="draft">Draft</SelectItem>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="suspended">Suspended</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Model</Label>
                <Select
                  value={editOrg.model}
                  onValueChange={(v) =>
                    setEditOrg({ ...editOrg, model: v as OrganizationModel })
                  }
                  disabled={Boolean(editOrg.isMaster)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="subscription">Subscription</SelectItem>
                    <SelectItem value="agency">Agency</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Domain</Label>
                <Input
                  value={editOrg.primaryDomain || ""}
                  onChange={(e) =>
                    setEditOrg({ ...editOrg, primaryDomain: e.target.value })
                  }
                />
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={Boolean(editOrg.domainVerified)}
                  onChange={(e) =>
                    setEditOrg({ ...editOrg, domainVerified: e.target.checked })
                  }
                />
                Domain verified (HTTPS working)
              </label>

              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground pt-2">
                Branding
              </p>
              <div className="space-y-1.5">
                <Label>App display name</Label>
                <Input
                  value={editOrg.branding?.appName || ""}
                  onChange={(e) =>
                    setEditOrg({
                      ...editOrg,
                      branding: { ...(editOrg.branding || {}), appName: e.target.value },
                    })
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label>Logo URL</Label>
                <Input
                  value={editOrg.branding?.logoUrl || ""}
                  onChange={(e) =>
                    setEditOrg({
                      ...editOrg,
                      branding: { ...(editOrg.branding || {}), logoUrl: e.target.value },
                    })
                  }
                  placeholder="https://…/logo.png"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Favicon URL</Label>
                <Input
                  value={editOrg.branding?.faviconUrl || ""}
                  onChange={(e) =>
                    setEditOrg({
                      ...editOrg,
                      branding: { ...(editOrg.branding || {}), faviconUrl: e.target.value },
                    })
                  }
                  placeholder="https://…/favicon.ico"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Primary color (hex)</Label>
                <div className="flex gap-2">
                  <Input
                    value={editOrg.branding?.primaryColor || ""}
                    onChange={(e) =>
                      setEditOrg({
                        ...editOrg,
                        branding: {
                          ...(editOrg.branding || {}),
                          primaryColor: e.target.value,
                        },
                      })
                    }
                    placeholder="#0f2744"
                    className="font-mono"
                  />
                  <input
                    type="color"
                    aria-label="Pick primary color"
                    className="h-10 w-12 cursor-pointer rounded border bg-transparent p-1"
                    value={
                      /^#[0-9A-Fa-f]{6}$/.test(editOrg.branding?.primaryColor || "")
                        ? (editOrg.branding?.primaryColor as string)
                        : "#0f2744"
                    }
                    onChange={(e) =>
                      setEditOrg({
                        ...editOrg,
                        branding: {
                          ...(editOrg.branding || {}),
                          primaryColor: e.target.value,
                        },
                      })
                    }
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label>Email from name</Label>
                <Input
                  value={editOrg.branding?.emailFromName || ""}
                  onChange={(e) =>
                    setEditOrg({
                      ...editOrg,
                      branding: {
                        ...(editOrg.branding || {}),
                        emailFromName: e.target.value,
                      },
                    })
                  }
                  placeholder="Partner Company"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Login tagline</Label>
                <Input
                  value={editOrg.branding?.loginTagline || ""}
                  onChange={(e) =>
                    setEditOrg({
                      ...editOrg,
                      branding: {
                        ...(editOrg.branding || {}),
                        loginTagline: e.target.value,
                      },
                    })
                  }
                  placeholder="Warehouse & fulfillment for your brand"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Support email</Label>
                <Input
                  value={editOrg.branding?.supportEmail || ""}
                  onChange={(e) =>
                    setEditOrg({
                      ...editOrg,
                      branding: {
                        ...(editOrg.branding || {}),
                        supportEmail: e.target.value,
                      },
                    })
                  }
                  placeholder="support@partner.com"
                />
              </div>

              <div className="space-y-1.5">
                <Label>Owner email</Label>
                <Input
                  value={editOrg.ownerEmail || ""}
                  onChange={(e) => setEditOrg({ ...editOrg, ownerEmail: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Notes</Label>
                <Input
                  value={editOrg.notes || ""}
                  onChange={(e) => setEditOrg({ ...editOrg, notes: e.target.value })}
                />
              </div>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditOrg(null)}>
              Cancel
            </Button>
            <Button type="button" disabled={saving} onClick={() => void handleSaveEdit()}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(limitsOrg)}
        onOpenChange={(open) => {
          if (!open) setLimitsOrg(null);
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Usage limits — {limitsOrg?.name}</DialogTitle>
            <DialogDescription>
              Default caps for this white-label partner’s end clients. Super Admin can change them
              later. Monthly caps reset on the 1st. Buy Labels spend defaults to $100. Clear that
              field to make Buy Labels unlimited. Markup stays optional.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-1">
            <div className="space-y-2">
              <Label htmlFor="limit-max-clients">Max client users</Label>
              <Input
                id="limit-max-clients"
                type="number"
                min={0}
                value={limitMaxClients}
                onChange={(e) => setLimitMaxClients(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Default 0. End clients only. Partner owners, admins, and staff are not counted.
              </p>
            </div>
            <PeriodLimitFields
              id="limit-inbounds"
              label="Max inbound per user"
              value={limitInbounds}
              period={limitInboundPeriod}
              onValue={setLimitInbounds}
              onPeriod={setLimitInboundPeriod}
              hint="All inbound types."
            />
            <PeriodLimitFields
              id="limit-outbounds"
              label="Max outbound per user"
              value={limitOutbounds}
              period={limitOutboundPeriod}
              onValue={setLimitOutbounds}
              onPeriod={setLimitOutboundPeriod}
            />
            <div className="space-y-2">
              <Label htmlFor="limit-product-skus">Max SKUs in stock per user</Label>
              <Input
                id="limit-product-skus"
                type="number"
                min={0}
                value={limitProductSkus}
                onChange={(e) => setLimitProductSkus(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Default 5. Deleting a SKU frees a slot. A new-product return also needs a free SKU slot.
              </p>
            </div>
            <PeriodLimitFields
              id="limit-dispose"
              label="Max dispose per user"
              value={limitDispose}
              period={limitDisposePeriod}
              onValue={setLimitDispose}
              onPeriod={setLimitDisposePeriod}
            />
            <PeriodLimitFields
              id="limit-quarantine"
              label="Max quarantine per user"
              value={limitQuarantine}
              period={limitQuarantinePeriod}
              onValue={setLimitQuarantine}
              onPeriod={setLimitQuarantinePeriod}
            />
            <PeriodLimitFields
              id="limit-returns"
              label="Max product returns per user"
              value={limitReturns}
              period={limitReturnsPeriod}
              onValue={setLimitReturns}
              onPeriod={setLimitReturnsPeriod}
              hint="Existing-product returns use this cap. New-product returns also need a free SKU slot."
            />
            <div className="space-y-2">
              <Label htmlFor="limit-buy-labels-spend">Buy Labels spend limit (USD)</Label>
              <Input
                id="limit-buy-labels-spend"
                type="number"
                min={0}
                step="0.01"
                placeholder="100"
                value={limitBuyLabelsSpend}
                onChange={(e) => setLimitBuyLabelsSpend(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Default $100. Each client can buy labels until this amount is used. Clear the field
                for unlimited.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="limit-buy-labels-markup">Buy Labels markup (USD)</Label>
              <Input
                id="limit-buy-labels-markup"
                type="number"
                min={0}
                step="0.01"
                placeholder="Default markup"
                value={limitBuyLabelsMarkup}
                onChange={(e) => setLimitBuyLabelsMarkup(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Separate markup for this partner’s clients. Leave empty to keep the current default.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="limit-store-connections">Max store connections per user</Label>
              <Input
                id="limit-store-connections"
                type="number"
                min={0}
                value={limitStoreConnections}
                onChange={(e) => setLimitStoreConnections(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Default 1 total across assigned integrations. Four platforms and a limit of 1 means
                one store, not one store per platform.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="limit-inbound-tracker">Max inbound tracker entries</Label>
              <Input
                id="limit-inbound-tracker"
                type="number"
                min={0}
                value={limitInboundTracker}
                onChange={(e) => setLimitInboundTracker(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="limit-outbound-tracker">Max outbound tracker entries</Label>
              <Input
                id="limit-outbound-tracker"
                type="number"
                min={0}
                value={limitOutboundTracker}
                onChange={(e) => setLimitOutboundTracker(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="limit-affiliates">Max affiliates</Label>
              <Input
                id="limit-affiliates"
                type="number"
                min={0}
                value={limitAffiliates}
                onChange={(e) => setLimitAffiliates(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Default 0. Affiliate onboarding stays locked until Super Admin assigns Affiliate
                Management and raises this limit.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setLimitsOrg(null)}>
              Cancel
            </Button>
            <Button type="button" disabled={saving} onClick={() => void handleSaveLimits()}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Save limits
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(packOrg)}
        onOpenChange={(open) => {
          if (!open) setPackOrg(null);
        }}
      >
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Feature pack — {packOrg?.name}</DialogTitle>
            <DialogDescription>
              Modules this partner may grant to their users. Saving also syncs the ceiling to
              linked users (up to 500) and strips features outside the pack.
            </DialogDescription>
          </DialogHeader>
          {packOrg ? (
            <div className="space-y-4 py-1">
              <label className="flex items-center gap-2 text-sm font-medium">
                <Checkbox
                  checked={packOpsEnabled}
                  onCheckedChange={(v) => setPackOpsEnabled(v === true)}
                />
                Warehouse Ops pack enabled
              </label>
              {(["client", "admin", "ops", "csv", "integrations"] as const).map((group) => {
                const items = PACK_FEATURE_OPTIONS.filter((f) => f.group === group);
                if (items.length === 0) return null;
                const groupTitle =
                  group === "admin"
                    ? "Admin menus (partner admin sidebar)"
                    : group === "client"
                      ? "Client menus"
                      : group === "integrations"
                        ? "Integrations (client connect + implies admin order menus)"
                        : group === "ops"
                          ? "Warehouse Ops"
                          : "CSV import";
                return (
                  <div key={group}>
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
                      {groupTitle}
                    </h4>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {items.map((f) => {
                        const on = packFeatures.includes(f.value);
                        return (
                          <label
                            key={f.value}
                            className="flex items-start gap-2 rounded border p-2 text-sm"
                          >
                            <Checkbox
                              checked={on}
                              onCheckedChange={(checked) => {
                                setPackFeatures((prev) =>
                                  checked === true
                                    ? Array.from(new Set([...prev, f.value]))
                                    : prev.filter((x) => x !== f.value)
                                );
                              }}
                              className="mt-0.5"
                            />
                            <span>{f.label}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPackOrg(null)}>
              Cancel
            </Button>
            <Button type="button" disabled={saving} onClick={() => void handleSavePack()}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
              Save &amp; sync users
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(connectorsOrg)}
        onOpenChange={(open) => {
          if (!open) setConnectorsOrg(null);
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Connectors — {connectorsOrg?.name}</DialogTitle>
            <DialogDescription>
              Partner SMTP for outbound email. Warehouse camera and proof uploads use Firebase
              Storage automatically (no Drive setup). SMTP passwords are encrypted server-side.
              Partners connect their own Stripe from Organization settings. Buy Labels still charge
              PrepCorex Stripe.
            </DialogDescription>
          </DialogHeader>
          {connectorsOrg ? (
            <div className="space-y-6 py-1">
              <section className="space-y-3">
                <h4 className="text-sm font-semibold">Email (SMTP)</h4>
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={smtpEnabled}
                    onCheckedChange={(v) => setSmtpEnabled(v === true)}
                  />
                  Use partner SMTP
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="smtp-host">Host</Label>
                    <Input
                      id="smtp-host"
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder="smtp.example.com"
                      disabled={!smtpEnabled}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp-port">Port</Label>
                    <Input
                      id="smtp-port"
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(e.target.value)}
                      placeholder="587"
                      disabled={!smtpEnabled}
                    />
                  </div>
                  <label className="flex items-center gap-2 text-sm pt-6">
                    <Checkbox
                      checked={smtpSecure}
                      onCheckedChange={(v) => setSmtpSecure(v === true)}
                      disabled={!smtpEnabled}
                    />
                    TLS / SSL (secure)
                  </label>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="smtp-user">Username</Label>
                    <Input
                      id="smtp-user"
                      value={smtpUser}
                      onChange={(e) => setSmtpUser(e.target.value)}
                      disabled={!smtpEnabled}
                    />
                  </div>
                  <div className="space-y-1.5 sm:col-span-2">
                    <Label htmlFor="smtp-password">
                      Password
                      {connectorsOrg.connectors?.smtp?.hasPassword
                        ? " (type again for Send test)"
                        : " (required)"}
                    </Label>
                    <Input
                      id="smtp-password"
                      type="password"
                      name="org-smtp-password"
                      autoComplete="off"
                      value={smtpPassword}
                      onChange={(e) => setSmtpPassword(e.target.value)}
                      disabled={!smtpEnabled}
                      placeholder="Type mailbox password, then Send test"
                    />
                    <p className="text-xs text-muted-foreground">
                      For Send test: type the password, then click Send test immediately. Do not
                      click Save first — Save clears this box on purpose.
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp-from-email">From email</Label>
                    <Input
                      id="smtp-from-email"
                      type="email"
                      value={smtpFromEmail}
                      onChange={(e) => setSmtpFromEmail(e.target.value)}
                      disabled={!smtpEnabled}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp-from-name">From name</Label>
                    <Input
                      id="smtp-from-name"
                      value={smtpFromName}
                      onChange={(e) => setSmtpFromName(e.target.value)}
                      disabled={!smtpEnabled}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={saving || !smtpEnabled}
                    onClick={() => void handleSaveSmtp()}
                  >
                    {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                    Save SMTP
                  </Button>
                </div>
                <div className="flex flex-wrap items-end gap-2 pt-1">
                  <div className="space-y-1.5 flex-1 min-w-[12rem]">
                    <Label htmlFor="smtp-test-to">Test recipient</Label>
                    <Input
                      id="smtp-test-to"
                      type="email"
                      value={smtpTestTo}
                      onChange={(e) => setSmtpTestTo(e.target.value)}
                      disabled={!smtpEnabled}
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={saving || !smtpEnabled || !smtpTestTo.trim()}
                    onClick={() => void handleTestSmtp()}
                  >
                    Send test
                  </Button>
                </div>
              </section>

            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConnectorsOrg(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(agencyOrg)}
        onOpenChange={(open) => {
          if (!open) setAgencyOrg(null);
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Agency staff — {agencyOrg?.name}</DialogTitle>
            <DialogDescription>
              Assign PrepCorex operators into this Agency org without moving their home
              organization. They keep master identity and gain co-manage access.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-1">
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-2 items-end">
              <div className="space-y-1.5">
                <Label htmlFor="agency-uid">PrepCorex user UID</Label>
                <Input
                  id="agency-uid"
                  value={agencyUserId}
                  onChange={(e) => setAgencyUserId(e.target.value)}
                  placeholder="Firebase Auth UID"
                />
              </div>
              <div className="space-y-1.5">
                <Label>Role</Label>
                <Select
                  value={agencyRole}
                  onValueChange={(v) => setAgencyRole(v as AgencyStaffRole)}
                >
                  <SelectTrigger className="w-[7.5rem]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ops">Ops</SelectItem>
                    <SelectItem value="admin">Admin</SelectItem>
                    <SelectItem value="full">Full</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button
                type="button"
                disabled={saving || !agencyUserId.trim()}
                onClick={() => void handleAssignAgencyStaff()}
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin mr-1" /> : null}
                Assign
              </Button>
            </div>

            {agencyLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading staff…
              </div>
            ) : agencyStaff.length === 0 ? (
              <p className="text-sm text-muted-foreground">No active agency staff yet.</p>
            ) : (
              <ul className="space-y-2">
                {agencyStaff.map((s) => (
                  <li
                    key={s.uid}
                    className="flex items-center justify-between gap-2 rounded border p-2 text-sm"
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{s.name || s.email || s.uid}</div>
                      <div className="text-xs text-muted-foreground truncate">
                        {s.email ? `${s.email} · ` : ""}
                        {s.role} · {s.uid}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={saving}
                      onClick={() => void handleRevokeAgencyStaff(s.uid)}
                    >
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAgencyOrg(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(auditOrg)}
        onOpenChange={(open) => {
          if (!open) setAuditOrg(null);
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Audit log — {auditOrg?.name}</DialogTitle>
            <DialogDescription>
              Recent organization events (agency assign/revoke and related actions). Loaded
              once when opened — no live listener.
            </DialogDescription>
          </DialogHeader>
          {auditLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading…
            </div>
          ) : auditEvents.length === 0 ? (
            <p className="text-sm text-muted-foreground py-2">No audit events yet.</p>
          ) : (
            <ul className="space-y-2 max-h-[50vh] overflow-y-auto">
              {auditEvents.map((ev) => (
                <li key={ev.id} className="rounded border p-2 text-sm">
                  <div className="font-medium">{ev.description || ev.action || ev.type}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    {ev.type}
                    {ev.occurredAt ? ` · ${new Date(ev.occurredAt).toLocaleString()}` : ""}
                  </div>
                </li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setAuditOrg(null)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
