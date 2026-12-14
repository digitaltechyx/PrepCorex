import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

const SCRYPT_SALT = "prepcorex-org-connectors-v1";
const PREFIX = "enc.v1";
const keyCache = new Map<string, Buffer>();

/** Normalize env secrets (quotes / BOM / newlines from dashboard paste). */
function normalizeSecret(raw: unknown): string {
  return String(raw || "")
    .replace(/^\uFEFF/, "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
}

/**
 * Candidate secrets for partner connector encryption.
 * Prefer ORG_CONNECTORS_SECRET; keep older fallbacks so passwords encrypted
 * before that env existed can still unlock after it was added.
 */
function candidateSecrets(): string[] {
  const list = [
    process.env.ORG_CONNECTORS_SECRET,
    process.env.GOOGLE_CLIENT_SECRET,
    process.env.STRIPE_SECRET_KEY,
  ]
    .map(normalizeSecret)
    .filter(Boolean);
  // Unique, preserve order (preferred first).
  return Array.from(new Set(list));
}

function keyFromSecret(secret: string): Buffer {
  const cached = keyCache.get(secret);
  if (cached) return cached;
  const key = scryptSync(secret, SCRYPT_SALT, 32);
  keyCache.set(secret, key);
  return key;
}

function primaryEncryptionKey(): Buffer {
  const secrets = candidateSecrets();
  if (secrets.length === 0) {
    throw new Error(
      "ORG_CONNECTORS_SECRET (or GOOGLE_CLIENT_SECRET) is required to store partner connector secrets."
    );
  }
  return keyFromSecret(secrets[0]!);
}

/** How many encryption secrets are configured (never the values). */
export function orgConnectorSecretCandidateCount(): number {
  return candidateSecrets().length;
}

/**
 * Parse `enc.v1.<iv>.<tag>.<ciphertext>`.
 * Note: splitting the whole string on "." yields 5 segments because "enc.v1" contains a dot.
 */
function parseEncryptedPayload(payload: string): { iv: Buffer; tag: Buffer; data: Buffer } {
  const raw = String(payload || "").trim();
  if (!raw.startsWith(`${PREFIX}.`)) {
    throw new Error("Invalid encrypted secret payload.");
  }
  const rest = raw.slice(PREFIX.length + 1);
  const parts = rest.split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error("Invalid encrypted secret payload.");
  }
  return {
    iv: Buffer.from(parts[0], "base64url"),
    tag: Buffer.from(parts[1], "base64url"),
    data: Buffer.from(parts[2], "base64url"),
  };
}

/** Returns `enc.v1.<iv>.<tag>.<ciphertext>` base64url parts. */
export function encryptOrgSecret(plain: string): string {
  const text = String(plain || "");
  if (!text) throw new Error("Cannot encrypt empty secret.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", primaryEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    PREFIX,
    iv.toString("base64url"),
    tag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

export function decryptOrgSecret(payload: string): string {
  const { iv, tag, data } = parseEncryptedPayload(payload);

  const secrets = candidateSecrets();
  if (secrets.length === 0) {
    throw new Error(
      "ORG_CONNECTORS_SECRET (or GOOGLE_CLIENT_SECRET) is required to unlock partner connector secrets."
    );
  }

  let lastError: unknown = null;
  for (const secret of secrets) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", keyFromSecret(secret), iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
    } catch (e) {
      lastError = e;
    }
  }

  console.error("[org-secret-crypto] decrypt failed with all candidate secrets", {
    candidateCount: secrets.length,
    lastError,
  });
  throw new Error("Invalid encrypted secret payload.");
}

/**
 * Encrypt and immediately decrypt to prove the runtime secret works.
 * Throws if ORG_CONNECTORS_SECRET / fallbacks are missing or mismatched.
 */
export function encryptOrgSecretVerified(plain: string): string {
  const enc = encryptOrgSecret(plain);
  const unlocked = decryptOrgSecret(enc);
  if (unlocked !== plain) {
    throw new Error(
      "ORG_CONNECTORS_SECRET round-trip failed. Check the Production env value on Vercel."
    );
  }
  return enc;
}

export function tryDecryptOrgSecret(payload: string): string | null {
  try {
    return decryptOrgSecret(payload);
  } catch {
    return null;
  }
}

export function isEncryptedOrgSecret(value: unknown): boolean {
  return typeof value === "string" && value.startsWith(`${PREFIX}.`);
}
