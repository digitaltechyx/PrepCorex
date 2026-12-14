import nodemailer from "nodemailer";
import { adminDb, adminFieldValue } from "@/lib/firebase-admin";
import {
  MASTER_ORGANIZATION_ID,
  ORGANIZATIONS_COLLECTION,
} from "@/lib/organization-constants";
import {
  decryptOrgSecret,
  encryptOrgSecret,
  isEncryptedOrgSecret,
} from "@/lib/org-secret-crypto";
import type {
  OrganizationConnectors,
  OrganizationGoogleDriveConnector,
  OrganizationSmtpConnector,
} from "@/types";

function asString(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

export function parseOrganizationConnectors(raw: unknown): OrganizationConnectors | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const smtpRaw = data.smtp && typeof data.smtp === "object" ? (data.smtp as Record<string, unknown>) : null;
  const driveRaw =
    data.googleDrive && typeof data.googleDrive === "object"
      ? (data.googleDrive as Record<string, unknown>)
      : null;

  const smtp: OrganizationSmtpConnector | null = smtpRaw
    ? {
        enabled: Boolean(smtpRaw.enabled),
        host: asString(smtpRaw.host) || null,
        port: Number(smtpRaw.port) || 587,
        secure: Boolean(smtpRaw.secure),
        user: asString(smtpRaw.user) || null,
        fromEmail: asString(smtpRaw.fromEmail) || null,
        fromName: asString(smtpRaw.fromName) || null,
        hasPassword: Boolean(
          asString(smtpRaw.passwordEnc) ||
            asString(smtpRaw.passwordEncrypted) ||
            asString(smtpRaw.password)
        ),
        updatedAt: (smtpRaw.updatedAt as OrganizationSmtpConnector["updatedAt"]) ?? null,
        updatedBy: asString(smtpRaw.updatedBy) || null,
      }
    : null;

  const googleDrive: OrganizationGoogleDriveConnector | null = driveRaw
    ? {
        connected: Boolean(driveRaw.connected) && !driveRaw.disabled,
        email: asString(driveRaw.email) || null,
        rootFolderName: asString(driveRaw.rootFolderName) || null,
        hasRefreshToken: Boolean(asString(driveRaw.refreshTokenEnc) || asString(driveRaw.refreshToken)),
        connectedAt: (driveRaw.connectedAt as OrganizationGoogleDriveConnector["connectedAt"]) ?? null,
        connectedBy: asString(driveRaw.connectedBy) || null,
        disabled: Boolean(driveRaw.disabled),
      }
    : null;

  return { smtp, googleDrive };
}

export async function getOrganizationConnectors(
  organizationId: string
): Promise<OrganizationConnectors | null> {
  const id = asString(organizationId);
  if (!id) return null;
  const snap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(id).get();
  if (!snap.exists) return null;
  return parseOrganizationConnectors(snap.data()?.connectors);
}

