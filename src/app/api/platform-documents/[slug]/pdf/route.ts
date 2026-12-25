import { NextRequest, NextResponse } from "next/server";
import {
  generatePlatformDocumentPDF,
  platformDocumentPdfFilename,
} from "@/lib/platform-document-pdf";
import { getOrgLegalDocumentByVersion } from "@/lib/org-legal-documents-server";
import { resolvePlatformDocumentScope } from "@/lib/platform-documents-scope";
import { getPlatformDocument, getPlatformDocumentByVersion } from "@/lib/platform-documents-server";
import { isPlatformDocumentSlug } from "@/lib/platform-documents-types";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ slug: string }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const { slug } = await context.params;
  if (!isPlatformDocumentSlug(slug)) {
    return NextResponse.json({ error: "Invalid document slug." }, { status: 400 });
  }

  const versionParam = request.nextUrl.searchParams.get("version");
  const requestedVersion = versionParam ? Number(versionParam) : null;

  try {
    const scope = await resolvePlatformDocumentScope(request);
    if (!scope.ok) {
      return NextResponse.json({ error: scope.error }, { status: scope.status });
    }

    let document;
    if (scope.organizationId) {
      const result = await getOrgLegalDocumentByVersion(
        scope.organizationId,
        slug,
        requestedVersion && Number.isFinite(requestedVersion) ? requestedVersion : null
      );
      if (!result.configured) {
        return NextResponse.json(
          { error: "This document has not been published yet." },
          { status: 404 }
        );
      }
      document = result.document;
      // Partner published an uploaded PDF — serve that file as-is.
      if (document.source === "pdf" && document.pdfUrl) {
        // `mode=url` lets authenticated in-app previews avoid a cross-origin redirect.
        if (request.nextUrl.searchParams.get("mode") === "url") {
          return NextResponse.json({ url: document.pdfUrl });
        }
        // `mode=bytes` returns the uploaded file so a signed copy can append the acceptance page.
        if (request.nextUrl.searchParams.get("mode") === "bytes") {
          const fileRes = await fetch(document.pdfUrl);
          if (!fileRes.ok) {
            return NextResponse.json({ error: "Could not load the uploaded PDF." }, { status: 502 });
          }
          const buffer = Buffer.from(await fileRes.arrayBuffer());
          return new NextResponse(new Uint8Array(buffer), {
            status: 200,
            headers: {
              "Content-Type": "application/pdf",
              "Content-Disposition": `inline; filename="${document.pdfFileName || "agreement.pdf"}"`,
              "Cache-Control": "no-store",
            },
          });
        }
        return NextResponse.redirect(document.pdfUrl, 307);
      }
    } else {
      document =
        requestedVersion && Number.isFinite(requestedVersion)
          ? await getPlatformDocumentByVersion(slug, requestedVersion)
          : await getPlatformDocument(slug);
    }

    const blob = await generatePlatformDocumentPDF(document);
    const buffer = Buffer.from(await blob.arrayBuffer());
    const filename = platformDocumentPdfFilename(document);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${filename}"`,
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
