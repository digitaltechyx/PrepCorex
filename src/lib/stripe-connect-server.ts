import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe";
import { adminDb, adminFieldValue } from "@/lib/firebase-admin";
import {
  MASTER_ORGANIZATION_ID,
  ORGANIZATIONS_COLLECTION,
} from "@/lib/organization-constants";
import type {
  OrganizationStripeConnect,
  OrganizationStripeConnectStatus,
} from "@/types";

export type ConnectChargeContext =
  | { mode: "platform" }
  | {
      mode: "connected";
      organizationId: string;
      accountId: string;
      applicationFeeAmount?: number;
    }
  | {
      mode: "blocked";
      organizationId: string;
      reason: string;
      code: "PAYMENTS_NOT_READY";
    };

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function mapStripeAccountToConnect(
  account: Stripe.Account,
  prev?: OrganizationStripeConnect | null
): OrganizationStripeConnect {
  const chargesEnabled = Boolean(account.charges_enabled);
  const payoutsEnabled = Boolean(account.payouts_enabled);
  const detailsSubmitted = Boolean(account.details_submitted);
  let status: OrganizationStripeConnectStatus = "pending";
  if (account.requirements?.disabled_reason) {
    status = "disabled";
  } else if (chargesEnabled && detailsSubmitted) {
    status = "active";
  } else if (detailsSubmitted && !chargesEnabled) {
    status = "restricted";
  } else if (asString(account.id)) {
    status = "pending";
  } else {
    status = "not_connected";
  }
  return {
    accountId: account.id,
    status,
    chargesEnabled,
    payoutsEnabled,
    detailsSubmitted,
    connectedAt: prev?.connectedAt ?? null,
    connectedBy: prev?.connectedBy ?? null,
    lastSyncedAt: new Date().toISOString(),
  };
}

export async function getOrganizationStripeConnect(
  organizationId: string
): Promise<OrganizationStripeConnect | null> {
  const id = asString(organizationId);
  if (!id) return null;
  const snap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(id).get();
  if (!snap.exists) return null;
  const raw = snap.data()?.stripeConnect;
  if (!raw || typeof raw !== "object") {
    return { status: "not_connected", accountId: null };
  }
  return {
    accountId: asString(raw.accountId) || null,
    status: (raw.status as OrganizationStripeConnectStatus) || "not_connected",
    chargesEnabled: Boolean(raw.chargesEnabled),
    payoutsEnabled: Boolean(raw.payoutsEnabled),
    detailsSubmitted: Boolean(raw.detailsSubmitted),
    connectedAt: raw.connectedAt ?? null,
    lastSyncedAt: raw.lastSyncedAt ?? null,
    connectedBy: asString(raw.connectedBy) || null,
  };
}

export async function saveOrganizationStripeConnect(
  organizationId: string,
  stripeConnect: OrganizationStripeConnect
): Promise<void> {
  await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(organizationId)
    .set(
      {
        stripeConnect,
        updatedAt: adminFieldValue().serverTimestamp(),
      },
      { merge: true }
    );
}

/**
 * Create (or reuse) an Express connected account and return an Account Link URL.
 */
export async function startOrganizationStripeConnect(input: {
  organizationId: string;
  returnUrl: string;
  refreshUrl: string;
  actorUserId?: string | null;
  businessName?: string | null;
  email?: string | null;
}): Promise<{ url: string; accountId: string }> {
  const organizationId = asString(input.organizationId);
  if (!organizationId) throw new Error("organizationId is required.");
  if (organizationId === MASTER_ORGANIZATION_ID) {
    throw new Error("PrepCorex master org uses the platform Stripe account.");
  }

  const stripe = getStripe();
  const existing = await getOrganizationStripeConnect(organizationId);
  let accountId = asString(existing?.accountId);

  if (!accountId) {
    const account = await stripe.accounts.create({
      type: "express",
      email: asString(input.email) || undefined,
      business_profile: {
        name: asString(input.businessName) || undefined,
      },
      capabilities: {
        card_payments: { requested: true },
        transfers: { requested: true },
      },
      metadata: {
        organizationId,
        source: "prepcorex_white_label",
      },
    });
    accountId = account.id;
    await saveOrganizationStripeConnect(organizationId, {
      accountId,
      status: "pending",
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
      connectedAt: new Date().toISOString(),
      connectedBy: input.actorUserId || null,
      lastSyncedAt: new Date().toISOString(),
    });
  }

  const link = await stripe.accountLinks.create({
    account: accountId,
    refresh_url: input.refreshUrl,
    return_url: input.returnUrl,
    type: "account_onboarding",
  });

  return { url: link.url, accountId };
}