export async function saveOrganizationSmtpConnector(input: {
  organizationId: string;
  enabled: boolean;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  fromEmail: string;
  fromName: string;
  password?: string | null;
  actorUserId?: string | null;
}): Promise<OrganizationSmtpConnector> {
  const organizationId = asString(input.organizationId);
  if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
    throw new Error("Invalid organization for SMTP connector.");
  }
  const ref = adminDb().collection(ORGANIZATIONS_COLLECTION).doc(organizationId);
  const snap = await ref.get();
  if (!snap.exists) throw new Error("Organization not found.");

  const prev = (snap.data()?.connectors?.smtp || {}) as Record<string, unknown>;
  const password = asString(input.password);
  // Prefer passwordEnc; accept legacy field names / plaintext and normalize to enc.v1.
  let passwordEnc =
    asString(prev.passwordEnc) ||
    asString(prev.passwordEncrypted) ||
    asString(prev.password);
  if (password) {
    passwordEnc = encryptOrgSecret(password);
  } else if (passwordEnc && !isEncryptedOrgSecret(passwordEnc)) {
    passwordEnc = encryptOrgSecret(passwordEnc);
  }
  if (input.enabled && !passwordEnc) {
    throw new Error("SMTP password is required when enabling partner email.");
  }

  const smtpDoc: Record<string, unknown> = {
    enabled: Boolean(input.enabled),
    host: asString(input.host),
    port: Number(input.port) || 587,
    secure: Boolean(input.secure),
    user: asString(input.user),
    fromEmail: asString(input.fromEmail) || asString(input.user),
    fromName: asString(input.fromName),
    passwordEnc: passwordEnc || null,
    // Clear legacy plaintext / misnamed fields after normalizing to passwordEnc.
    passwordEncrypted: adminFieldValue().delete(),
    password: adminFieldValue().delete(),
    updatedAt: adminFieldValue().serverTimestamp(),
    updatedBy: input.actorUserId || null,
  };

  await ref.set({ connectors: { smtp: smtpDoc }, updatedAt: adminFieldValue().serverTimestamp() }, { merge: true });

  return {
    enabled: smtpDoc.enabled,
    host: smtpDoc.host || null,
    port: smtpDoc.port,
    secure: smtpDoc.secure,
    user: smtpDoc.user || null,
    fromEmail: smtpDoc.fromEmail || null,
    fromName: smtpDoc.fromName || null,
    hasPassword: Boolean(passwordEnc),
    updatedAt: new Date().toISOString(),
    updatedBy: input.actorUserId || null,
  };
}

export async function resolveSmtpConfigForOrganization(
  organizationId: string | null | undefined
): Promise<{
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPassword: string;
  smtpSecure: boolean;
  smtpFrom: string;
  smtpFromName: string;
} | null> {
  const id = asString(organizationId);
  if (!id || id === MASTER_ORGANIZATION_ID) return null;
  const snap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(id).get();
  if (!snap.exists) return null;
  const smtp = snap.data()?.connectors?.smtp;
  if (!smtp || !smtp.enabled) return null;
  const stored =
    asString(smtp.passwordEnc) ||
    asString(smtp.passwordEncrypted) ||
    asString(smtp.password);
  if (!stored) {
    throw new Error(
      "Partner SMTP is enabled but no password is saved. Open Organization settings, enter the SMTP password, and click Save email connector."
    );
  }

  let password: string;
  try {
    password = isEncryptedOrgSecret(stored) ? decryptOrgSecret(stored) : stored;
  } catch (e) {
    console.error("[resolveSmtpConfigForOrganization] decrypt failed", id, e);
    throw new Error(
      "Partner SMTP password could not be unlocked. Re-enter the SMTP password and save again. Also confirm ORG_CONNECTORS_SECRET is set on Vercel (same value used when the password was saved)."
    );
  }
  if (!password) {
    throw new Error(
      "Partner SMTP password is empty. Re-enter it in Organization settings and save."
    );
  }

  return {
    smtpHost: asString(smtp.host),
    smtpPort: Number(smtp.port) || 587,
    smtpUser: asString(smtp.user),
    smtpPassword: password,
    smtpSecure: Boolean(smtp.secure),
    smtpFrom: asString(smtp.fromEmail) || asString(smtp.user),
    smtpFromName: asString(smtp.fromName) || "Notifications",
  };
}

