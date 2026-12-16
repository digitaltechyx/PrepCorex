import { isShopifyOrderUnfulfilledStatus } from "@/lib/shopify-order-status";

/**
 * Pending marketplace orders for sidebar badges + Admin Shopify Unfulfilled card.
 * Shopify REST leaves fulfillment_status null when nothing is fulfilled.
 * Excludes cancelled / refunded / voided so badge and page stay aligned.
 */
export function isPendingShopifySidebarOrder(data: Record<string, unknown>): boolean {
  if (data.cancelledAt || data.cancelled_at) return false;
  const financial = String(data.financialStatus ?? data.financial_status ?? "")
    .trim()
    .toLowerCase();
  if (
    financial === "refunded" ||
    financial === "voided" ||
    financial === "cancelled" ||
    financial === "canceled"
  ) {
    return false;
  }
  const raw = data.fulfillmentStatus ?? data.fulfillment_status;
  return isShopifyOrderUnfulfilledStatus(raw == null ? null : String(raw));
}

/** Same pending rules for normalized Admin / client Shopify order objects. */
export function isPendingShopifyNormalizedOrder(order: {
  cancelledAt?: string | null;
  financialStatus?: string | null;
  fulfillmentStatus?: string | null;
}): boolean {
  return isPendingShopifySidebarOrder({
    cancelledAt: order.cancelledAt,
    financialStatus: order.financialStatus,
    fulfillmentStatus: order.fulfillmentStatus,
  });
}

export function isPendingEbaySidebarOrder(data: Record<string, unknown>): boolean {
  const orderStatus = String(data.orderFulfillmentStatus || "").toUpperCase();
  if (orderStatus === "FULFILLED" || orderStatus === "COMPLETED") return false;
  if (orderStatus === "NOT_STARTED" || orderStatus === "IN_PROGRESS") return true;
  const items = Array.isArray(data.lineItems) ? data.lineItems : [];
  return items.some((li) => {
    const fs = String(
      (li as Record<string, unknown>)?.lineItemFulfillmentStatus || ""
    ).toUpperCase();
    return fs === "NOT_STARTED" || fs === "IN_PROGRESS";
  });
}

/** FBM orders still waiting to ship. FBA is excluded. */
export function isPendingAmazonSidebarOrder(data: Record<string, unknown>): boolean {
  if (data.isFba === true) return false;
  if (String(data.fulfillmentChannel || "").toUpperCase() === "AFN") return false;
  const status = String(data.orderStatus || "").toLowerCase();
  return status === "unshipped" || status === "partiallyshipped" || status === "pending";
}

export function isPendingShipStationSidebarOrder(data: Record<string, unknown>): boolean {
  const status = String(data.orderStatus || "").toLowerCase();
  return status === "awaiting_shipment" || status === "pending_fulfillment" || status === "on_hold";
}

export function isPendingVeeqoSidebarOrder(data: Record<string, unknown>): boolean {
  const status = String(data.orderStatus || "").toLowerCase();
  return status === "awaiting_fulfillment" || status === "awaiting_stock" || status === "on_hold";
}

export function isPendingWooCommerceSidebarOrder(data: Record<string, unknown>): boolean {
  const status = String(data.status || "").toLowerCase();
  if (!status) return false;
  return !["completed", "cancelled", "canceled", "refunded", "failed", "trash"].includes(status);
}

/** Unshipped Etsy receipts. Unpaid receipts are left out. */
export function isPendingEtsySidebarOrder(data: Record<string, unknown>): boolean {
  if (data.isShipped !== false) return false;
  if (data.isPaid === false) return false;
  return true;
}
