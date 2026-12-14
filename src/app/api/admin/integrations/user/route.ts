import { NextRequest, NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireAdminOrPartnerOperator } from "@/lib/api-admin-auth";

export const dynamic = "force-dynamic";

/**
 * GET: Shopify + eBay connections for target user. Query: targetUid
 * Platform admin/sub_admin → any user. Partner operators → same-organization users only.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdminOrPartnerOperator(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  const targetUid = request.nextUrl.searchParams.get("targetUid")?.trim();
  if (!targetUid) {
    return NextResponse.json({ error: "Missing targetUid" }, { status: 400 });
  }

  try {
    const db = adminDb();

    if (auth.scope === "partner" && targetUid !== auth.uid) {
      // Check org membership before reading any connection data.
      const targetDoc = await db.collection("users").doc(targetUid).get();
      const targetOrg = String(targetDoc.data()?.organizationId || "").trim();
      if (!targetDoc.exists || !targetOrg || targetOrg !== auth.organizationId) {
        return NextResponse.json(
          { error: "This client is not in your organization." },
          { status: 403 }
        );
      }
    }

    const [shopifySnap, ebaySnap, userSnap] = await Promise.all([
      db.collection("users").doc(targetUid).collection("shopifyConnections").get(),
      db.collection("users").doc(targetUid).collection("ebayConnections").get(),
      db.collection("users").doc(targetUid).get(),
    ]);

    const profile = userSnap.exists ? (userSnap.data() as Record<string, unknown>) : {};
    const shopify = shopifySnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        shop: data.shop,
        shopName: data.shopName ?? data.shop?.replace?.(".myshopify.com", "") ?? "",
        connectedAt: data.connectedAt,
        selectedVariants: data.selectedVariants ?? [],
      };
    });
    const ebay = ebaySnap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        connectedAt: data.connectedAt,
        environment: data.environment ?? "sandbox",
        selectedOfferIds: Array.isArray(data.selectedOfferIds) ? data.selectedOfferIds : [],
        selectedListingIds: Array.isArray(data.selectedListingIds) ? data.selectedListingIds : [],
        selectedListings: Array.isArray(data.selectedListings) ? data.selectedListings : [],
      };
    });

    return NextResponse.json({
      targetUid,
      profile: {
        email: String(profile.email ?? profile.userEmail ?? ""),
        displayName: String(
          profile.displayName ?? profile.name ?? profile.fullName ?? profile.email ?? "User"
        ),
        clientId: String(profile.clientId ?? ""),
      },
      shopify,
      ebay,
    });
  } catch (err: unknown) {
    console.error("[admin/integrations/user GET]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
    );
  }
}