export async function testOrganizationSmtp(
  organizationId: string,
  toEmail: string,
  /** When set (form password), use this instead of decrypting the stored secret. */
  passwordOverride?: string | null
): Promise<void> {
  const cfg = await resolveSmtpConfigForOrganization(organizationId).catch((e) => {
    // Allow testing with a freshly typed password even if stored secret cannot unlock.
    if (!asString(passwordOverride)) throw e;
    return null;
  });

  let smtpHost = cfg?.smtpHost || "";
  let smtpPort = cfg?.smtpPort || 587;
  let smtpUser = cfg?.smtpUser || "";
  let smtpPassword = cfg?.smtpPassword || "";
  let smtpSecure = cfg?.smtpSecure ?? false;
  let smtpFrom = cfg?.smtpFrom || "";
  let smtpFromName = cfg?.smtpFromName || "Notifications";

  const override = asString(passwordOverride);
  if (override) {
    const snap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(organizationId).get();
    const smtp = snap.data()?.connectors?.smtp || {};
    smtpHost = asString(smtp.host) || smtpHost;
    smtpPort = Number(smtp.port) || smtpPort || 587;
    smtpUser = asString(smtp.user) || smtpUser;
    smtpFrom = asString(smtp.fromEmail) || asString(smtp.user) || smtpFrom;
    smtpFromName = asString(smtp.fromName) || smtpFromName;
    smtpSecure = Boolean(smtp.secure);
    smtpPassword = override;
  }

  if (!smtpHost || !smtpUser || !smtpPassword) {
    throw new Error(
      "Partner SMTP is not ready. Enter host, username, and password, click Save SMTP, then Send test."
    );
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpSecure,
    requireTLS: !smtpSecure,
    auth: { user: smtpUser, pass: smtpPassword },
    tls: { rejectUnauthorized: false },
  });
  await transporter.verify();
  await transporter.sendMail({
    from: `${smtpFromName} <${smtpFrom || smtpUser}>`,
    to: toEmail,
    subject: `${smtpFromName} SMTP test`,
    text: "Your partner organization SMTP settings are working.",
    html: "<p>Your partner organization SMTP settings are working.</p>",
  });
}

export async function saveOrganizationGoogleDriveTokens(input: {
  organizationId: string;
  refreshToken: string;
  accessToken?: string | null;
  expiresAt?: number | null;
  email?: string | null;
  actorUserId?: string | null;
}): Promise<void> {
  const organizationId = asString(input.organizationId);
  if (!organizationId || organizationId === MASTER_ORGANIZATION_ID) {
    throw new Error("Invalid organization for Google Drive connector.");
  }
  const refreshTokenEnc = encryptOrgSecret(input.refreshToken);
  await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(organizationId)
    .set(
      {
        connectors: {
          googleDrive: {
            connected: true,
            disabled: false,
            refreshTokenEnc,
            accessToken: input.accessToken || null,
            expiresAt: input.expiresAt || null,
            email: asString(input.email) || null,
            rootFolderName: "Warehouse Ops Recordings",
            connectedAt: adminFieldValue().serverTimestamp(),
            connectedBy: input.actorUserId || null,
            updatedAt: adminFieldValue().serverTimestamp(),
          },
        },
        updatedAt: adminFieldValue().serverTimestamp(),
      },
      { merge: true }
    );
}

export async function disconnectOrganizationGoogleDrive(organizationId: string): Promise<void> {
  const id = asString(organizationId);
  await adminDb()
    .collection(ORGANIZATIONS_COLLECTION)
    .doc(id)
    .set(
      {
        connectors: {
          googleDrive: {
            connected: false,
            disabled: true,
            refreshTokenEnc: null,
            accessToken: null,
            updatedAt: adminFieldValue().serverTimestamp(),
          },
        },
        updatedAt: adminFieldValue().serverTimestamp(),
      },
      { merge: true }
    );
}

export async function resolveOrganizationGoogleDriveRefreshToken(
  organizationId: string | null | undefined
): Promise<string | null> {
  const id = asString(organizationId);
  if (!id || id === MASTER_ORGANIZATION_ID) return null;
  const snap = await adminDb().collection(ORGANIZATIONS_COLLECTION).doc(id).get();
  if (!snap.exists) return null;
  const drive = snap.data()?.connectors?.googleDrive;
  if (!drive || drive.disabled === true || drive.connected === false) return null;
  const enc = asString(drive.refreshTokenEnc);
  if (enc) return decryptOrgSecret(enc);
  // Legacy plaintext during migration window
  const plain = asString(drive.refreshToken);
  return plain || null;
}

export async function resolveOrganizationIdForUser(userId: string | null | undefined): Promise<string | null> {
  const uid = asString(userId);
  if (!uid) return null;
  const snap = await adminDb().collection("users").doc(uid).get();
  const orgId = asString(snap.data()?.organizationId);
  if (!orgId || orgId === MASTER_ORGANIZATION_ID) return null;
  return orgId;
}
