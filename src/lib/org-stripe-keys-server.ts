import Stripe from "stripe";
import { adminDb, adminFieldValue } from "@/lib/firebase-admin";
import { MASTER_ORGANIZATION_ID, ORGANIZATIONS_COLLECTION } from "@/lib/organization-constants";
import { encryptOrgSecretVerified, tryDecryptOrgSecret } from "@/lib/org-secret-crypto";
import type { OrganizationStripeApiConnector } from "@/types";

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function stripeKeyMode(key: string): "test" | "live" | null {
  if (key.includes("_test_")) return "test";
  if (key.includes("_live_")) return "live";
  return null;
}

export function normalizeStripePublishableKey(value: unknown): string {
  return asString(value);
}

export function normalizeStripeSecretKey(value: unknown): string {
  return asString(value);
}

function looksLikeStripeKey(value: string): boolean {
  return Boolean(value) && !/\s/.test(value) && value.length >= 20;
}

export function validateStripeApiKeys(publishableKey: string, secretKey: string): string | null {
  if (!looksLikeStripeKey(publishableKey) || !/^pk_(test|live)_/.test(publishableKey)) {
    return "Publishable key must start with pk_test_ or pk_live_.";
  }
  if (!looksLikeStripeKey(secretKey) || !/^(sk|rk)_(test|live)_/.test(secretKey)) {
    return "Secret key must start with sk_test_, sk_live_, rk_test_, or rk_live_.";
  }
  const pubMode = stripeKeyMode(publishableKey);
  const secretMode = stripeKeyMode(secretKey);
  if (!pubMode || !secretMode || pubMode !== secretMode) {
    return "Publishable and secret keys must both be test keys, or both be live keys.";
  }
  return null;
}

export function publicStripeApiConnector(
  raw: Record<string, unknown> | null | undefined
): OrganizationStripeApiConnector | null {
  if (!raw) return null;
  const publishableKey = asString(raw.publishableKey) || null;
  const hasSecretKey = Boolean(asString(raw.secretKeyEnc));
  if (!publishableKey && !hasSecretKey && !asString(raw.accountName) && !raw.mode) {
    return {
      connected: false,
      publishableKey: null,
      hasSecretKey: false,
      mode: null,
      accountName: null,
      connectedAt: null,
      connectedBy: null,
      lastVerifiedAt: null,
    };
  }
  return {
    connected: Boolean(publishableKey && hasSecretKey),
    publishableKey,
    hasSecretKey,
    mode: raw.mode === "live" || raw.mode === "test" ? raw.mode : null,
    accountName: asString(raw.accountName) || null,
    connectedAt: (raw.connectedAt as OrganizationStripeApiConnector["connectedAt"]) ?? null,
    connectedBy: asString(raw.connectedBy) || null,
    lastVerifiedAt: (raw.lastVerifiedAt as OrganizationStripeApiConnector["lastVerifiedAt"]) ?? null,
  };
}

async function readStripeConnector(organizationId: string): Promise<Record<string, unknown> | null> {
  const snap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(organizationId).get();
  if (!snap.exists) return null;
  const connectors = snap.data()?.connectors;
  if (!connectors || typeof connectors !== "object") return null;
  const stripe = (connectors as { stripe?: unknown }).stripe;
  return stripe && typeof stripe === "object" ? (stripe as Record<string, unknown>) : null;
}

export async function getOrganizationStripeApiConnector(
  organizationId: string
): Promise<OrganizationStripeApiConnector | null> {
  return publicStripeApiConnector(await readStripeConnector(organizationId));
}

/** Partner secret key for that partner's own Stripe account. Buy Labels must not use this. */
export async function getOrganizationStripeSecretKey(organizationId: string): Promise<string | null> {
  const raw = await readStripeConnector(organizationId);
  const enc = asString(raw?.secretKeyEnc);
  if (!enc) return null;
  return tryDecryptOrgSecret(enc);
}

function stripeClient(secretKey: string): Stripe {
  return new Stripe(secretKey, {
    typescript: true,
  });
}

