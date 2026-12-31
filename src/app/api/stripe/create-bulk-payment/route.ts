import { NextRequest, NextResponse } from "next/server";
import { getStripe } from "@/lib/stripe";
import { adminDb, adminFieldValue } from "@/lib/firebase-admin";

import { assertCanSpendLabelBilling } from "@/lib/label-billing-admin";
import {
  cardSummaryFromPaymentMethodId,
  getOrCreateStripeCustomer,
} from "@/lib/stripe-customer";
import {
  paymentIntentConnectParams,
  resolveConnectChargeContextForUser,
} from "@/lib/stripe-connect-server";
import type { LabelPurchase } from "@/types";
import { normalizeBuyLabelNote } from "@/lib/buy-label-note";
import {
  normalizeBuyLabelPackageOwnerUserId,
  normalizeBuyLabelPackageProducts,
} from "@/lib/buy-label-form-prefill";
import { verifyClientDataBearerToken } from "@/lib/client-delegate-server";
import {
  assertClientBuyLabelPurchaseAllowed,
  UsageLimitError,
} from "@/lib/org-usage-limits-server";

type BulkItem = {
  fromAddress: LabelPurchase["fromAddress"];
  toAddress: LabelPurchase["toAddress"];
  parcel: LabelPurchase["parcel"];
  selectedRate: LabelPurchase["selectedRate"];
  labelNote?: string | null;
  packageProducts?: unknown;
  packageOwnerUserId?: unknown;
};

