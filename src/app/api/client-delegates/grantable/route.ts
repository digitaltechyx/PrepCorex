import { NextRequest, NextResponse } from "next/server";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { assertCanManageClientDelegates } from "@/lib/client-delegate-server";
import { grantableClientDelegateFeatures, CLIENT_DELEGATE_FEATURES } from "@/lib/client-delegate";
import { hasFeature } from "@/lib/permissions";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const decoded = await verifyBearerToken(request);
  if (!decoded?.uid) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const ownerUid =
    request.nextUrl.searchParams.get("ownerUid")?.trim() || decoded.uid;
  const access = await assertCanManageClientDelegates(decoded.uid, ownerUid);
  if (!access.ok) {
    return NextResponse.json({ error: access.error }, { status: access.status });
  }
  const grantable = grantableClientDelegateFeatures(access.owner, hasFeature);
  return NextResponse.json({
    ownerUid: access.ownerUid,
    features: CLIENT_DELEGATE_FEATURES.filter((row) => grantable.includes(row.feature)),
  });
}
