import { NextRequest, NextResponse } from "next/server";
import { listOrgLegalDocumentSummaries } from "@/lib/org-legal-documents-server";
import { resolvePlatformDocumentScope } from "@/lib/platform-documents-scope";
import { listPlatformDocumentSummaries } from "@/lib/platform-documents-server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const scope = await resolvePlatformDocumentScope(request);
    if (!scope.ok) {
      return NextResponse.json({ error: scope.error }, { status: scope.status });
    }
    const documents = scope.organizationId
      ? await listOrgLegalDocumentSummaries(scope.organizationId)
      : await listPlatformDocumentSummaries();
    return NextResponse.json({ documents, organizationId: scope.organizationId });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load documents" },
      { status: 500 }
    );
  }
}
