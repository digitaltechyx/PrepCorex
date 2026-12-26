import { NextRequest, NextResponse } from "next/server";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { isPartnerOrgOperatorDoc } from "@/lib/api-admin-auth";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";
import { assertClientSeatAvailable, UsageLimitError } from "@/lib/org-usage-limits-server";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";

export const dynamic = "force-dynamic";

/** Public check for partner-host client registration. */
export async function GET(request: NextRequest) {
  try {
    const host = readAppHostFromHeaders(request.headers);
    const result = await resolveOrganizationForHost(host);
    if (!result.ok) {
      return NextResponse.json({ allowed: false, error: "Organization unavailable." }, { status: 404 });
    }
    if (result.organization.isMaster) {
      return NextResponse.json({ allowed: true, organizationId: result.organization.id });
    }
    await assertClientSeatAvailable(result.organization.id);
    return NextResponse.json({ allowed: true, organizationId: result.organization.id });
  } catch (e) {
    if (e instanceof UsageLimitError) {
      return NextResponse.json({ allowed: false, error: e.message }, { status: 200 });
    }
    return NextResponse.json(
      { allowed: false, error: e instanceof Error ? e.message : "Client seats unavailable." },
      { status: 500 }
    );
  }
}

/** Signed-in partner operator check before creating a client. */
export async function POST(request: NextRequest) {
  try {
    const header = request.headers.get("authorization") || "";
    if (!header.startsWith("Bearer ")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const decoded = await adminAuth().verifyIdToken(header.slice("Bearer ".length).trim());
    const uid = decoded?.uid;
    if (!uid) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const actorSnap = await adminDb().collection("users").doc(uid).get();
    const actor = actorSnap.exists ? actorSnap.data() || {} : {};
    if (!isPartnerOrgOperatorDoc(actor)) {
      return NextResponse.json({ ok: true });
    }
    const organizationId =
      String(actor.organizationId || "").trim() || MASTER_ORGANIZATION_ID;
    await assertClientSeatAvailable(organizationId);
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof UsageLimitError) {
      return NextResponse.json({ ok: false, error: e.message }, { status: e.status });
    }
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Client seat check failed." },
      { status: 500 }
    );
  }
}
