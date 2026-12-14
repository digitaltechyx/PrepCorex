import { NextRequest, NextResponse } from "next/server";
import { verifyBearerToken } from "@/lib/api-admin-auth";
import { MASTER_ORGANIZATION_ID } from "@/lib/organization-constants";
import { assertCanManageOrganization } from "@/lib/organization-access-server";
import { uploadOrganizationBrandingAsset } from "@/lib/organization-assets-server";
import {
  type OrgBrandingAssetKind,
  validateBrandingAssetFile,
} from "@/lib/organization-branding";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Upload partner logo / favicon to Firebase Storage (organizations/{orgId}/branding/…).
 * Does not change the org doc — the UI puts the returned URL in the branding form and saves.
 * Limits: logo 2 MB, favicon 512 KB (well under Vercel's 4.5 MB request cap).
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ orgId: string }> }
) {
  try {
    const decoded = await verifyBearerToken(request);
    const { orgId } = await context.params;
    const organizationId = String(orgId || "").trim();
    const access = await assertCanManageOrganization(decoded?.uid, organizationId);
    if (!access.ok) {
      return NextResponse.json({ error: access.error }, { status: access.status });
    }
    if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
      return NextResponse.json({ error: "Invalid organization." }, { status: 400 });
    }

    const form = await request.formData().catch(() => null);
    if (!form) {
      return NextResponse.json({ error: "Expected multipart form data." }, { status: 400 });
    }
    const kindRaw = String(form.get("kind") || "").trim();
    if (kindRaw !== "logo" && kindRaw !== "favicon") {
      return NextResponse.json({ error: "kind must be logo or favicon." }, { status: 400 });
    }
    const kind = kindRaw as OrgBrandingAssetKind;
    const file = form.get("file");
    if (!file || typeof file === "string") {
      return NextResponse.json({ error: "file is required." }, { status: 400 });
    }

    const blob = file as File;
    const validation = validateBrandingAssetFile(kind, {
      size: blob.size,
      type: blob.type,
      name: blob.name,
    });
    if (validation) {
      return NextResponse.json({ error: validation }, { status: 400 });
    }

    const buffer = Buffer.from(await blob.arrayBuffer());
    const uploaded = await uploadOrganizationBrandingAsset({
      organizationId,
      kind,
      buffer,
      contentType: blob.type || "application/octet-stream",
      fileName: blob.name || kind,
    });

    return NextResponse.json({ success: true, kind, ...uploaded });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Upload failed" },
      { status: 500 }
    );
  }
}
