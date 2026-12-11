/**
 * API Route: Get Google Drive OAuth Authorization URL
 * Platform admin (master Drive) or partner org operator (org Drive).
 */

import { NextRequest, NextResponse } from "next/server";
import { requireFullAdmin, verifyBearerToken } from "@/lib/api-admin-auth";
import { assertCanManageOrganization } from "@/lib/organization-access-server";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { createGoogleDriveOAuthState } from "@/lib/google-drive-oauth-state";

export async function GET(request: NextRequest) {
  try {
    const organizationId =
      String(request.nextUrl.searchParams.get("organizationId") || "").trim() || null;

    let actorUid: string | null = null;

    if (organizationId && organizationId !== MASTER_ORGANIZATION_ID) {
      const decoded = await verifyBearerToken(request);
      const access = await assertCanManageOrganization(decoded?.uid, organizationId);
      if (!access.ok) {
        return NextResponse.json({ error: access.error }, { status: access.status });
      }
      actorUid = access.uid;
    } else {
      const admin = await requireFullAdmin(request);
      if (!admin.ok) {
        return NextResponse.json({ error: admin.error }, { status: admin.status });
      }
      actorUid = admin.uid;
    }

    const clientId = process.env.GOOGLE_CLIENT_ID;
    const redirectUri =
      process.env.GOOGLE_REDIRECT_URI || `${request.nextUrl.origin}/api/drive/callback`;

    if (!clientId) {
      return NextResponse.json(
        { error: "GOOGLE_CLIENT_ID is not configured" },
        { status: 500 }
      );
    }

    const scopes = [
      "https://www.googleapis.com/auth/drive.file",
      "https://www.googleapis.com/auth/drive",
    ].join(" ");

    const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", scopes);
    authUrl.searchParams.set("access_type", "offline");
    authUrl.searchParams.set("prompt", "consent");
    authUrl.searchParams.set("include_granted_scopes", "true");
    authUrl.searchParams.set(
      "state",
      createGoogleDriveOAuthState(actorUid!, organizationId)
    );

    return NextResponse.json({
      authUrl: authUrl.toString(),
    });
  } catch (error: unknown) {
    console.error("Error generating auth URL:", error);
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to generate authorization URL",
      },
      { status: 500 }
    );
  }
}
