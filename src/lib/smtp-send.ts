import nodemailer from "nodemailer";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";
import { resolveEmailFromNameForHost } from "@/lib/organization-resolve-server";
import {
  resolveOrganizationIdForUser,
  resolveSmtpConfigForOrganization,
} from "@/lib/organization-connectors-server";

export type SendMailInput = {
  to: string;
  subject: string;
  text: string;
  html: string;
  fromName?: string;
  /** When set (and fromName omitted), resolve partner email from-name from this host. */
  appHost?: string | null;
  /** Prefer this org's SMTP connector when configured. */
  organizationId?: string | null;
  /** Resolve organizationId from this user when organizationId omitted. */
  userId?: string | null;
  /** Skip SMTP verify() round-trip (faster for webhook/background sends). */
  skipVerify?: boolean;
  /** Keep PrepCorex SMTP even if a white-label organization is resolved. */
  forcePlatformSmtp?: boolean;
};

function getPlatformSmtpConfig() {
  const smtpHost = process.env.SMTP_HOST;
  const smtpPort = Number(process.env.SMTP_PORT || 587);
  const smtpUser = process.env.SMTP_USER;
  const smtpPassword = process.env.SMTP_PASSWORD;
  const smtpSecure = process.env.SMTP_SECURE === "true";
  const smtpFrom = process.env.SMTP_FROM || smtpUser;
  const smtpFromName = process.env.SMTP_FROM_NAME || "PrepCorex";
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://dev.psfstockflow.com";

  if (!smtpHost || !smtpUser || !smtpPassword) {
    throw new Error("SMTP credentials are not configured.");
  }

  return { smtpHost, smtpPort, smtpUser, smtpPassword, smtpSecure, smtpFrom, smtpFromName, appUrl };
}

export async function sendTransactionalEmail(input: SendMailInput): Promise<void> {
  let organizationId = String(input.organizationId || "").trim() || null;
  if (!organizationId && input.userId) {
    organizationId = await resolveOrganizationIdForUser(input.userId);
  }

  const whiteLabelRecipient =
    !input.forcePlatformSmtp && isWhiteLabelOrganizationId(organizationId);
  const orgCfg =
    !input.forcePlatformSmtp && organizationId
      ? await resolveSmtpConfigForOrganization(organizationId)
      : null;
  if (whiteLabelRecipient && !orgCfg) {
    throw new Error(
      "This white-label organization has not set up its own email yet. Save the partner SMTP settings before sending."
    );
  }
  const cfg = orgCfg || getPlatformSmtpConfig();

  let fromName = input.fromName || cfg.smtpFromName;
  if (!input.fromName && !orgCfg && input.appHost) {
    try {
      fromName = await resolveEmailFromNameForHost(input.appHost);
    } catch {
      /* keep env default */
    }
  }

  const transporter = nodemailer.createTransport({
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpSecure,
    requireTLS: !cfg.smtpSecure,
    auth: {
      user: cfg.smtpUser,
      pass: cfg.smtpPassword,
    },
    tls: {
      rejectUnauthorized: false,
    },
  });

  if (!input.skipVerify) {
    await transporter.verify();
  }
  await transporter.sendMail({
    from: `${fromName} <${cfg.smtpFrom}>`,
    to: input.to,
    replyTo: cfg.smtpFrom,
    subject: input.subject,
    text: input.text,
    html: input.html,
    headers: {
      "X-Entity-Ref-ID": `prepcorex-${Date.now()}`,
    },
  });
}

export function friendlySmtpErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error || "");
  if (/535|authentication failed|invalid login/i.test(message)) {
    return "Email could not be sent because the sender mailbox authentication failed. Please check SMTP username/password or app password.";
  }
  if (/too_many_attempts|try_later/i.test(message)) {
    return "A verification email was already requested recently. Please wait a minute before trying again.";
  }
  return message || "Failed to send email.";
}

export function getAppLoginUrl(): string {
  try {
    const cfg = getPlatformSmtpConfig();
    return `${cfg.appUrl.replace(/\/$/, "")}/login`;
  } catch {
    return "/login";
  }
}
