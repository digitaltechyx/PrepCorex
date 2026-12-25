import { NextRequest, NextResponse } from "next/server";
import {
  generatePlatformDocumentPDF,
  platformDocumentPdfFilename,
} from "@/lib/platform-document-pdf";
import { getWhiteLabelPartnerDocument } from "@/lib/white-label-partner-documents-server";
import { isWhiteLabelPartnerDocumentSlug } from "@/lib/white-label-partner-types";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ slug: string }> };

export async function GET(_request: NextRequest, context: RouteContext) {
  const { slug } = await context.params;
  if (!isWhiteLabelPartnerDocumentSlug(slug)) {
    return NextResponse.json({ error: "Invalid document slug." }, { status: 400 });
  }
  try {
    const { document } = await getWhiteLabelPartnerDocument(slug);
    const blob = await generatePlatformDocumentPDF(document);
    const buffer = Buffer.from(await blob.arrayBuffer());
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${platformDocumentPdfFilename(document)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to generate PDF" },
      { status: 500 }
    );
  }
}
