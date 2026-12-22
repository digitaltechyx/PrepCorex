import { NextRequest, NextResponse } from "next/server";
import type { Firestore } from "firebase-admin/firestore";
import { adminDb } from "@/lib/firebase-admin";
import { assertCanManageClientUser } from "@/lib/partner-client-auth";
import { correctShippedLineAfterDispatch } from "@/lib/admin-shipped-line-correct";
import { deductWarehouseStockForQuickFulfill } from "@/lib/warehouse-quick-fulfill-deduct";
import { getShopifyAccessTokenForUserShop } from "@/lib/shopify-access-token";
import { shopifyAdminRestUrl } from "@/lib/shopify-api";

export const dynamic = "force-dynamic";

/**
 * POST: Admin correction of a shipped outbound line after dispatch.
 * Body: { userId, shippedId, lineIndex, newInventoryId?, newQuantity?, removeLine?, reason? }
 * Adjusts client inventory and shipped (and linked request) metadata.
 * A quantity change logs only the difference. Removing a line restores those units.
 * Does not change carrier tracking / marketplace fulfillment.
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const userId = String(body.userId || "").trim();
  const shippedId = String(body.shippedId || "").trim();
  const newInventoryId = String(body.newInventoryId || body.inventoryId || "").trim() || null;
  const reason = String(body.reason || "").trim() || null;
  const lineIndex = Math.floor(Number(body.lineIndex ?? 0));
  const removeLine = body.removeLine === true;
  const newQuantityRaw = body.newQuantity ?? body.shippedQty ?? null;
  const newQuantity =
    removeLine || newQuantityRaw == null || newQuantityRaw === ""
      ? null
      : Math.floor(Number(newQuantityRaw));

  if (!userId || !shippedId) {
    return NextResponse.json({ error: "userId and shippedId are required." }, { status: 400 });
  }
  if (!removeLine && !newInventoryId && (newQuantity == null || !Number.isFinite(newQuantity))) {
    return NextResponse.json(
      { error: "Provide newInventoryId and/or newQuantity, or set removeLine." },
      { status: 400 }
    );
  }

  const auth = await assertCanManageClientUser(request, userId);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  // Clients correcting their own shipped history is not allowed — admin/partner only.
  if (auth.scope === "self") {
    return NextResponse.json({ error: "Admin only" }, { status: 403 });
  }

  try {
    const db = adminDb();
    const result = await correctShippedLineAfterDispatch({
      db,
      ownerUserId: userId,
      shippedId,
      lineIndex,
      newInventoryId: removeLine ? null : newInventoryId,
      newQuantity,
      removeLine,
      actorUid: auth.uid,
      actorName: auth.name || null,
      reason,
    });

    if (result.attached && result.newInventoryId && result.newQuantity > 0) {
      try {
        const invSnap = await db
          .collection("users")
          .doc(userId)
          .collection("inventory")
          .doc(result.newInventoryId)
          .get();
        const inv = invSnap.data() || {};
        await deductWarehouseStockForQuickFulfill({
          db,
          clientUserId: userId,
          sku: inv.sku != null ? String(inv.sku) : null,
          productName: inv.productName != null ? String(inv.productName) : null,
          quantity: result.newQuantity,
          operatorId: auth.name || auth.uid,
        });
      } catch (err) {
        console.warn("[admin/shipped/correct-line] warehouse deduct after select failed", err);
      }
    }

    const syncErrors: string[] = [];
    for (const hint of result.shopifySyncHints) {
      try {
        await syncShopifyAbsoluteQty({
          db,
          userId,
          shop: hint.shop,
          shopifyVariantId: hint.shopifyVariantId,
          shopifyInventoryItemId: hint.shopifyInventoryItemId,
          newQuantity: hint.newQuantity,
        });
      } catch (err) {
        syncErrors.push(err instanceof Error ? err.message : "Shopify inventory sync failed");
      }
    }

    return NextResponse.json({
      ok: true,
      ...result,
      syncErrors: syncErrors.length ? syncErrors : undefined,
    });
  } catch (err: unknown) {
    console.error("[admin/shipped/correct-line]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not correct shipped line." },
      { status: 400 }
    );
  }
}

async function syncShopifyAbsoluteQty(input: {
  db: Firestore;
  userId: string;
  shop: string;
  shopifyVariantId: string;
  shopifyInventoryItemId?: string;
  newQuantity: number;
}) {
  let shopNorm = input.shop.toLowerCase();
  if (!shopNorm.includes(".myshopify.com")) {
    shopNorm = `${shopNorm}.myshopify.com`;
  }
  const accessToken = await getShopifyAccessTokenForUserShop(input.db, input.userId, shopNorm);

  let inventoryItemId = input.shopifyInventoryItemId;
  if (!inventoryItemId) {
    const variantRes = await fetch(
      shopifyAdminRestUrl(shopNorm, `/variants/${input.shopifyVariantId}.json`),
      {
        headers: {
          "X-Shopify-Access-Token": accessToken,
          "Content-Type": "application/json",
        },
      }
    );
    if (!variantRes.ok) throw new Error("Could not get variant from Shopify");
    const variantData = (await variantRes.json()) as {
      variant?: { inventory_item_id?: number };
    };
    inventoryItemId =
      variantData.variant?.inventory_item_id != null
        ? String(variantData.variant.inventory_item_id)
        : undefined;
  }
  if (!inventoryItemId) throw new Error("Variant has no inventory item");

  const locRes = await fetch(`${shopifyAdminRestUrl(shopNorm, "/locations.json")}?limit=250`, {
    headers: {
      "X-Shopify-Access-Token": accessToken,
      "Content-Type": "application/json",
    },
  });
  if (!locRes.ok) throw new Error(`Could not get Shopify locations (${locRes.status})`);
  const locData = (await locRes.json()) as { locations?: { id: number }[] };
  const locations = locData.locations ?? [];
  if (locations.length === 0) throw new Error("No location on store");

  const headers = {
    "X-Shopify-Access-Token": accessToken,
    "Content-Type": "application/json",
  };
  for (let i = 0; i < locations.length; i++) {
    const available = i === 0 ? Math.max(0, Math.floor(input.newQuantity)) : 0;
    const setRes = await fetch(shopifyAdminRestUrl(shopNorm, "/inventory_levels/set.json"), {
      method: "POST",
      headers,
      body: JSON.stringify({
        location_id: locations[i].id,
        inventory_item_id: Number(inventoryItemId),
        available,
      }),
    });
    if (!setRes.ok) {
      const text = await setRes.text();
      throw new Error(`Shopify inventory set failed (${setRes.status}): ${text.slice(0, 160)}`);
    }
  }
}
