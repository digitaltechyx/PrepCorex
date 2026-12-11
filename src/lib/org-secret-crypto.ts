import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

/**
 * Encrypt partner connector secrets at rest (SMTP password, Drive refresh token).
 * Key from ORG_CONNECTORS_SECRET (preferred) or GOOGLE_CLIENT_SECRET fallback.
 */
function encryptionKey(): Buffer {
  const secret =
    process.env.ORG_CONNECTORS_SECRET ||
    process.env.GOOGLE_CLIENT_SECRET ||
    process.env.STRIPE_SECRET_KEY ||
    "";
  if (!secret) {
    throw new Error(
      "ORG_CONNECTORS_SECRET (or GOOGLE_CLIENT_SECRET) is required to store partner connector secrets."
    );
  }
  return scryptSync(secret, "prepcorex-org-connectors-v1", 32);
}

/** Returns `enc.v1.<iv>.<tag>.<ciphertext>` base64url parts. */
export function encryptOrgSecret(plain: string): string {
  const text = String(plain || "");
  if (!text) throw new Error("Cannot encrypt empty secret.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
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
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}

export function isEncryptedOrgSecret(value: unknown): boolean {
  return typeof value === "string" && value.startsWith("enc.v1.");
}
