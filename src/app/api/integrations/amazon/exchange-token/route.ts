import { NextRequest, NextResponse } from "next/server";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { verifyClientDataIdToken } from "@/lib/client-delegate-server";
import {
  decodeAmazonOAuthState,
  exchangeAmazonAuthorizationCode,
  fetchAmazonSellerProfile,
  getAmazonRedirectUri,
  isAmazonSpApiSandbox,
  refreshAmazonConnectionMarketplaces,
} from "@/lib/amazon-sp-api";
import {
  assertClientStoreConnectionAllowed,
  UsageLimitError,
} from "@/lib/org-usage-limits-server";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let uid: string;
  try {
    const decoded = await verifyClientDataIdToken(token);
    uid = decoded.uid;
    if (!uid) throw new Error("No uid");
  } catch {
    return NextResponse.json({ error: "Invalid or expired token" }, { status: 401 });
  }

  const body = await request.json().catch(() => ({}));
  const code = typeof body.code === "string" ? body.code.trim() : "";
  const stateRaw = typeof body.state === "string" ? body.state.trim() : "";
  const sellingPartnerId =
    typeof body.sellingPartnerId === "string" ? body.sellingPartnerId.trim() : "";
  const addNew = body.addNew === true;

  if (!code) {
    return NextResponse.json({ error: "Missing authorization code" }, { status: 400 });
  }

  const state = decodeAmazonOAuthState(stateRaw);
  if (!state || state.u !== uid) {
    return NextResponse.json(
      { error: "Invalid or expired OAuth state. Start Connect again from Integrations." },
      { status: 400 }
    );
  }

  const cookieNonce = request.cookies.get("amazon_oauth_nonce")?.value;
  if (cookieNonce && cookieNonce !== state.n) {
    return NextResponse.json(
      { error: "OAuth state mismatch. Start Connect again from Integrations." },
      { status: 400 }
    );
  }

  const redirectUri = getAmazonRedirectUri();

  try {
    const tokens = await exchangeAmazonAuthorizationCode({ code, redirectUri });
    const now = new Date();
    const expiresIn = tokens.expires_in || 3600;
    let profile = await fetchAmazonSellerProfile(tokens.access_token);

    const db = adminDb();
    const col = db.collection("users").doc(uid).collection("amazonConnections");
    const snapshot = await col.limit(1).get();

    const shouldAdd = addNew || state.a === 1;
    const connectionRef = shouldAdd
      ? col.doc()
      : !snapshot.empty
        ? snapshot.docs[0]!.ref
        : col.doc();
    const connectionId = connectionRef.id;

    if (profile.marketplaces.length === 0) {
      profile = {
        ...profile,
        marketplaces: await refreshAmazonConnectionMarketplaces({
          uid,
          connectionId,
          accessToken: tokens.access_token,
        }),
      };
    }

    const { fetchOrganizationIdForUserAdmin } = await import("@/lib/organization-tenancy-server");
    const organizationId = await fetchOrganizationIdForUserAdmin(uid);
    const docData = {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      sellingPartnerId: sellingPartnerId || null,
      storeName: profile.storeName,
      businessName: profile.businessName,
      marketplaces: profile.marketplaces,
      organizationId,
      connectedAt: { seconds: Math.floor(now.getTime() / 1000), nanoseconds: 0 },
      expiresAt: {
        seconds: Math.floor(now.getTime() / 1000) + expiresIn,
        nanoseconds: 0,
      },
      environment: isAmazonSpApiSandbox() ? "sandbox" : "production",
      marketplaceRegion: process.env.AMAZON_SP_API_REGION || "NA",
      lastVerifiedAt: { seconds: Math.floor(now.getTime() / 1000), nanoseconds: 0 },
    };

    if (shouldAdd || snapshot.empty) {
      await assertClientStoreConnectionAllowed({ clientUserId: uid });
    }
    await connectionRef.set(docData, { merge: true });

    const res = NextResponse.json({
      ok: true,
      connectionId,
      environment: docData.environment,
      sellingPartnerId: sellingPartnerId || null,
    });
    res.cookies.set("amazon_oauth_nonce", "", { httpOnly: true, path: "/", maxAge: 0 });
    return res;
  } catch (err: unknown) {
    if (err instanceof UsageLimitError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    console.error("[amazon exchange-token]", err);
    return NextResponse.json(
      {
        error: "Failed to exchange code with Amazon",
        detail: err instanceof Error ? err.message : "Token exchange failed",
      },
      { status: 502 }
    );
  }
}
