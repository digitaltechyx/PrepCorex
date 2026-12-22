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
  emailTo: string;
  emailSentAtMs: number | null;
  emailError: string | null;
};

export type AdminOpsSummaryState = {
  lastSeenSlotId: string | null;
  firstOpenedAtMs: number | null;
};
