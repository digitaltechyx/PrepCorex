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
