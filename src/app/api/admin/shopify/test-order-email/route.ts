import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/api-admin-auth";
import { friendlySmtpErrorMessage } from "@/lib/smtp-send";
import {
  shopifyOrderAdminNotifyEmail,
  sendShopifyOrderAdminTestEmail,
} from "@/lib/shopify-order-admin-email";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * POST /api/admin/shopify/test-order-email
 * Sends a sample "new Shopify order" email to info@prepservicesfba.com (or SHOPIFY_ORDER_ADMIN_EMAIL).
 */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const { to } = await sendShopifyOrderAdminTestEmail({
      triggeredBy: auth.uid,
    });
    return NextResponse.json({
      ok: true,
      to,
      message: `Test email sent to ${to}`,
    });
  } catch (error) {
    console.error("[admin/shopify/test-order-email]", error);
    return NextResponse.json(
      {
        error: friendlySmtpErrorMessage(error),
        to: shopifyOrderAdminNotifyEmail(),
      },
      { status: 500 }
    );
  }
}
