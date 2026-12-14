import { NextRequest, NextResponse } from "next/server";
import { requireAdminOrSameOrgOperator } from "@/lib/api-admin-auth";
import { adminAuth } from "@/lib/firebase-admin";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ uid: string }> };

/** Platform or same-org partner admin: mark email verified. */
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
    await adminAuth().updateUser(uid.trim(), { emailVerified: true });
    return NextResponse.json({ success: true });
  } catch (e) {
    console.error("[POST /api/admin/users/mark-email-verified]", e);
    return NextResponse.json({ error: "Failed to mark email as verified." }, { status: 500 });
  }
}
