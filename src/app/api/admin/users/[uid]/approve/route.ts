import { NextRequest, NextResponse } from "next/server";
import { requireAdminOrSameOrgOperator } from "@/lib/api-admin-auth";
import { approveUserAccount } from "@/lib/approve-user-account";
import { getAuditRequestMeta } from "@/lib/user-audit-request-meta";
import { readAppHostFromHeaders } from "@/lib/organization-resolve-server";
import { requestOriginFromHost } from "@/lib/auth-action-link";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ uid: string }> };

export async function POST(request: NextRequest, context: RouteContext) {
  const { uid } = await context.params;
  if (!uid?.trim()) {
    return NextResponse.json({ error: "User id is required." }, { status: 400 });
  }

  const auth = await requireAdminOrSameOrgOperator(request, uid.trim());
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const host = readAppHostFromHeaders(request.headers);
    const origin = requestOriginFromHost(request, host || "prepcorex.com");
    const result = await approveUserAccount(uid.trim(), {
      meta: getAuditRequestMeta(request),
      performedByUid: auth.uid,
      loginUrl: `${origin}/login`,
      appHost: host,
    });
    return NextResponse.json({
      success: true,
      emailSent: result.emailSent,
      emailError: result.emailError ?? null,
    });
  } catch (e) {
    const { UsageLimitError } = await import("@/lib/org-usage-limits-server");
    if (e instanceof UsageLimitError) {
      return NextResponse.json({ error: e.message }, { status: e.status });
    }
    console.error("[POST /api/admin/users/approve]", e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to approve user." },
      { status: 500 }
    );
  }
}
