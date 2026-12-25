import { NextRequest, NextResponse } from "next/server";
import { submitWhiteLabelApplication } from "@/lib/white-label-partner-applications-server";

export const dynamic = "force-dynamic";

function clientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for") || "";
  return forwarded.split(",")[0]?.trim() || request.headers.get("x-real-ip") || "unknown";
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const application = await submitWhiteLabelApplication(
      {
        legalName: String(body.legalName || ""),
        email: String(body.email || ""),
        contactNumber: String(body.contactNumber || ""),
        businessName: String(body.businessName || ""),
        businessAddress: String(body.businessAddress || ""),
        city: String(body.city || ""),
        state: String(body.state || ""),
        zipCode: String(body.zipCode || ""),
        businessTaxId: String(body.businessTaxId || ""),
        country: String(body.country || ""),
        website: String(body.website || ""),
        expectedMonthlyClients: String(body.expectedMonthlyClients || ""),
        requestedDomain: String(body.requestedDomain || ""),
        brandName: String(body.brandName || ""),
        loginEmail: String(body.loginEmail || ""),
        loginPassword: String(body.loginPassword || ""),
        setupNotes: String(body.setupNotes || ""),
        signatureName: String(body.signatureName || ""),
        acceptMsa: Boolean(body.acceptMsa),
        acceptTerms: Boolean(body.acceptTerms),
        acceptPrivacy: Boolean(body.acceptPrivacy),
        authorityConfirmed: Boolean(body.authorityConfirmed),
        honeypot: String(body.companyFax || ""),
      },
      { ip: clientIp(request) }
    );
    return NextResponse.json({ success: true, applicationId: application.id });
  } catch (e) {
    const message = e instanceof Error ? e.message : "Could not submit application.";
    const status = /too many/i.test(message) ? 429 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
