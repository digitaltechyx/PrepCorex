import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api-admin-auth";
import { parseDocumentVersionInput } from "@/lib/document-version-utils";
import {
  getWhiteLabelPartnerDocument,
  saveWhiteLabelPartnerDocument,
} from "@/lib/white-label-partner-documents-server";
import { isWhiteLabelPartnerDocumentSlug } from "@/lib/white-label-partner-types";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ slug: string }> };

export async function GET(_request: NextRequest, context: RouteContext) {
  const { slug } = await context.params;
  if (!isWhiteLabelPartnerDocumentSlug(slug)) {
    return NextResponse.json({ error: "Invalid document slug." }, { status: 400 });
  }
  try {
    const result = await getWhiteLabelPartnerDocument(slug);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store, max-age=0" } });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load document" },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest, context: RouteContext) {
  const { slug } = await context.params;
  if (!isWhiteLabelPartnerDocumentSlug(slug)) {
    return NextResponse.json({ error: "Invalid document slug." }, { status: 400 });
  }
  const auth = await requireAdmin(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  try {
    const body = await request.json();
    const title = String(body.title || "").trim();
    const subtitle = body.subtitle != null ? String(body.subtitle) : undefined;
    const sections = Array.isArray(body.sections) ? body.sections : [];
    if (!title) return NextResponse.json({ error: "Title is required." }, { status: 400 });
    if (sections.length === 0) {
      return NextResponse.json({ error: "At least one section is required." }, { status: 400 });
    }
    let version: number;
    try {
      version = parseDocumentVersionInput(String(body.version ?? ""));
    } catch (e) {
      return NextResponse.json(
        { error: e instanceof Error ? e.message : "Invalid version." },
        { status: 400 }
      );
    }
    const document = await saveWhiteLabelPartnerDocument(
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
    return NextResponse.json({ document, configured: true });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to save document" },
      { status: 500 }
    );
  }
}
