import { auth } from "@/lib/firebase";

export type UsageLimitCheckKind =
  | "inbound"
  | "outbound"
  | "buy_label"
  | "store_connection"
  | "dispose"
  | "quarantine"
  | "product_return";

/** Pre-flight white-label usage check. Master / unlimited orgs return ok. */
export async function assertClientUsageLimit(input: {
  kind: UsageLimitCheckKind;
  userId?: string;
  additionalCount?: number;
  amountCents?: number;
  returnType?: "existing" | "new";
  lines?: Array<{
    inventoryType?: string | null;
    productSubType?: string | null;
    productId?: string | null;
    sku?: string | null;
    productName?: string | null;
  }>;
}): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const token = await user.getIdToken();
  const res = await fetch("/api/usage-limits/check", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      kind: input.kind,
      userId: input.userId,
      additionalCount: input.additionalCount,
      amountCents: input.amountCents,
      returnType: input.returnType,
      lines: input.lines,
    }),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; ok?: boolean };
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || "Usage limit reached. Contact the sales team.");
  }
}
