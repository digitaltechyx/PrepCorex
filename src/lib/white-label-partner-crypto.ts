import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";

function resolveSecret(): string {
  const dedicated = String(process.env.WHITE_LABEL_APPLY_SECRET || "").trim();
  if (dedicated) return dedicated;
  const cron = String(process.env.CRON_SECRET || process.env.INVOICE_CRON_SECRET || "").trim();
  if (cron) return cron;
  const adminKey = String(process.env.FIREBASE_ADMIN_PRIVATE_KEY || "").trim();
  if (adminKey) return adminKey;
  throw new Error("White-label application encryption is not configured.");
}

function keyBytes(): Buffer {
  return createHash("sha256").update(resolveSecret()).digest();
}

/** AES-256-GCM. Stored as iv.tag.ciphertext (base64url). */
export function encryptPartnerSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptPartnerSecret(payload: string): string {
  const [ivPart, tagPart, dataPart] = String(payload || "").split(".");
  if (!ivPart || !tagPart || !dataPart) {
    throw new Error("Stored partner credential is invalid.");
  }
  const decipher = createDecipheriv("aes-256-gcm", keyBytes(), Buffer.from(ivPart, "base64url"));
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataPart, "base64url")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function hashApplyIp(ip: string): string {
  return createHash("sha256").update(`wl-apply:${ip}`).digest("hex").slice(0, 32);
}
