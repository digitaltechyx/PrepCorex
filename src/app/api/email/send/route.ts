import { NextRequest, NextResponse } from "next/server";
import nodemailer from "nodemailer";
import { requireAdminOrPartnerOperator } from "@/lib/api-admin-auth";
import {
  resolveOrganizationIdForUser,
  resolveSmtpConfigForOrganization,
} from "@/lib/organization-connectors-server";
import { isWhiteLabelOrganizationId } from "@/lib/organization-constants";
import {
  resolveWhiteLabelEmailContext,
  resolveWhiteLabelOrganizationIdForEmail,
} from "@/lib/white-label-email-context-server";
import {
  brandWhiteLabelEmailCopy,
  wrapWhiteLabelPlainEmailHtml,
} from "@/lib/white-label-email-footer";

export const dynamic = "force-dynamic";

function getPlatformSmtpConfig() {
  const smtpHost = process.env.SMTP_HOST;
  const smtpPort = Number(process.env.SMTP_PORT || 587);
  const smtpUser = process.env.SMTP_USER;
  const smtpPassword = process.env.SMTP_PASSWORD;
  const smtpSecure = process.env.SMTP_SECURE === "true";
  const smtpFrom = process.env.SMTP_FROM || smtpUser;
  const smtpFromName = process.env.SMTP_FROM_NAME || "PrepCorex";

  if (!smtpHost || !smtpUser || !smtpPassword) {
    throw new Error("SMTP credentials are not configured.");
  }

  return { smtpHost, smtpPort, smtpUser, smtpPassword, smtpSecure, smtpFrom, smtpFromName };
}

export async function POST(request: NextRequest) {
  const auth = await requireAdminOrPartnerOperator(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }

  try {
    const formData = await request.formData();
    const to = String(formData.get("to") || "").trim();
    const subject = String(formData.get("subject") || "").trim();
    const message = String(formData.get("message") || "");

    if (!to || !subject) {
      return NextResponse.json({ error: "Missing required fields." }, { status: 400 });
    }

    let organizationId =
      auth.scope === "partner" ? auth.organizationId : String(formData.get("organizationId") || "").trim() || null;
    if (!organizationId && auth.scope === "platform") {
      organizationId = await resolveOrganizationIdForUser(auth.uid);
    }
    if (!isWhiteLabelOrganizationId(organizationId)) {
      organizationId = await resolveWhiteLabelOrganizationIdForEmail(to);
    }

    const partner = isWhiteLabelOrganizationId(organizationId)
      ? await resolveWhiteLabelEmailContext(organizationId)
      : null;
    const orgCfg = partner ? await resolveSmtpConfigForOrganization(partner.organizationId) : null;
    if (partner && !orgCfg) {
      throw new Error(
        "This white-label organization has not set up its own email yet. Save the partner SMTP settings before sending."
      );
    }
    const cfg = orgCfg || getPlatformSmtpConfig();
    const brandedSubject = partner ? brandWhiteLabelEmailCopy(subject, partner.brandName) : subject;
    const brandedMessage = partner ? brandWhiteLabelEmailCopy(message, partner.brandName) : message;

    const attachmentFiles = formData
      .getAll("attachments")
      .filter((file) => file instanceof File) as File[];
    const attachments = await Promise.all(
      attachmentFiles.map(async (file) => ({
        filename: file.name,
        content: Buffer.from(await file.arrayBuffer()),
      }))
    );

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

    await transporter.verify();

    await transporter.sendMail({
      from: `${cfg.smtpFromName} <${cfg.smtpFrom}>`,
      to,
      subject: brandedSubject,
      text: brandedMessage,
      html: partner
        ? wrapWhiteLabelPlainEmailHtml({
            title: brandedSubject,
            bodyText: brandedMessage,
            brandName: partner.brandName,
          })
        : undefined,
      attachments,
      replyTo: cfg.smtpFrom,
    });

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error("Email send error:", error);
    const errorMessage = error instanceof Error ? error.message : "Failed to send email.";
    return NextResponse.json(
      {
        error: errorMessage,
        details: error instanceof Error ? error.stack : undefined,
      },
      { status: 500 }
    );
  }
}
