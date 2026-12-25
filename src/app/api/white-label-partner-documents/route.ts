import { NextResponse } from "next/server";
import { listWhiteLabelPartnerDocuments } from "@/lib/white-label-partner-documents-server";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const rows = await listWhiteLabelPartnerDocuments();
    return NextResponse.json(
      {
        documents: rows.map(({ document, configured }) => ({
          slug: document.slug,
          title: document.title,
          subtitle: document.subtitle,
          version: document.version,
          updatedAt: document.updatedAt,
          configured,
          sections: document.sections,
        })),
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to load partner documents" },
      { status: 500 }
    );
  }
}
