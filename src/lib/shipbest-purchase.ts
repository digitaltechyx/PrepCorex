import { adminDb, adminFieldValue } from "@/lib/firebase-admin";
import {
  shipbestCreateOrder,
  shipbestWaitForLabel,
} from "@/lib/shipbest-api";
import { buildShipBestCustomNo } from "@/lib/shipbest-ids";
import type { ParcelDetails, ShippingAddress } from "@/types";

export { buildShipBestCustomNo } from "@/lib/shipbest-ids";

export async function purchaseLabelFromShipBest({
  labelPurchaseId,
  userId,
  customNo,
  logisticsProductCode,
  logisticsProductId,
  fromAddress,
  toAddress,
  parcel,
  remark,
}: {
  labelPurchaseId: string;
  userId: string;
  customNo: string;
  logisticsProductCode: string;
  logisticsProductId?: number;
  fromAddress: ShippingAddress;
  toAddress: ShippingAddress;
  parcel: Pick<ParcelDetails, "length" | "width" | "height"> & { weight: number };
  /** Optional order remark / note (shown in ShipBest; defaults in create API). */
  remark?: string | null;
}) {
  const labelPurchaseRef = adminDb()
    .collection(`users/${userId}/labelPurchases`)
    .doc(labelPurchaseId);

  try {
    await shipbestCreateOrder({
      customNo,
      logisticsProductCode,
      logisticsProductId,
      fromAddress,
      toAddress,
      parcel,
      ...(remark && String(remark).trim()
        ? { remark: String(remark).trim() }
        : {}),
    });

    const detail = await shipbestWaitForLabel(customNo);

    await labelPurchaseRef.update({
      status: "label_purchased",
      labelProvider: "shipbest",
      shipbestOrderNo: detail.orderNo || null,
      shipbestCustomNo: customNo,
      trackingNumber: detail.trackingNo || null,
      labelUrl: detail.labelUrl || null,
      labelPurchasedAt: adminFieldValue().serverTimestamp(),
      ...(detail.status === 3
        ? { errorMessage: detail.errorMsg || "ShipBest reported an error" }
        : {}),
    });

    return {
      success: true,
      orderNo: detail.orderNo,
      tracking_number: detail.trackingNo,
      label_url: detail.labelUrl,
      status: detail.status,
    };
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Failed to purchase ShipBest label";
    await labelPurchaseRef.update({
      status: "label_failed",
      labelProvider: "shipbest",
      shipbestCustomNo: customNo,
      errorMessage: message,
    });
    throw error;
  }
}
