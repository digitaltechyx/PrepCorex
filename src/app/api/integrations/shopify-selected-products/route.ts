import { NextRequest, NextResponse } from "next/server";
import { adminAuth, adminDb, adminFieldValue } from "@/lib/firebase-admin";
import type { ShopifySelectedVariant } from "@/types";
import { shopifyAdminRestUrl } from "@/lib/shopify-api";
import { getValidShopifyAccessToken } from "@/lib/shopify-access-token";
import { verifyClientDataIdToken } from "@/lib/client-delegate-server";

export const dynamic = "force-dynamic";

type ShopifyVariant = {
  id: number;
  product_id: number;
  title: string;
  sku?: string | null;
  inventory_quantity?: number;
  inventory_item_id?: number;
};

type ShopifyProduct = {
  id: number;
  title: string;
  variants: ShopifyVariant[];
};

/** PUT: Save selected variants — add new products with Shopify qty; keep existing PrepCorex qty; rebuild lookups. No Shopify qty push. */
export async function PUT(request: NextRequest) {
  const authHeader = request.headers.get("authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let uid: string;
  try {
    const decoded = await verifyClientDataIdToken(token);
    uid = decoded.uid;
    if (!uid) throw new Error("No uid");
  } catch {
    return NextResponse.json({ error: "Invalid or expired token" }, { status: 401 });
  }

  const body = await request.json().catch(() => ({}));
  let shop = (body.shop as string)?.trim();
  const raw = body.selectedVariants;
  if (!shop) {
    return NextResponse.json({ error: "Missing shop" }, { status: 400 });
  }
  shop = shop.toLowerCase();
  if (!shop.includes(".myshopify.com")) {
    shop = `${shop}.myshopify.com`;
  }

  const selectedVariants: ShopifySelectedVariant[] = Array.isArray(raw)
    ? raw
        .filter(
          (v: unknown) =>
            v &&
            typeof v === "object" &&
            typeof (v as { variantId?: unknown }).variantId === "string" &&
            typeof (v as { productId?: unknown }).productId === "string" &&
            typeof (v as { title?: unknown }).title === "string"
        )
        .map((v: { variantId: string; productId: string; title: string; sku?: string }) => {
          const item: ShopifySelectedVariant = {
            variantId: v.variantId,
            productId: v.productId,
            title: v.title,
          };
          if (v.sku != null && v.sku !== "") item.sku = v.sku;
          return item;
        })
    : [];

  try {
    const db = adminDb();
    const connSnap = await db
      .collection("users")
      .doc(uid)
      .collection("shopifyConnections")
      .where("shop", "==", shop)
      .limit(1)
      .get();

    if (connSnap.empty) {
      return NextResponse.json({ error: "Store not connected" }, { status: 404 });
    }

    const connDoc = connSnap.docs[0];
    const accessToken = await getValidShopifyAccessToken(connDoc.ref, connDoc.data(), shop);
    await connDoc.ref.update({ selectedVariants });

    const selectedIds = new Set(selectedVariants.map((v) => v.variantId));
    const FieldValue = adminFieldValue();
    const invRef = db.collection("users").doc(uid).collection("inventory");
    const lookupRef = db.collection("shopifyInventoryLookup");
    const productLookupRef = db.collection("shopifyProductLookup");

    if (selectedVariants.length > 0 && accessToken) {
      const productsRes = await fetch(
        `${shopifyAdminRestUrl(shop, "/products.json")}?limit=250`,
        {
          headers: {
            "X-Shopify-Access-Token": accessToken,
            "Content-Type": "application/json",
          },
        }
      );
      const variantQtyMap: Record<
        string,
        { quantity: number; sku: string | null; inventoryItemId: string | null }
      > = {};
      if (productsRes.ok) {
        const data = (await productsRes.json()) as { products?: ShopifyProduct[] };
        for (const p of data.products ?? []) {
          for (const v of p.variants ?? []) {
            variantQtyMap[String(v.id)] = {
              quantity: typeof v.inventory_quantity === "number" ? v.inventory_quantity : 0,
              sku: v.sku ?? null,
              inventoryItemId: v.inventory_item_id != null ? String(v.inventory_item_id) : null,
            };
          }
        }
      }

      const productPathsMap: Record<string, { paths: string[]; lookupIds: string[] }> = {};
      for (const v of selectedVariants) {
        const info = variantQtyMap[v.variantId] ?? {
          quantity: 0,
          sku: null,
          inventoryItemId: null,
        };
        const docId = `shopify_${shop.replace(/\./g, "_")}_${v.variantId}`;
        const inventoryPath = `users/${uid}/inventory/${docId}`;
        const existingSnap = await invRef.doc(docId).get();
        const existing = existingSnap.exists ? existingSnap.data() || {} : null;

        // Selection save is Shopify → PrepCorex only for NEW products.
        // Already-linked products keep PrepCorex qty (ongoing two-way sync is webhook + inventory actions).
        // Never push PrepCorex qty to Shopify from this endpoint.
        const quantity = existing
          ? Math.max(0, Math.floor(Number(existing.quantity) || 0))
          : info.quantity;
        const status = quantity > 0 ? "In Stock" : "Out of Stock";

        const docData: Record<string, unknown> = {
          productName: v.title,
          source: "shopify",
          shopifyVariantId: v.variantId,
          shopifyProductId: v.productId,
          shop,
        };
        if (!existing) {
          docData.quantity = quantity;
          docData.status = status;
          docData.dateAdded = FieldValue.serverTimestamp();
        }
        const inventoryItemId =
          (existing?.shopifyInventoryItemId != null
            ? String(existing.shopifyInventoryItemId)
            : null) || info.inventoryItemId;
        if (inventoryItemId) docData.shopifyInventoryItemId = inventoryItemId;
        if (v.sku != null && v.sku !== "") docData.sku = v.sku;
        else if (existing?.sku) docData.sku = existing.sku;
        else if (info.sku) docData.sku = info.sku;

        await invRef.doc(docId).set(docData, { merge: true });

        if (inventoryItemId) {
          const lookupId = `${shop.replace(/\./g, "_")}_${inventoryItemId}`;
          await lookupRef.doc(lookupId).set(
            {
              userId: uid,
              inventoryPath,
              shop,
              shopifyInventoryItemId: inventoryItemId,
            },
            { merge: true }
          );
          const pid = String(v.productId);
          if (!productPathsMap[pid]) productPathsMap[pid] = { paths: [], lookupIds: [] };
          productPathsMap[pid].paths.push(inventoryPath);
          productPathsMap[pid].lookupIds.push(lookupId);
        }
      }
      for (const [productId, { paths, lookupIds }] of Object.entries(productPathsMap)) {
        const plId = `${shop.replace(/\./g, "_")}_${productId}`;
        await productLookupRef.doc(plId).set({ userId: uid, paths, lookupIds, shop }, { merge: true });
      }
    }

    const toRemove = await invRef.where("source", "==", "shopify").where("shop", "==", shop).get();
    for (const d of toRemove.docs) {
      const data = d.data();
      const vid = data.shopifyVariantId as string | undefined;
      const invItemId = data.shopifyInventoryItemId as string | undefined;
      const productId = data.shopifyProductId as string | undefined;
      if (vid && !selectedIds.has(vid)) {
        await d.ref.delete();
        if (invItemId) {
          const lookupId = `${shop.replace(/\./g, "_")}_${invItemId}`;
          await lookupRef.doc(lookupId).delete();
        }
        if (productId) {
          const plId = `${shop.replace(/\./g, "_")}_${productId}`;
          const plSnap = await productLookupRef.doc(plId).get();
          if (plSnap.exists) {
            const pl = plSnap.data()!;
            const paths = (pl.paths as string[]) || [];
            const lookupIds = (pl.lookupIds as string[]) || [];
            const invPath = `users/${uid}/inventory/${d.id}`;
            const newPaths = paths.filter((p) => p !== invPath);
            const removedLookupId = invItemId ? `${shop.replace(/\./g, "_")}_${invItemId}` : "";
            const newLookupIds = lookupIds.filter((id) => id !== removedLookupId);
            if (newPaths.length === 0) await productLookupRef.doc(plId).delete();
            else
              await productLookupRef
                .doc(plId)
                .set({ paths: newPaths, lookupIds: newLookupIds }, { merge: true });
          }
        }
      }
    }

    return NextResponse.json({
      success: true,
      count: selectedVariants.length,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Server error";
    console.error("[shopify-selected-products PUT]", err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
