import { NextRequest, NextResponse } from "next/server";
import { deleteOrgLegalDocumentVersion } from "@/lib/org-legal-documents-server";
import {
  authorizePlatformDocumentWrite,
  resolvePlatformDocumentScope,
} from "@/lib/platform-documents-scope";
import { deletePlatformDocumentVersion } from "@/lib/platform-documents-server";
import { isPlatformDocumentSlug } from "@/lib/platform-documents-types";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ slug: string; version: string }> };

export async function DELETE(request: NextRequest, context: RouteContext) {
  const { slug, version: versionParam } = await context.params;
  if (!isPlatformDocumentSlug(slug)) {
    return NextResponse.json({ error: "Invalid document slug." }, { status: 400 });
  }

  const scope = await resolvePlatformDocumentScope(request);
  if (!scope.ok) {
    return NextResponse.json({ error: scope.error }, { status: scope.status });
  }
  const auth = await authorizePlatformDocumentWrite(request, scope.organizationId);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const version = Number(versionParam);
  if (!Number.isFinite(version) || version <= 0) {
    return NextResponse.json({ error: "Invalid version number." }, { status: 400 });
  }

  try {
    if (scope.organizationId) {
      await deleteOrgLegalDocumentVersion(scope.organizationId, slug, version);
    } else {
      await deletePlatformDocumentVersion(slug, version);
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to delete archived version." },
      { status: 400 }
    );
  }
}
