import { NextRequest, NextResponse } from "next/server";
import { FieldValue } from "firebase-admin/firestore";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { adminDb } from "@/lib/firebase-admin";
import { MASTER_ORGANIZATION_ID, ORGANIZATIONS_COLLECTION } from "@/lib/organization-constants";
import { assertPlatformAdminOnly } from "@/lib/organization-access-server";
import {
  clampFeaturesToPack,
  getPartnerOperatorFeaturesForPack,
  packCeilingFieldsForMember,
} from "@/lib/organization-feature-pack";
import { appendOrganizationAuditEvent } from "@/lib/organization-audit-server";
import type { Organization, OrganizationFeaturePack, OrganizationMemberRole, UserFeature } from "@/types";

export const dynamic = "force-dynamic";

/**
 * Re-apply partner-admin features + pack ceiling to existing org_owner / org_admin / org_staff.
 * Platform PrepCorex admin only — use after white-label Phase 1 for accounts created earlier.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const decoded = await verifyBearerToken(request);
    const access = await assertPlatformAdminOnly(decoded?.uid);
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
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
    const org = {
      id: organizationId,
      ...orgSnap.data(),
      isMaster: Boolean(orgSnap.data()?.isMaster),
    } as Organization;

    const snap = await adminDb()
      .collection("users")
      .where("organizationId", "==", organizationId)
      .limit(500)
      .get();

    let updated = 0;
    const operatorRoles = new Set(["org_owner", "org_admin", "org_staff"]);

    for (const doc of snap.docs) {
      const data = doc.data() || {};
      const organizationRole = String(data.organizationRole || "") as OrganizationMemberRole;
      if (!operatorRoles.has(organizationRole)) continue;

      const ceiling = packCeilingFieldsForMember(org, organizationRole);
      const operatorFeatures = getPartnerOperatorFeaturesForPack(org.featurePack);
      const packForClamp: OrganizationFeaturePack = {
        ...(org.featurePack || { allowedFeatures: [], warehouseOpsEnabled: false }),
        allowedFeatures:
          ceiling.organizationAllowedFeatures || org.featurePack?.allowedFeatures || [],
      };
      const features = clampFeaturesToPack(operatorFeatures, packForClamp, {
        isMaster: Boolean(org.isMaster),
      }) as UserFeature[];

      await doc.ref.set(
        {
          features,
          ...ceiling,
          accountActivatedAt: data.accountActivatedAt || FieldValue.serverTimestamp(),
          onboardingProfileCompletedAt:
            data.onboardingProfileCompletedAt || FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      updated += 1;
    }

    await appendOrganizationAuditEvent({
      organizationId,
      type: "org_operators_provisioned",
      action: "provision_operators",
      description: `Re-applied partner-admin features to ${updated} operator(s)`,
      actorUserId: access.uid,
      metadata: { updated },
    });

    return NextResponse.json({ success: true, updated });
  } catch (e) {
    console.error("[POST provision-operators]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to provision operators" },
      { status: 500 }
    );
  }
}
