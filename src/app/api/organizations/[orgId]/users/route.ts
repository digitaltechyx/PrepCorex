import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import {
  MASTER_ORGANIZATION_ID,
  ORGANIZATIONS_COLLECTION,
} from "@/lib/organization-constants";
import { appendOrganizationAuditEvent } from "@/lib/organization-audit-server";
import {
  clampFeaturesToPack,
  getPartnerOperatorFeaturesForPack,
  packCeilingFieldsForMember,
} from "@/lib/organization-feature-pack";
import { getDefaultFeaturesForRole } from "@/lib/permissions";
import { DEFAULT_PRICING_PROFILE_ID } from "@/lib/pricing-profiles";
import { buildUserUniqueFieldKeys } from "@/lib/user-unique-fields";
import { claimUserFieldUniques } from "@/lib/user-uniqueness-server";
import type { Organization, OrganizationFeaturePack, OrganizationMemberRole, UserFeature } from "@/types";

export const dynamic = "force-dynamic";

const CLIENT_ID_MIN = 10000;
const CLIENT_ID_MAX = 99999;

async function assertPlatformAdmin(uid: string): Promise<boolean> {
  const snap = await adminDb().collection("users").doc(uid).get();
  const data = snap.data() || {};
  const role = String(data.role || "").toLowerCase();
  const roles = Array.isArray(data.roles)
    ? data.roles.map((r: unknown) => String(r).toLowerCase())
    : [];
  return role === "admin" || roles.includes("admin");
}

function parseOrgRole(raw: unknown): OrganizationMemberRole {
  const v = String(raw || "").trim();
  if (v === "org_owner" || v === "org_admin" || v === "org_staff" || v === "org_client") {
    return v;
  }
  return "org_owner";
}

async function generateClientIdAdmin(): Promise<string> {
  return adminDb().runTransaction(async (tx) => {
    const ref = adminDb().collection("system").doc("clientIdCounter");
    const snap = await tx.get(ref);
    const last = snap.exists ? Number(snap.data()?.lastUsed ?? CLIENT_ID_MIN - 1) : CLIENT_ID_MIN - 1;
    const next = (Number.isFinite(last) ? last : CLIENT_ID_MIN - 1) + 1;
    if (next > CLIENT_ID_MAX) throw new Error("Client ID range exhausted");
    tx.set(ref, { lastUsed: next }, { merge: true });
    return String(next);
  });
}

async function findDefaultWarehouseIdAdmin(
  organizationId: string,
  warehouseOpsEnabled: boolean
): Promise<string | null> {
  if (!warehouseOpsEnabled) return null;
  try {
    const snap = await adminDb()
      .collection("locations")
      .where("organizationId", "==", organizationId)
      .limit(200)
      .get();
    const rows = snap.docs.map((d) => {
      const data = d.data() || {};
      return {
        id: d.id,
        name: String(data.name ?? ""),
        active: data.active !== false,
        isDefaultInbound: data.isDefaultInbound === true,
      };
    });
    const active = rows.filter((r) => r.active);
    const flagged = active.find((r) => r.isDefaultInbound);
    if (flagged) return flagged.id;
    return active[0]?.id || null;
  } catch {
    return null;
  }
}

