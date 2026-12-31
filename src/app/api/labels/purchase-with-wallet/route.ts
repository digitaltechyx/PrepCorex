import { NextRequest, NextResponse } from "next/server";
import { adminDb, adminFieldValue } from "@/lib/firebase-admin";

import {
  applyLabelBillingSpend,
  creditLabelWalletRefund,
  ensureLabelBillingPeriodRolled,
  isLabelBillingExemptUser,
} from "@/lib/label-billing-admin";
import { assertAllowlistedBuyLabelRate } from "@/lib/buy-label-rate-display";
import {
  buildShipBestCustomNo,
  purchaseLabelFromShipBest,
} from "@/lib/shipbest-purchase";
import { verifyClientDataBearerToken } from "@/lib/client-delegate-server";
import {
  assertClientBuyLabelPurchaseAllowed,
  UsageLimitError,
} from "@/lib/org-usage-limits-server";
import {
  normalizeBuyLabelNote,
  shipbestRemarkFromLabelNote,
  shippoExtraFromLabelNote,
} from "@/lib/buy-label-note";
import {
  normalizeBuyLabelPackageOwnerUserId,
  normalizeBuyLabelPackageProducts,
} from "@/lib/buy-label-form-prefill";
const SHIPPO_API_BASE = "https://api.goshippo.com";

