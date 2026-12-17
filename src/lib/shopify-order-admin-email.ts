import { adminDb } from "@/lib/firebase-admin";
import { friendlySmtpErrorMessage, sendTransactionalEmail } from "@/lib/smtp-send";
import type { ShopifyNormalizedOrder } from "@/lib/shopify-order-normalize";

const DEFAULT_ADMIN_TO = "info@prepservicesfba.com";

export function shopifyOrderAdminNotifyEmail(): string {
  return String(process.env.SHOPIFY_ORDER_ADMIN_EMAIL || DEFAULT_ADMIN_TO).trim() || DEFAULT_ADMIN_TO;
}

export type ShopifyOrderAdminEmailPayload = {
  orderName: string;
  orderId: string;
  shop: string;
  shopName?: string | null;
  clientName?: string | null;
  clientUserId?: string | null;
  customerName?: string | null;
  email?: string | null;
  financialStatus?: string | null;
  fulfillmentStatus?: string | null;
  totalPrice?: string | null;
  currency?: string | null;
  shipState?: string | null;
  shipCity?: string | null;
  lineSummary?: string | null;
  isTest?: boolean;
};

function formatMoney(amount?: string | null, currency?: string | null): string {
  if (!amount) return "—";
  return currency ? `${currency} ${amount}` : amount;
}

