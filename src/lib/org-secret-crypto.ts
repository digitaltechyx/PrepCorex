import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

const SCRYPT_SALT = "prepcorex-org-connectors-v1";
const keyCache = new Map<string, Buffer>();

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
    .map((s) => String(s || "").trim())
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

/** Returns `enc.v1.<iv>.<tag>.<ciphertext>` base64url parts. */
export function encryptOrgSecret(plain: string): string {
  const text = String(plain || "");
  if (!text) throw new Error("Cannot encrypt empty secret.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", primaryEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    "enc.v1",
    iv.toString("base64url"),
    tag.toString("base64url"),
    encrypted.toString("base64url"),
  ].join(".");
}

export function decryptOrgSecret(payload: string): string {
  const raw = String(payload || "").trim();
  const parts = raw.split(".");
  if (parts.length !== 4 || parts[0] !== "enc.v1") {
    throw new Error("Invalid encrypted secret payload.");
  }
  const iv = Buffer.from(parts[1]!, "base64url");
  const tag = Buffer.from(parts[2]!, "base64url");
  const data = Buffer.from(parts[3]!, "base64url");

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

  console.error("[org-secret-crypto] decrypt failed with all candidate secrets", lastError);
  throw new Error("Invalid encrypted secret payload.");
}

export function isEncryptedOrgSecret(value: unknown): boolean {
  return typeof value === "string" && value.startsWith("enc.v1.");
}
