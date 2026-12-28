import { NextRequest, NextResponse } from "next/server";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { verifyClientDataIdToken } from "@/lib/client-delegate-server";
import { canCallerAccessMarketplaceUser } from "@/lib/marketplace-user-access";

export type AmazonRouteAuth = {
  callerUid: string;
  isAdmin: boolean;
};

export async function authorizeAmazonUserRoute(
  request: NextRequest,
  userId: string
): Promise<AmazonRouteAuth | NextResponse> {
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const decoded = await verifyClientDataIdToken(token);
    const callerUid = decoded.uid;
    if (!callerUid) throw new Error("No uid");
    const userDoc = await adminDb().collection("users").doc(callerUid).get();
    const data = userDoc.data();
    const role = data?.role as string;
    const roles = data?.roles as string[] | undefined;
    const isAdmin =
      role === "admin" ||
      role === "sub_admin" ||
      (Array.isArray(roles) && (roles.includes("admin") || roles.includes("sub_admin")));
    if (!(await canCallerAccessMarketplaceUser(callerUid, userId))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return { callerUid, isAdmin };
  } catch {
    return NextResponse.json({ error: "Invalid or expired token" }, { status: 401 });
  }
}

export async function requireAdminAmazonRoute(
  request: NextRequest
): Promise<string | NextResponse> {
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const token = authHeader.slice(7).trim();
  if (!token) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const decoded = await adminAuth().verifyIdToken(token);
    if (!decoded.uid) throw new Error("No uid");
    const callerDoc = await adminDb().collection("users").doc(decoded.uid).get();
    const data = callerDoc.data();
    const role = data?.role as string;
    const roles = data?.roles as string[] | undefined;
    const isAdmin =
      role === "admin" ||
      role === "sub_admin" ||
      (Array.isArray(roles) && (roles.includes("admin") || roles.includes("sub_admin")));
    const { isPartnerOrgOperatorDoc } = await import("@/lib/api-admin-auth");
    if (!isAdmin && !isPartnerOrgOperatorDoc(data)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    return decoded.uid;
  } catch {
    return NextResponse.json({ error: "Invalid or expired token" }, { status: 401 });
  }
}
