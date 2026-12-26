import { NextRequest, NextResponse } from "next/server";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";
import { assertAffiliateOnboardingAllowed, UsageLimitError } from "@/lib/org-usage-limits-server";

export const dynamic = "force-dynamic";

/** Public check for partner-host affiliate registration. */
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
    await assertAffiliateOnboardingAllowed(result.organization.id);
    return NextResponse.json({ allowed: true, organizationId: result.organization.id });
  } catch (e) {
    if (e instanceof UsageLimitError) {
      return NextResponse.json({ allowed: false, error: e.message }, { status: 200 });
    }
    return NextResponse.json(
      { allowed: false, error: e instanceof Error ? e.message : "Affiliate onboarding unavailable." },
      { status: 500 }
    );
  }
}