/**
 * Create a new Firebase Auth user + profile already assigned to this organization.
 * Uses Admin SDK so the signed-in platform admin is not switched to the new account.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const decoded = await verifyBearerToken(request);
    if (!decoded?.uid || !(await assertPlatformAdmin(decoded.uid))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { orgId } = await context.params;
    const organizationId = String(orgId || "").trim();
    if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
      return NextResponse.json({ error: "Invalid organization." }, { status: 400 });
    }

    const orgSnap = await adminDb()
      .collection(ORGANIZATIONS_COLLECTION)
      .doc(organizationId)
      .get();
    if (!orgSnap.exists) {
      return NextResponse.json({ error: "Organization not found." }, { status: 404 });
    }
    const orgData = orgSnap.data() || {};
    const org = {
      id: organizationId,
      ...orgData,
      isMaster: Boolean(orgData.isMaster),
    } as Organization;

    const body = await request.json().catch(() => ({}));
    const name = String(body.name || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const phone = String(body.phone || "").trim();
    const companyName =
      String(body.companyName || "").trim() || String(org.name || "").trim() || "Partner";
    const organizationRole = parseOrgRole(body.organizationRole);

    if (!name) {
      return NextResponse.json({ error: "Name is required." }, { status: 400 });
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: "Valid email is required." }, { status: 400 });
    }
    if (password.length < 6) {
      return NextResponse.json(
        { error: "Password must be at least 6 characters." },
        { status: 400 }
      );
    }

    const isOperator =
      organizationRole === "org_owner" ||
      organizationRole === "org_admin" ||
      organizationRole === "org_staff";

    if (!isOperator) {
      try {
        const { assertClientSeatAvailable } = await import("@/lib/org-usage-limits-server");
        await assertClientSeatAvailable(organizationId);
      } catch (e) {
        const { UsageLimitError } = await import("@/lib/org-usage-limits-server");
        if (e instanceof UsageLimitError) {
          return NextResponse.json({ error: e.message }, { status: e.status });
        }
        throw e;
      }
    }

    let authUser;
    try {
      authUser = await adminAuth().createUser({
        email,
        password,
        displayName: name,
        emailVerified: true,
      });
    } catch (e: unknown) {
      const code =
        e && typeof e === "object" && "code" in e
          ? String((e as { code?: string }).code || "")
          : "";
      if (code === "auth/email-already-exists") {
        return NextResponse.json(
          { error: "An account with this email already exists." },
          { status: 409 }
        );
      }
      if (code === "auth/invalid-password" || code === "auth/weak-password") {
        return NextResponse.json({ error: "Password is too weak." }, { status: 400 });
      }
      throw e;
    }

    const ceiling = packCeilingFieldsForMember(org, organizationRole);
    const operatorFeatures = isOperator
      ? getPartnerOperatorFeaturesForPack(org.featurePack)
      : [];
    const defaultFeatures = isOperator
      ? operatorFeatures
      : getDefaultFeaturesForRole("user");
    const packForClamp: OrganizationFeaturePack = {
      ...(org.featurePack || { allowedFeatures: [], warehouseOpsEnabled: false }),
      allowedFeatures: ceiling.organizationAllowedFeatures || org.featurePack?.allowedFeatures || [],
    };
    const features = clampFeaturesToPack(defaultFeatures, packForClamp, {
      isMaster: Boolean(org.isMaster),
    }) as UserFeature[];

    const ein = String(body.ein || "").trim() || "N/A";
    const uniqueKeys = buildUserUniqueFieldKeys({
      companyName,
      ein,
      phone: phone || "N/A",
    });

    const defaultWarehouseId = await findDefaultWarehouseIdAdmin(
      organizationId,
      Boolean(org.featurePack?.warehouseOpsEnabled)
    );
    const clientId = await generateClientIdAdmin();

    const profile: Record<string, unknown> = {
      uid: authUser.uid,
      name,
      email,
      phone: phone || null,
      password,
      companyName,
      ein,
      ...uniqueKeys,
      address: String(body.address || "").trim() || null,
      city: String(body.city || "").trim() || null,
      state: String(body.state || "").trim() || null,
      country: String(body.country || "").trim() || "USA",
      zipCode: String(body.zipCode || "").trim() || null,
      // Never grant global admin/sub_admin to partner accounts.
      role: "user",
      roles: ["user"],
      features,
      status: "approved",
      emailVerificationRequired: false,
      pricingProfileId: DEFAULT_PRICING_PROFILE_ID,
      organizationId,
      organizationRole,
      ...ceiling,
      clientId,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      createdBy: decoded.uid,
    };
    // Partner operators are admin-provisioned — skip client MSA / services wizard.
    if (isOperator) {
      profile.accountActivatedAt = FieldValue.serverTimestamp();
      profile.onboardingProfileCompletedAt = FieldValue.serverTimestamp();
    }
    if (defaultWarehouseId) {
      profile.locations = [defaultWarehouseId];
    }

    await adminDb().collection("users").doc(authUser.uid).set(profile);

    try {
      await claimUserFieldUniques(authUser.uid, {
        companyName,
        ein,
        phone: phone || null,
      });
    } catch {
      // Non-blocking; registry can be reconciled later
    }

    const orgPatch: Record<string, unknown> = {
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (!String(orgData.ownerUserId || "").trim()) {
      orgPatch.ownerUserId = authUser.uid;
    }
    if (!String(orgData.ownerEmail || "").trim()) {
      orgPatch.ownerEmail = email;
    }
    await adminDb()
      .collection(ORGANIZATIONS_COLLECTION)
      .doc(organizationId)
      .set(orgPatch, { merge: true });

    await appendOrganizationAuditEvent({
      organizationId,
      type: "org_user_linked",
      action: "create_partner_user",
      description: `Created partner user ${email} (${organizationRole})`,
      actorUserId: decoded.uid,
      targetUserId: authUser.uid,
      metadata: { email, organizationRole },
    });

    return NextResponse.json({
      success: true,
      user: {
        uid: authUser.uid,
        email,
        name,
        organizationId,
        organizationRole,
        clientId,
      },
    });
  } catch (e) {
    console.error("[POST /api/organizations/.../users]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to create partner user" },
      { status: 500 }
    );
  }
}