export async function POST(request: NextRequest) {
  try {
    const decoded = await verifyClientDataBearerToken(request);
    if (!decoded?.uid) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const {
      userId,
      items,
      saveCard = false,
      paymentMethodId = null,
    } = body as {
      userId?: string;
      items?: BulkItem[];
      saveCard?: boolean;
      paymentMethodId?: string | null;
    };

    const uid = String(userId || decoded.uid).trim();
    if (uid !== decoded.uid) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (!uid || !Array.isArray(items) || items.length === 0) {
      return NextResponse.json(
        { error: "Missing required fields: userId and items[]" },
        { status: 400 }
      );
    }

    const totalAmount = items.reduce((sum, item) => {
      const cents = Math.round(Number.parseFloat(item?.selectedRate?.amount || "0") * 100);
      return sum + (Number.isFinite(cents) ? cents : 0);
    }, 0);

    if (totalAmount <= 0) {
      return NextResponse.json(
        { error: "Invalid total amount for bulk checkout" },
        { status: 400 }
      );
    }

    try {
      await assertClientBuyLabelPurchaseAllowed({
        clientUserId: uid,
        additionalCount: items.length,
        additionalAmountCents: totalAmount,
      });
      await assertCanSpendLabelBilling(adminDb(), {
        userId: uid,
        amountCents: totalAmount,
        preferWallet: false,
      });
    } catch (gateErr: unknown) {
      if (gateErr instanceof UsageLimitError) {
        return NextResponse.json({ error: gateErr.message }, { status: gateErr.status });
      }
      const code = (gateErr as { code?: string })?.code;
      const status =
        code === "LIMIT_EXCEEDED" || code === "WRONG_MODE" || code === "WALLET_INSUFFICIENT"
          ? 400
          : 500;
      return NextResponse.json(
        { error: gateErr instanceof Error ? gateErr.message : "Purchase not allowed." },
        { status }
      );
    }

    const firstCurrency = (items[0]?.selectedRate?.currency || "usd").toLowerCase();
    const mixedCurrency = items.some(
      (item) => (item?.selectedRate?.currency || "usd").toLowerCase() !== firstCurrency
    );
    if (mixedCurrency) {
      return NextResponse.json(
        { error: "All cart labels must use the same currency" },
        { status: 400 }
      );
    }

    const connectCtx = await resolveConnectChargeContextForUser(uid, totalAmount);
    if (connectCtx.mode === "blocked") {
      return NextResponse.json(
        { error: connectCtx.reason, code: connectCtx.code },
        { status: 400 }
      );
    }

    const stripe = getStripe();
    const customerId = await getOrCreateStripeCustomer(uid);
    const pmId =
      typeof paymentMethodId === "string" && paymentMethodId.trim()
        ? paymentMethodId.trim()
        : null;
    const shouldSaveCard = Boolean(saveCard) && !pmId;
    const connectParams =
      connectCtx.mode === "connected" ? paymentIntentConnectParams(connectCtx) : null;

    const paymentIntent = await stripe.paymentIntents.create({
      amount: totalAmount,
      currency: firstCurrency,
      customer: customerId,
      ...(pmId ? { payment_method: pmId } : {}),
      ...(shouldSaveCard ? { setup_future_usage: "off_session" as const } : {}),
      metadata: {
        userId: uid,
        bulkCheckout: "true",
        itemCount: String(items.length),
        saveCard: shouldSaveCard ? "true" : "false",
        ...(connectParams?.metadata || {}),
      },
      ...(connectParams?.transfer_data
        ? { transfer_data: connectParams.transfer_data }
        : {}),
      ...(connectParams?.application_fee_amount != null
        ? { application_fee_amount: connectParams.application_fee_amount }
        : {}),
      automatic_payment_methods: {
        enabled: true,
        allow_redirects: "never",
      },
    });

    let cardBrand: string | null = null;
    let cardLast4: string | null = null;
    let stripePaymentMethodId: string | null = pmId;
    if (pmId) {
      try {
        const card = await cardSummaryFromPaymentMethodId(pmId);
        cardBrand = card.cardBrand;
        cardLast4 = card.cardLast4;
        stripePaymentMethodId = card.stripePaymentMethodId || pmId;
      } catch (cardErr) {
        console.warn("Could not resolve saved card for bulk label purchase", cardErr);
      }
    }

    const batchId = `bulk_${Date.now()}`;
    const writes = items.map((item, index) => {
      const labelNote = normalizeBuyLabelNote(item.labelNote);
      const packageProducts = normalizeBuyLabelPackageProducts(item.packageProducts);
      const packageOwnerUserId = normalizeBuyLabelPackageOwnerUserId(item.packageOwnerUserId);
      const purchaseData: Omit<LabelPurchase, "id" | "createdAt"> & {
        bulkBatchId: string;
        bulkBatchIndex: number;
      } = {
        userId: uid,
        purchasedBy: uid,
        fromAddress: item.fromAddress,
        toAddress: item.toAddress,
        parcel: item.parcel,
        selectedRate: item.selectedRate,
        stripePaymentIntentId: paymentIntent.id,
        paymentMethod: "stripe",
        paymentStatus: "pending",
        paymentAmount: Math.round(Number.parseFloat(item.selectedRate.amount) * 100),
        paymentCurrency: firstCurrency,
        status: "payment_pending",
        labelProvider: item.selectedRate.labelProvider || "shippo",
        bulkBatchId: batchId,
        bulkBatchIndex: index,
        ...(labelNote ? { labelNote } : {}),
        ...(packageProducts.length > 0 ? { packageProducts } : {}),
        ...(packageOwnerUserId ? { packageOwnerUserId } : {}),
        ...(stripePaymentMethodId ? { stripePaymentMethodId } : {}),
        ...(cardBrand ? { cardBrand } : {}),
        ...(cardLast4 ? { cardLast4 } : {}),
      };

      return adminDb()
        .collection(`users/${uid}/labelPurchases`)
        .add({
          ...purchaseData,
          createdAt: adminFieldValue().serverTimestamp(),
        });
    });

    await Promise.all(writes);

    return NextResponse.json({
      clientSecret: paymentIntent.client_secret,
      paymentIntentId: paymentIntent.id,
      amount: totalAmount,
      currency: firstCurrency,
      itemCount: items.length,
    });
  } catch (error: any) {
    console.error("Error creating bulk payment intent:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to create bulk payment" },
      { status: 500 }
    );
  }
}
