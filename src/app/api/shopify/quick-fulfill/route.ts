import { NextRequest, NextResponse } from "next/server";
import type { Firestore } from "firebase-admin/firestore";
import { adminAuth, adminDb } from "@/lib/firebase-admin";
import { shopifyAdminRestUrl } from "@/lib/shopify-api";
import { getShopifyAccessTokenForUserShop } from "@/lib/shopify-access-token";
import { verifyClientDataIdToken } from "@/lib/client-delegate-server";
import {
  canCallerAccessMarketplaceUser,
  canCallerManageMarketplaceOrders,
} from "@/lib/marketplace-user-access";
import {
  executeShopifyQuickFulfill,
  type QuickFulfillLineInput,
  type ShopifyQuickFulfillOrderLineSnapshot,
} from "@/lib/shopify-quick-fulfill";

export const dynamic = "force-dynamic";

/**
 * POST: Quick-fulfill a Shopify order from warehouse inventory.
 * Body: {
 *   userId, shop, orderId, orderName?, orderNumber?,
 *   lines: [{ shopifyLineItemId, inventoryId, quantity, shopifyLineTitle?, shopifyLineSku?, shopifyOrderQty? }],
 *   shopifyOrderLines?: [{ id, title, sku?, quantity }],
 *   tracking_number?, tracking_company?, notify_customer?
 * }
 * Admin / sub_admin only. Warehouse product mapping is optional: unmapped lines
 * still fulfill on Shopify with tracking, and admin can select the product later.
 * Mapped lines deduct warehouse stock (qty may exceed Shopify line qty for
 * packs/samples; multiple warehouse products may share one Shopify line).
 * Creates shipped entry. Idempotent per shop+order.
 */
export async function POST(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let callerUid: string;
  let callerName = "Admin";
  try {
    const decoded = await verifyClientDataIdToken(token);
    callerUid = decoded.uid;
    if (!callerUid) throw new Error("No uid");
    const userDoc = await adminDb().collection("users").doc(callerUid).get();
    const data = userDoc.data();
    if (!(await canCallerManageMarketplaceOrders(callerUid))) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    callerName = String(data?.name || data?.email || "Admin");
  } catch {
    return NextResponse.json({ error: "Invalid or expired token" }, { status: 401 });
  }

  const body = await request.json().catch(() => ({}));
  const userId = String(body.userId || "").trim();
  if (userId && !(await canCallerAccessMarketplaceUser(callerUid, userId))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const shop = String(body.shop || "").trim();
  const orderId = String(body.orderId || "").trim();
  const orderName =
    typeof body.orderName === "string" ? body.orderName.trim() : undefined;
  const shipTo = typeof body.shipTo === "string" ? body.shipTo.trim() : undefined;
  const orderNumber =
    typeof body.orderNumber === "number"
      ? body.orderNumber
      : Number.isFinite(Number(body.orderNumber))
        ? Number(body.orderNumber)
        : undefined;
  const trackingNumber =
    typeof body.tracking_number === "string" ? body.tracking_number.trim() : undefined;
  const trackingCompany =
    typeof body.tracking_company === "string" ? body.tracking_company.trim() : undefined;
  const notifyCustomer = body.notify_customer === true;
  const labelPriceRaw = Number(body.label_price ?? body.labelPrice);
  const labelPrice = Number.isFinite(labelPriceRaw) ? labelPriceRaw : undefined;
  const labelPurchaseId =
    typeof body.label_purchase_id === "string"
      ? body.label_purchase_id.trim()
      : typeof body.labelPurchaseId === "string"
        ? body.labelPurchaseId.trim()
        : undefined;

  const rawLines = Array.isArray(body.lines) ? body.lines : [];
  const lines: QuickFulfillLineInput[] = [];
  for (const line of rawLines as Record<string, unknown>[]) {
    const shopifyLineItemId = String(line.shopifyLineItemId || line.lineItemId || "").trim();
    const shopifyLineTitle =
      typeof line.shopifyLineTitle === "string"
        ? line.shopifyLineTitle.trim()
        : typeof line.title === "string"
          ? line.title.trim()
          : undefined;
    const shopifyLineSku =
      typeof line.shopifyLineSku === "string"
        ? line.shopifyLineSku.trim()
        : typeof line.sku === "string"
          ? line.sku.trim()
          : undefined;
    const shopifyOrderQtyRaw = Number(line.shopifyOrderQty ?? line.orderQty);
    const shopifyOrderQty = Number.isFinite(shopifyOrderQtyRaw)
      ? Math.max(0, Math.floor(shopifyOrderQtyRaw))
      : undefined;
    const nested = Array.isArray(line.warehouseItems)
      ? (line.warehouseItems as Record<string, unknown>[])
      : null;
    if (nested && nested.length > 0) {
      for (const row of nested) {
        const inventoryId = String(row.inventoryId || "").trim();
        const quantity = Math.floor(Number(row.quantity) || 0);
        if (!inventoryId || quantity <= 0) continue;
        lines.push({
          shopifyLineItemId,
          inventoryId,
          quantity,
          shopifyLineTitle,
          shopifyLineSku,
          shopifyOrderQty,
        });
      }
      continue;
    }
    const inventoryId = String(line.inventoryId || "").trim();
    const quantity = Math.floor(Number(line.quantity) || 0);
    if (!inventoryId || quantity <= 0) continue;
    lines.push({
      shopifyLineItemId,
      inventoryId,
      quantity,
      shopifyLineTitle,
      shopifyLineSku,
      shopifyOrderQty,
    });
  }

  const shopifyOrderLines: ShopifyQuickFulfillOrderLineSnapshot[] = [];
  const rawOrderLines = Array.isArray(body.shopifyOrderLines) ? body.shopifyOrderLines : [];
  for (const raw of rawOrderLines as Record<string, unknown>[]) {
    const title = String(raw.title || "").trim();
    if (!title) continue;
    const id = String(raw.id || title).trim() || title;
    const sku =
      raw.sku != null && String(raw.sku).trim() ? String(raw.sku).trim() : null;
    shopifyOrderLines.push({
      id,
      title,
      sku,
      quantity: Math.max(0, Math.floor(Number(raw.quantity) || 0)),
    });
  }

  if (!userId || !shop || !orderId) {
    return NextResponse.json(
      { error: "Missing userId, shop, or orderId" },
      { status: 400 }
    );
  }

  try {
    const db = adminDb();
    const result = await executeShopifyQuickFulfill({
      db,
      ownerUserId: userId,
      shop,
      orderId,
      orderName,
      orderNumber,
      shipTo,
      lines,
      shopifyOrderLines: shopifyOrderLines.length > 0 ? shopifyOrderLines : undefined,
      trackingNumber,
      trackingCompany,
      notifyCustomer,
      fulfilledBy: callerName,
      labelPrice,
      labelPurchaseId,
    });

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
        syncErrors.push(
          err instanceof Error ? err.message : "Shopify inventory sync failed"
        );
      }
    }

    return NextResponse.json({
      success: true,
      shippedId: result.shippedId,
      alreadyProcessed: result.alreadyProcessed,
      warehouseDeducted: result.warehouseDeducted,
      warehouseShortfall: result.warehouseShortfall,
      syncErrors: syncErrors.length ? syncErrors : undefined,
    });
  } catch (err: unknown) {
    console.error("[shopify/quick-fulfill]", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Server error" },
      { status: 500 }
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