function buildShopifyOrderAdminEmail(payload: ShopifyOrderAdminEmailPayload): {
  subject: string;
  text: string;
  html: string;
} {
  const orderLabel = payload.orderName || `#${payload.orderId}`;
  const subject = payload.isTest
    ? `[TEST] New Shopify order ${orderLabel}`
    : `New Shopify order ${orderLabel}`;

  const lines = [
    payload.isTest ? "This is a test email from PrepCorex Shopify Orders." : "A new Shopify order was received in PrepCorex.",
    "",
    `Order: ${orderLabel}`,
    `Order ID: ${payload.orderId}`,
    `Store: ${payload.shopName || payload.shop}`,
    `Client: ${payload.clientName || payload.clientUserId || "—"}`,
    `Customer: ${payload.customerName || "—"}`,
    `Email: ${payload.email || "—"}`,
    `Payment: ${payload.financialStatus || "—"}`,
    `Fulfillment: ${payload.fulfillmentStatus || "unfulfilled"}`,
    `Total: ${formatMoney(payload.totalPrice, payload.currency)}`,
    `Ship to: ${[payload.shipCity, payload.shipState].filter(Boolean).join(", ") || "—"}`,
    `Items: ${payload.lineSummary || "—"}`,
    "",
    "Open Admin → Shopify Orders in PrepCorex to process this order.",
  ];

  const text = lines.join("\n");
  const html = `
    <div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#111">
      <p>${payload.isTest ? "This is a <strong>test</strong> email from PrepCorex Shopify Orders." : "A new Shopify order was received in PrepCorex."}</p>
      <table style="border-collapse:collapse;width:100%;max-width:560px">
        <tr><td style="padding:4px 0;color:#666">Order</td><td style="padding:4px 0"><strong>${escapeHtml(orderLabel)}</strong></td></tr>
        <tr><td style="padding:4px 0;color:#666">Order ID</td><td style="padding:4px 0">${escapeHtml(payload.orderId)}</td></tr>
        <tr><td style="padding:4px 0;color:#666">Store</td><td style="padding:4px 0">${escapeHtml(payload.shopName || payload.shop)}</td></tr>
        <tr><td style="padding:4px 0;color:#666">Client</td><td style="padding:4px 0">${escapeHtml(payload.clientName || payload.clientUserId || "—")}</td></tr>
        <tr><td style="padding:4px 0;color:#666">Customer</td><td style="padding:4px 0">${escapeHtml(payload.customerName || "—")}</td></tr>
        <tr><td style="padding:4px 0;color:#666">Email</td><td style="padding:4px 0">${escapeHtml(payload.email || "—")}</td></tr>
        <tr><td style="padding:4px 0;color:#666">Payment</td><td style="padding:4px 0">${escapeHtml(payload.financialStatus || "—")}</td></tr>
        <tr><td style="padding:4px 0;color:#666">Fulfillment</td><td style="padding:4px 0">${escapeHtml(payload.fulfillmentStatus || "unfulfilled")}</td></tr>
        <tr><td style="padding:4px 0;color:#666">Total</td><td style="padding:4px 0">${escapeHtml(formatMoney(payload.totalPrice, payload.currency))}</td></tr>
        <tr><td style="padding:4px 0;color:#666">Ship to</td><td style="padding:4px 0">${escapeHtml([payload.shipCity, payload.shipState].filter(Boolean).join(", ") || "—")}</td></tr>
        <tr><td style="padding:4px 0;color:#666">Items</td><td style="padding:4px 0">${escapeHtml(payload.lineSummary || "—")}</td></tr>
      </table>
      <p style="margin-top:16px">Open <strong>Admin → Shopify Orders</strong> in PrepCorex to process this order.</p>
    </div>
  `;

  return { subject, text, html };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function shopifyOrderToAdminEmailPayload(
  order: Pick<
    ShopifyNormalizedOrder,
    | "id"
    | "name"
    | "orderNumber"
    | "shop"
    | "shopName"
    | "email"
    | "customerName"
    | "financialStatus"
    | "fulfillmentStatus"
    | "totalPrice"
    | "currency"
    | "shippingAddress"
    | "lineItems"
  >,
  meta?: { clientName?: string | null; clientUserId?: string | null; isTest?: boolean }
): ShopifyOrderAdminEmailPayload {
  const lineSummary =
    order.lineItems
      ?.slice(0, 8)
      .map((li) => {
        const qty = li.quantity != null ? `${li.quantity}× ` : "";
        const title = li.title || li.sku || "Item";
        return `${qty}${title}`;
      })
      .join("; ") || null;

  return {
    orderName: order.name || (order.orderNumber != null ? `#${order.orderNumber}` : ""),
    orderId: String(order.id || ""),
    shop: order.shop || "",
    shopName: order.shopName,
    clientName: meta?.clientName ?? null,
    clientUserId: meta?.clientUserId ?? null,
    customerName: order.customerName,
    email: order.email,
    financialStatus: order.financialStatus,
    fulfillmentStatus: order.fulfillmentStatus,
    totalPrice: order.totalPrice,
    currency: order.currency,
    shipState: order.shippingAddress?.province ?? null,
    shipCity: order.shippingAddress?.city ?? null,
    lineSummary,
    isTest: meta?.isTest === true,
  };
}

export async function sendShopifyOrderAdminEmail(
  payload: ShopifyOrderAdminEmailPayload
): Promise<{ to: string }> {
  const to = shopifyOrderAdminNotifyEmail();
  const { subject, text, html } = buildShopifyOrderAdminEmail(payload);
  // Always use platform SMTP for this admin alert (not the client's org connector).
  await sendTransactionalEmail({
    to,
    subject,
    text,
    html,
    fromName: "PrepCorex Shopify Orders",
    // Webhooks must stay fast; verify() alone can take several seconds.
    skipVerify: true,
  });
  return { to };
}

const RECENT_ORDER_EMAIL_MAX_AGE_MS = 72 * 60 * 60 * 1000; // 72 hours

function isRecentlyCreatedOrder(order: ShopifyNormalizedOrder): boolean {
  if (!order.createdAt) return true;
  const ms = Date.parse(order.createdAt);
  if (Number.isNaN(ms)) return true;
  return Date.now() - ms <= RECENT_ORDER_EMAIL_MAX_AGE_MS;
}

/**
 * Email admin once when a Shopify order is first seen.
 * Idempotent: skips if adminOrderEmailSentAt is already set.
 * When requireRecent is true (sync / orders/updated backup), skips old history.
 */
export async function notifyAdminNewShopifyOrder(input: {
  userId: string;
  orderId: string;
  order: ShopifyNormalizedOrder;
  /** Skip orders older than 72h (use for sync / updated backups). */
  requireRecent?: boolean;
}): Promise<{ sent: boolean; skipped?: boolean; to?: string; error?: string }> {
  const db = adminDb();
  const ref = db.collection("users").doc(input.userId).collection("shopifyOrders").doc(input.orderId);

  try {
    if (input.requireRecent && !isRecentlyCreatedOrder(input.order)) {
      return { sent: false, skipped: true };
    }

    const existing = await ref.get();
    if (existing.exists && existing.data()?.adminOrderEmailSentAt) {
      return { sent: false, skipped: true };
    }

    let clientName: string | null = null;
    try {
      const userSnap = await db.collection("users").doc(input.userId).get();
      const data = userSnap.data() || {};
      clientName =
        String(data.name || data.displayName || data.email || "").trim() || null;
    } catch {
      /* ignore */
    }

    const payload = shopifyOrderToAdminEmailPayload(input.order, {
      clientUserId: input.userId,
      clientName,
    });
    const { to } = await sendShopifyOrderAdminEmail(payload);

    await ref.set(
      {
        adminOrderEmailSentAt: new Date().toISOString(),
        adminOrderEmailTo: to,
      },
      { merge: true }
    );

    return { sent: true, to };
  } catch (error) {
    return {
      sent: false,
      error: friendlySmtpErrorMessage(error),
    };
  }
}

export async function sendShopifyOrderAdminTestEmail(input?: {
  triggeredBy?: string | null;
}): Promise<{ to: string }> {
  const payload: ShopifyOrderAdminEmailPayload = {
    orderName: "#TEST-1001",
    orderId: "test-order",
    shop: "example.myshopify.com",
    shopName: "Example Store",
    clientName: "Test Client",
    clientUserId: null,
    customerName: "Jane Doe",
    email: "customer@example.com",
    financialStatus: "paid",
    fulfillmentStatus: "unfulfilled",
    totalPrice: "49.99",
    currency: "USD",
    shipState: "NJ",
    shipCity: "Newark",
    lineSummary: "1× Sample product",
    isTest: true,
  };
  const { to } = await sendShopifyOrderAdminEmail(payload);
  console.log("[shopify-order-admin-email] test sent", {
    to,
    triggeredBy: input?.triggeredBy || null,
  });
  return { to };
}
