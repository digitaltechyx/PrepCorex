import { NextRequest, NextResponse } from "next/server";
import { requireAdminOrPartnerOperator } from "@/lib/api-admin-auth";
import { buildAdminReportComparisonPdf, buildAdminReportPdf } from "@/lib/admin-reports-pdf";
import { buildAdminReport, buildAdminReportComparison } from "@/lib/admin-reports-server";
import type { AdminReportType } from "@/lib/admin-reports-types";
import { parseReportDateRange } from "@/lib/admin-reports-request-utils";
import { reportEndOfDay, reportStartOfDay } from "@/lib/admin-reports-utils";
import { format } from "date-fns";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const auth = await requireAdminOrPartnerOperator(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  // Partner operators only ever see their own organization's clients.
  const partnerOrganizationId = auth.scope === "partner" ? auth.organizationId : null;

  const clientId = request.nextUrl.searchParams.get("clientId")?.trim() || undefined;
  const reportType = (request.nextUrl.searchParams.get("reportType")?.trim() ||
    "overview") as AdminReportType;

  try {
    const { from, to, allTime } = parseReportDateRange(request);
    const scopeSlug = (name: string) => name.replace(/\s+/g, "-");

    if (reportType === "comparison") {
      const compareFrom = request.nextUrl.searchParams.get("compareFrom");
      const compareTo = request.nextUrl.searchParams.get("compareTo");
      if (!from || !to || !compareFrom || !compareTo || allTime) {
        return NextResponse.json(
          { error: "Comparison PDF requires from/to and compareFrom/compareTo date ranges." },
          { status: 400 }
        );
      }
      const comparison = await buildAdminReportComparison({
        callerUid: auth.uid,
        clientId,
        partnerOrganizationId,
        periodA: { from: reportStartOfDay(from), to: reportEndOfDay(to) },
        periodB: { from: reportStartOfDay(new Date(compareFrom)), to: reportEndOfDay(new Date(compareTo)) },
      });
      const pdfBytes = buildAdminReportComparisonPdf(comparison);
      const scope = comparison.scope.allClients
        ? "all-clients"
        : scopeSlug(comparison.scope.clientName || "client");
      const filename = `prepcorex-report_comparison_${scope}_${format(from, "yyyy-MM-dd")}_vs_${format(new Date(compareFrom), "yyyy-MM-dd")}.pdf`;

      return new NextResponse(Buffer.from(pdfBytes), {
        status: 200,
        headers: {
          "Content-Type": "application/pdf",
          "Content-Disposition": `attachment; filename="${filename}"`,
        },
      });
    }

    const summary = await buildAdminReport({
      from,
      to,
      allTime,
      clientId,
      reportType,
      callerUid: auth.uid,
      partnerOrganizationId,
    });
    const pdfBytes = buildAdminReportPdf(summary, reportType);
    const scope = summary.scope.allClients ? "all-clients" : scopeSlug(summary.scope.clientName || "client");
    const filename = allTime
      ? `prepcorex-report_${reportType}_${scope}_all-time.pdf`
      : `prepcorex-report_${reportType}_${scope}_${format(from, "yyyy-MM-dd")}.pdf`;

    return new NextResponse(Buffer.from(pdfBytes), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (e) {
    console.error("[GET /api/admin/reports/export/pdf]", e);
    const detail = e instanceof Error ? e.message : "Unknown error";
    return NextResponse.json({ error: "Failed to export PDF.", detail }, { status: 500 });
  }
}
