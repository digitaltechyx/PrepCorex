import { NextRequest, NextResponse } from "next/server";
import { parseDocumentVersionInput } from "@/lib/document-version-utils";
import { appendOrganizationAuditEvent } from "@/lib/organization-audit-server";
import { getOrgLegalDocument, saveOrgLegalDocument } from "@/lib/org-legal-documents-server";
import {
  authorizePlatformDocumentWrite,
  resolvePlatformDocumentScope,
} from "@/lib/platform-documents-scope";
import { getPlatformDocument, savePlatformDocument } from "@/lib/platform-documents-server";
import { isPlatformDocumentSlug } from "@/lib/platform-documents-types";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ slug: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const { slug } = await context.params;
  if (!isPlatformDocumentSlug(slug)) {
    return NextResponse.json({ error: "Invalid document slug." }, { status: 400 });
  }

  try {
    const scope = await resolvePlatformDocumentScope(request);
    if (!scope.ok) {
      return NextResponse.json({ error: scope.error }, { status: scope.status });
    }

    if (scope.organizationId) {
      const { document, configured } = await getOrgLegalDocument(scope.organizationId, slug);
      return NextResponse.json(
        { document, configured, organizationId: scope.organizationId },
        { headers: { "Cache-Control": "no-store, max-age=0" } }
      );
    }

    const document = await getPlatformDocument(slug);
    return NextResponse.json(
      { document, configured: true, organizationId: null },
      {
        headers: {
          "Cache-Control": "no-store, max-age=0",
        },
      }
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load document" },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest, context: RouteContext) {
  const { slug } = await context.params;
  if (!isPlatformDocumentSlug(slug)) {
    return NextResponse.json({ error: "Invalid document slug." }, { status: 400 });
  }

  try {
    const body = await request.json();
    const scope = await resolvePlatformDocumentScope(
      request,
      body.organizationId != null ? String(body.organizationId) : null
    );
    if (!scope.ok) {
      return NextResponse.json({ error: scope.error }, { status: scope.status });
    }
    const auth = await authorizePlatformDocumentWrite(request, scope.organizationId);
    if (!auth.ok) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }

    const title = String(body.title || "").trim();
    const subtitle = body.subtitle != null ? String(body.subtitle) : undefined;
    const sections = Array.isArray(body.sections) ? body.sections : [];

    // ── White-label partner documents ──────────────────────────────
    if (scope.organizationId) {
      const pdfRaw =
        body.pdf && typeof body.pdf === "object"
          ? (body.pdf as { storagePath?: string; fileName?: string })
          : null;
      let version: number | undefined;
      if (body.version != null && String(body.version).trim() !== "") {
        try {
          version = parseDocumentVersionInput(String(body.version));
        } catch (e) {
          return NextResponse.json(
            { error: e instanceof Error ? e.message : "Invalid version." },
            { status: 400 }
          );
        }
      }
      if (!pdfRaw && !title) {
        return NextResponse.json({ error: "Title is required." }, { status: 400 });
      }
      if (!pdfRaw && sections.length === 0) {
        return NextResponse.json({ error: "At least one section is required." }, { status: 400 });
      }

      const document = await saveOrgLegalDocument(
        scope.organizationId,
        slug,
        {
          title: title || undefined,
          subtitle,
          version,
          sections: sections.map((s: { title?: string; body?: string }) => ({
            title: String(s.title || ""),
            body: String(s.body || ""),
          })),
          pdf: pdfRaw?.storagePath
            ? { storagePath: String(pdfRaw.storagePath), fileName: pdfRaw.fileName }
            : undefined,
        },
        { uid: auth.uid, name: auth.name }
      );

      await appendOrganizationAuditEvent({
        organizationId: scope.organizationId,
        type: "org_legal_document_updated",
        action: pdfRaw ? "upload_pdf" : "save_editor",
        description: `Published ${slug} v${document.version}${pdfRaw ? " from PDF" : ""}`,
        actorUserId: auth.uid,
        metadata: { slug, version: document.version, source: document.source },
      }).catch(() => undefined);

      return NextResponse.json({ document, configured: true, organizationId: scope.organizationId });
    }

    // ── PrepCorex master documents ─────────────────────────────────
    let version: number;
    try {
      version = parseDocumentVersionInput(String(body.version ?? ""));
    } catch (e) {
      return NextResponse.json(
        { error: e instanceof Error ? e.message : "Invalid version." },
        { status: 400 }
      );
    }

    if (!title) {
      return NextResponse.json({ error: "Title is required." }, { status: 400 });
    }
    if (sections.length === 0) {
      return NextResponse.json({ error: "At least one section is required." }, { status: 400 });
    }

    const document = await savePlatformDocument(
      slug,
      {
        title,
        subtitle,
        version,
        sections: sections.map((s: { title?: string; body?: string }) => ({
          title: String(s.title || ""),
          body: String(s.body || ""),
        })),
      },
      { uid: auth.uid, name: auth.name }
    );

    return NextResponse.json({ document });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to save document" },
      { status: 500 }
    );
  }
}