export async function refreshOrganizationStripeConnect(
  organizationId: string
): Promise<OrganizationStripeConnect> {
  const id = asString(organizationId);
  const existing = await getOrganizationStripeConnect(id);
  const accountId = asString(existing?.accountId);
  if (!accountId) {
    const empty: OrganizationStripeConnect = {
      accountId: null,
      status: "not_connected",
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
    };
    await saveOrganizationStripeConnect(id, empty);
    return empty;
  }
  const stripe = getStripe();
  const account = await stripe.accounts.retrieve(accountId);
  const mapped = mapStripeAccountToConnect(account, existing);
  if (!mapped.connectedAt && existing?.connectedAt) {
    mapped.connectedAt = existing.connectedAt;
  }
  if (!mapped.connectedBy && existing?.connectedBy) {
    mapped.connectedBy = existing.connectedBy;
  }
  await saveOrganizationStripeConnect(id, mapped);
  return mapped;
}

function applicationFeeAmountCents(chargeAmountCents: number): number | undefined {
  const bps = Number(process.env.STRIPE_CONNECT_APPLICATION_FEE_BPS || 0);
  if (!Number.isFinite(bps) || bps <= 0) return undefined;
  const fee = Math.round((chargeAmountCents * bps) / 10000);
  return fee > 0 ? fee : undefined;
}

/**
 * Decide where card funds go for this paying user.
 * Master / no org → platform Stripe. Partner → connected account (or block).
 */
export async function resolveConnectChargeContextForUser(
  userId: string,
  chargeAmountCents: number
): Promise<ConnectChargeContext> {
  const uid = asString(userId);
  if (!uid) return { mode: "platform" };

  const userSnap = await adminDb().collection("users").doc(uid).get();
  const organizationId = asString(userSnap.data()?.organizationId);
  if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
    return { mode: "platform" };
  }

  const connect = await getOrganizationStripeConnect(organizationId);
  const accountId = asString(connect?.accountId);
  if (!accountId || connect?.status !== "active" || !connect.chargesEnabled) {
    return {
      mode: "blocked",
      organizationId,
      code: "PAYMENTS_NOT_READY",
      reason:
        "This organization has not finished Stripe Connect. Card payments are unavailable until the partner connects Stripe.",
    };
  }

  const fee = applicationFeeAmountCents(Math.round(chargeAmountCents));
  return {
    mode: "connected",
    organizationId,
    accountId,
    ...(fee != null ? { applicationFeeAmount: fee } : {}),
  };
}

/** Extra PaymentIntent fields for destination charges to a connected account. */
export function paymentIntentConnectParams(
  ctx: Extract<ConnectChargeContext, { mode: "connected" }>
): Pick<Stripe.PaymentIntentCreateParams, "transfer_data" | "application_fee_amount" | "metadata"> {
  return {
    transfer_data: { destination: ctx.accountId },
    ...(ctx.applicationFeeAmount != null
      ? { application_fee_amount: ctx.applicationFeeAmount }
      : {}),
    metadata: {
      organizationId: ctx.organizationId,
      stripeConnectAccountId: ctx.accountId,
      connectMode: "destination",
    },
  };
}