async function purchaseLabelFromShippo({
  rateId,
  labelPurchaseId,
  userId,
  labelNote,
}: {
  rateId: string;
  labelPurchaseId: string;
  userId: string;
  labelNote?: string | null;
}) {
  if (!process.env.SHIPPO_API_KEY) {
    throw new Error("Shippo API key not configured");
  }

  const noteMeta = shippoExtraFromLabelNote(labelNote || "");
  const transactionResponse = await fetch(`${SHIPPO_API_BASE}/transactions/`, {
    method: "POST",
    headers: {
      Authorization: `ShippoToken ${process.env.SHIPPO_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      rate: rateId,
      async: false,
      ...(noteMeta.metadata ? { metadata: noteMeta.metadata } : {}),
    }),
  });

  const labelPurchaseRef = adminDb()
    .collection(`users/${userId}/labelPurchases`)
    .doc(labelPurchaseId);

  if (!transactionResponse.ok) {
    const errorData = await transactionResponse.json().catch(() => ({}));
    await labelPurchaseRef.update({
      status: "label_failed",
      errorMessage:
        (errorData as { detail?: string; message?: string }).detail ||
        (errorData as { message?: string }).message ||
        "Failed to purchase label",
    });
    throw new Error("Failed to purchase label from Shippo");
  }

  const transaction = await transactionResponse.json();
  await labelPurchaseRef.update({
    status: "label_purchased",
    shippoTransactionId: transaction.object_id,
    trackingNumber: transaction.tracking_number || null,
    labelUrl: transaction.label_url || null,
    labelPurchasedAt: adminFieldValue().serverTimestamp(),
  });
}

export async function POST(request: NextRequest) {
  try {
    const decoded = await verifyClientDataBearerToken(request);
    if (!decoded?.uid) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const {
      fromAddress,
      toAddress,
      parcel,
      selectedRate,
      shippedItemId,
    } = body;
    const labelNote = normalizeBuyLabelNote(body.labelNote ?? body.note ?? body.reference);
    const packageProducts = normalizeBuyLabelPackageProducts(body.packageProducts);
    const packageOwnerUserId = normalizeBuyLabelPackageOwnerUserId(body.packageOwnerUserId);

    const userId = decoded.uid;
    if (!fromAddress || !toAddress || !parcel || !selectedRate) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    if (await isLabelBillingExemptUser(adminDb(), userId)) {
      return NextResponse.json(
        { error: "Admin accounts pay by card and are not limited by wallet or trial caps." },
        { status: 400 }
      );
    }

    const amount = Math.round(Number.parseFloat(String(selectedRate.amount || "0")) * 100);
    if (!Number.isFinite(amount) || amount < 1) {
      return NextResponse.json({ error: "Invalid rate amount" }, { status: 400 });
    }

    await ensureLabelBillingPeriodRolled(adminDb(), userId);
    await assertClientBuyLabelPurchaseAllowed({
      clientUserId: userId,
      additionalCount: 1,
      additionalAmountCents: amount,
    });

    const docRef = await adminDb().collection(`users/${userId}/labelPurchases`).add({
      userId,
      purchasedBy: userId,
      fromAddress,
      toAddress,
      parcel,
      selectedRate,
      stripePaymentIntentId: `wallet_${Date.now()}`,
      paymentMethod: "wallet",
      paymentStatus: "succeeded",
      paymentAmount: amount,
      paymentCurrency: String(selectedRate.currency || "usd").toLowerCase(),
      status: "payment_succeeded",
      labelProvider: selectedRate.labelProvider || "shippo",
      ...(labelNote ? { labelNote } : {}),
      ...(packageProducts.length > 0 ? { packageProducts } : {}),
      ...(packageOwnerUserId ? { packageOwnerUserId } : {}),
      ...(shippedItemId ? { shippedItemId } : {}),
      createdAt: adminFieldValue().serverTimestamp(),
      paymentCompletedAt: adminFieldValue().serverTimestamp(),
    });

    let spent = false;
    try {
      await applyLabelBillingSpend(adminDb(), {
        userId,
        amountCents: amount,
        preferWallet: true,
        labelPurchaseId: docRef.id,
        actorUid: userId,
      });
      spent = true;

      const labelProvider =
        selectedRate?.labelProvider ||
        (String(selectedRate?.objectId || "").startsWith("shipbest:") ? "shipbest" : "shippo");

      if (labelProvider === "shipbest") {
        assertAllowlistedBuyLabelRate({
          provider: selectedRate?.provider,
          serviceLevel: selectedRate?.serviceLevel,
          labelProvider: selectedRate?.labelProvider ?? "shipbest",
          objectId: selectedRate?.objectId,
          logisticsProductCode: selectedRate?.logisticsProductCode,
        });

        const logisticsProductCode =
          selectedRate?.logisticsProductCode ||
          String(selectedRate?.objectId || "").split(":")[2] ||
          "";
        const logisticsProductId =
          selectedRate?.logisticsProductId != null
            ? Number(selectedRate.logisticsProductId)
            : Number(String(selectedRate?.objectId || "").split(":")[1]) || undefined;

        if (!logisticsProductCode) {
          throw new Error("ShipBest logistics product code not found");
        }

        const customNo = buildShipBestCustomNo(userId, docRef.id);
        await purchaseLabelFromShipBest({
          labelPurchaseId: docRef.id,
          userId,
          customNo,
          logisticsProductCode,
          logisticsProductId,
          fromAddress,
          toAddress,
          parcel: {
            length: Number(parcel.length),
            width: Number(parcel.width),
            height: Number(parcel.height),
            weight: Number(parcel.weight),
          },
          remark: shipbestRemarkFromLabelNote(labelNote),
        });
      } else {
        if (!selectedRate?.objectId) {
          throw new Error("Rate ID not found");
        }
        await purchaseLabelFromShippo({
          rateId: selectedRate.objectId,
          labelPurchaseId: docRef.id,
          userId,
          labelNote,
        });
      }

      return NextResponse.json({ ok: true, labelPurchaseId: docRef.id });
    } catch (err: unknown) {
      const errorMessage =
        err instanceof Error ? err.message : "Wallet label purchase failed";
      if (spent) {
        try {
          await creditLabelWalletRefund(adminDb(), {
            userId,
            amountCents: amount,
            labelPurchaseId: docRef.id,
            actorUid: userId,
            reason: "Automatic wallet refund after label purchase failure",
          });
          await docRef.update({
            status: "label_failed",
            errorMessage,
            // Prevent a second client refund request (double credit).
            refundStatus: "refunded",
            refundMethod: "wallet",
            autoRefundedOnFailure: true,
            refundedAt: adminFieldValue().serverTimestamp(),
          });
        } catch (refundErr) {
          console.error("[purchase-with-wallet] refund failed", refundErr);
          await docRef.update({
            status: "label_failed",
            errorMessage,
          });
        }
      } else {
        await docRef.update({
          status: "label_failed",
          errorMessage,
        });
      }
      throw err;
    }
  } catch (error: unknown) {
    console.error("[labels/purchase-with-wallet]", error);
    if (error instanceof UsageLimitError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    const code = (error as { code?: string })?.code;
    const status =
      code === "LIMIT_EXCEEDED" ||
      code === "WALLET_INSUFFICIENT" ||
      code === "WALLET_PERIOD_LIMIT" ||
      code === "WRONG_MODE"
        ? 400
        : 500;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Wallet purchase failed." },
      { status }
    );
  }
}
