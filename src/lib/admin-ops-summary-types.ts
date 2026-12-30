export type AdminOpsSummarySlotHour = 6 | 12 | 16;

export type AdminOpsSummaryClientRow = {
  userId: string;
  name: string;
  count: number;
  accountName?: string | null;
  marketplace?: string | null;
};

export type AdminOpsSummaryTypeRow = {
  key: string;
  label: string;
  count: number;
  clients: AdminOpsSummaryClientRow[];
};

export const ADMIN_OPS_SUMMARY_TYPE_ORDER: Array<{ key: string; label: string }> = [
  { key: "inbound", label: "Inbound requests" },
  { key: "outbound", label: "Outbound requests" },
  { key: "return", label: "Return requests" },
  { key: "dispose", label: "Dispose requests" },
  { key: "delete", label: "Delete requests" },
  { key: "quarantine", label: "Quarantine requests" },
  { key: "label_refund", label: "Label refund requests" },
  { key: "label_wallet", label: "Label wallet top-ups" },
  { key: "label_api_fee", label: "Label API fee payments" },
  { key: "document", label: "Document requests" },
  { key: "shopify", label: "Shopify orders" },
  { key: "ebay", label: "eBay orders" },
  { key: "amazon", label: "Amazon orders" },
  { key: "shipstation", label: "ShipStation orders" },
  { key: "veeqo", label: "Veeqo orders" },
  { key: "woocommerce", label: "WooCommerce orders" },
  { key: "etsy", label: "Etsy orders" },
];

export function completeAdminOpsSummaryTypes(
  types: AdminOpsSummaryTypeRow[] | null | undefined
): AdminOpsSummaryTypeRow[] {
  const byKey = new Map((types || []).map((type) => [type.key, type]));
  return ADMIN_OPS_SUMMARY_TYPE_ORDER.map((meta) => {
    const existing = byKey.get(meta.key);
    if (!existing) {
      return { key: meta.key, label: meta.label, count: 0, clients: [] };
    }
    return {
      key: meta.key,
      label: existing.label || meta.label,
      count: Number(existing.count) || 0,
      clients: Array.isArray(existing.clients) ? existing.clients : [],
    };
  });
}

export type AdminOpsSummaryInvoiceReason = "due" | "unpaid" | "unpaid_2_months";

export type AdminOpsSummaryInvoiceRow = {
  id: string;
  userId: string;
  clientName: string;
  invoiceNumber: string;
  dueDate: string | null;
  amount: number;
  reason: AdminOpsSummaryInvoiceReason;
};

export type AdminOpsSummaryEmailRow = {
  name: string;
  subject: string;
  atMs: number;
};

export type AdminOpsSummaryDoc = {
  slotId: string;
  slotHour: AdminOpsSummarySlotHour;
  dayKey: string;
  dayLabel: string;
  slotLabel: string;
  windowStartMs: number;
  windowEndMs: number;
  windowLabel: string;
  generatedAtMs: number;
  totalRequests: number;
  types: AdminOpsSummaryTypeRow[];
  invoices: AdminOpsSummaryInvoiceRow[];
  emails: AdminOpsSummaryEmailRow[];
  emailFetchError: string | null;
  emailTo: string;
  emailSentAtMs: number | null;
  emailError: string | null;
};

export type AdminOpsSummaryState = {
  lastSeenSlotId: string | null;
  firstOpenedAtMs: number | null;
};