export async function verifyStripeApiKeys(secretKey: string): Promise<{
  accountName: string | null;
  livemode: boolean;
}> {
  const stripe = stripeClient(secretKey);
  try {
    const account = await stripe.accounts.retrieve();
    const accountName =
      asString(account.business_profile?.name) ||
      asString(account.settings?.dashboard?.display_name) ||
      asString(account.email) ||
      asString(account.id) ||
      null;
    return {
      accountName,
      livemode: secretKey.includes("_live_"),
    };
  } catch {
    try {
      await stripe.balance.retrieve();
      return {
        accountName: null,
        livemode: secretKey.includes("_live_"),
      };
    } catch {
      throw new Error(
        "Stripe could not verify these keys. Copy the Secret key again from Developers → API keys, and make sure test/live matches."
      );
    }
  }
}

export async function saveOrganizationStripeApiKeys(input: {
  organizationId: string;
  publishableKey: string;
  secretKey?: string | null;
  actorUserId?: string | null;
}): Promise<OrganizationStripeApiConnector> {
  const organizationId = asString(input.organizationId);
  if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
    throw new Error("Invalid organization.");
  }

  const ref = adminDb().collection(ORGANIZATIONS_COLLECTION).doc(organizationId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Organization not found.");

  const existing = await readStripeConnector(organizationId);
  const publishableKey = normalizeStripePublishableKey(input.publishableKey);
  const incomingSecret = normalizeStripeSecretKey(input.secretKey);
  let secretKey = incomingSecret;
  if (!secretKey) {
    const storedEnc = asString(existing?.secretKeyEnc);
    if (storedEnc) {
      const unlocked = tryDecryptOrgSecret(storedEnc);
      if (!unlocked) {
        throw new Error("Saved secret key could not be unlocked. Paste the secret key again.");
      }
      secretKey = unlocked;
    }
  }

  const invalid = validateStripeApiKeys(publishableKey, secretKey);
  if (invalid) throw new Error(invalid);

  const verified = await verifyStripeApiKeys(secretKey);
  const mode = stripeKeyMode(secretKey);
  const now = new Date().toISOString();

  await ref.update({
    "connectors.stripe": {
      publishableKey,
      secretKeyEnc: encryptOrgSecretVerified(secretKey),
      mode,
      accountName: verified.accountName,
      connectedAt: existing?.connectedAt || now,
      connectedBy: input.actorUserId || existing?.connectedBy || null,
      lastVerifiedAt: now,
    },
    updatedAt: adminFieldValue().serverTimestamp(),
  });

  return (await getOrganizationStripeApiConnector(organizationId))!;
}

export async function reverifyOrganizationStripeApiKeys(
  organizationId: string
): Promise<OrganizationStripeApiConnector> {
  const id = asString(organizationId);
  if (!id || id === MASTER_ORGANIZATION_ID) throw new Error("Invalid organization.");
  const existing = await readStripeConnector(id);
  const publishableKey = asString(existing?.publishableKey);
  const secretKey = await getOrganizationStripeSecretKey(id);
  if (!publishableKey || !secretKey) {
    throw new Error("Connect Stripe first, then test the keys.");
  }
  const invalid = validateStripeApiKeys(publishableKey, secretKey);
  if (invalid) throw new Error(invalid);
  const verified = await verifyStripeApiKeys(secretKey);
  const now = new Date().toISOString();
  await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(id)
    .update({
      "connectors.stripe.accountName": verified.accountName,
      "connectors.stripe.mode": stripeKeyMode(secretKey),
      "connectors.stripe.lastVerifiedAt": now,
      updatedAt: adminFieldValue().serverTimestamp(),
    });
  return (await getOrganizationStripeApiConnector(id))!;
}

export async function disconnectOrganizationStripeApiKeys(organizationId: string): Promise<void> {
  const id = asString(organizationId);
  if (!id || id === MASTER_ORGANIZATION_ID) throw new Error("Invalid organization.");
  const ref = adminDb().collection(ORGANIZATIONS_COLLECTION).doc(id);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Organization not found.");
  await ref.update({
    "connectors.stripe": {
      publishableKey: null,
      secretKeyEnc: null,
      mode: null,
      accountName: null,
      connectedAt: null,
      connectedBy: null,
      lastVerifiedAt: null,
    },
    updatedAt: adminFieldValue().serverTimestamp(),
  });
}
