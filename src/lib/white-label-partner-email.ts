import { sendTransactionalEmail } from "@/lib/smtp-send";
import {
  escapeWhiteLabelEmailHtml,
  whiteLabelPartnerProgramFooterCellHtml,
  whiteLabelPartnerProgramOrigin,
  WHITE_LABEL_PARTNER_PROGRAM_FOOTER,
} from "@/lib/white-label-email-footer";
import type { WhiteLabelApplicationPublic } from "@/lib/white-label-partner-types";

const ADMIN_TO =
  process.env.WHITE_LABEL_ADMIN_EMAIL ||
  process.env.SHOPIFY_ORDER_ADMIN_EMAIL ||
  "info@prepservicesfba.com";

function appOrigin(): string {
  return whiteLabelPartnerProgramOrigin();
}

function escapeHtml(value: string): string {
  return escapeWhiteLabelEmailHtml(value);
}

function wrapHtml(title: string, body: string, includePartnerProgramFooter = false): string {
  const footerRow = includePartnerProgramFooter
    ? `<tr>
            ${whiteLabelPartnerProgramFooterCellHtml()}
          </tr>`
    : "";
  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#fff8f1;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#fff8f1;padding:32px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e8ecf1;">
          <tr>
            <td style="background:#0f172a;padding:28px 32px;color:#ffffff;">
              <div style="font-size:12px;letter-spacing:0.18em;text-transform:uppercase;color:#ff8806;">PrepCorex White-label</div>
              <div style="font-size:24px;font-weight:700;margin-top:8px;">${escapeHtml(title)}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px;font-size:15px;line-height:1.65;color:#1f2937;">
              ${body}
            </td>
          </tr>
          ${footerRow}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export async function sendWhiteLabelApplicationAdminEmail(
  application: WhiteLabelApplicationPublic
): Promise<void> {
  const reviewUrl = `${appOrigin()}/admin/dashboard/organizations?tab=applications`;
  const html = wrapHtml(
    "New partner application",
    `<p>A new white-label partner application is ready for review.</p>
     <p><strong>${escapeHtml(application.businessName)}</strong><br/>
     ${escapeHtml(application.legalName)} · ${escapeHtml(application.email)}<br/>
     Domain: ${escapeHtml(application.requestedDomain)}<br/>
     Login: ${escapeHtml(application.loginEmail)}</p>
     <p><a href="${reviewUrl}" style="display:inline-block;background:#ff8806;color:#ffffff;text-decoration:none;padding:12px 18px;border-radius:999px;">Open applications</a></p>`
  );
  await sendTransactionalEmail({
    to: ADMIN_TO,
    subject: `White-label application: ${application.businessName}`,
    text: `New white-label application from ${application.businessName} (${application.email}). Review: ${reviewUrl}`,
    html,
    fromName: "PrepCorex",
    skipVerify: true,
    forcePlatformSmtp: true,
  });
}

export async function sendWhiteLabelWelcomeEmail(
  application: WhiteLabelApplicationPublic
): Promise<void> {
  const html = wrapHtml(
    "We received your application",
    `<p>Dear ${escapeHtml(application.legalName)},</p>
     <p>Thank you for applying to become a PrepCorex white-label partner for <strong>${escapeHtml(application.businessName)}</strong>.</p>
     <p>Our team will review your details. We will be in touch soon with the next steps.</p>
     <p>Requested domain: <strong>${escapeHtml(application.requestedDomain)}</strong><br/>
     Application reference: ${escapeHtml(application.id)}</p>
     <p>If you have questions in the meantime, reply to this email.</p>
     <p>Warm regards,<br/>PrepCorex Partner Team</p>`,
    true
  );
  await sendTransactionalEmail({
    to: application.email,
    subject: "We received your PrepCorex white-label application",
    text: `Dear ${application.legalName},\n\nThank you for applying to become a PrepCorex white-label partner for ${application.businessName}. Our team will review your details. We will be in touch soon with the next steps.\n\nPrepCorex Partner Team\n${WHITE_LABEL_PARTNER_PROGRAM_FOOTER}`,
    html,
    fromName: "PrepCorex",
    skipVerify: true,
    forcePlatformSmtp: true,
  });
}

export async function sendWhiteLabelInReviewEmail(
  application: WhiteLabelApplicationPublic
): Promise<void> {
  const html = wrapHtml(
    "Your application is in review",
    `<p>Dear ${escapeHtml(application.legalName)},</p>
     <p>Our team is reviewing your white-label application for <strong>${escapeHtml(application.businessName)}</strong>.</p>
     <p>We will be in touch soon with the next steps.</p>
     <p>Application reference: ${escapeHtml(application.id)}</p>
     <p>Warm regards,<br/>PrepCorex Partner Team</p>`,
    true
  );
  await sendTransactionalEmail({
    to: application.email,
    subject: "Your PrepCorex white-label application is in review",
    text: `Dear ${application.legalName},\n\nOur team is reviewing your white-label application for ${application.businessName}. We will be in touch soon with the next steps.\n\nPrepCorex Partner Team\n${WHITE_LABEL_PARTNER_PROGRAM_FOOTER}`,
    html,
    fromName: "PrepCorex",
    skipVerify: true,
    forcePlatformSmtp: true,
  });
}

export async function sendWhiteLabelDeclinedEmail(
  application: WhiteLabelApplicationPublic,
  reason: string
): Promise<void> {
  const html = wrapHtml(
    "Application update",
    `<p>Dear ${escapeHtml(application.legalName)},</p>
     <p>Thank you for applying to become a white-label partner for <strong>${escapeHtml(application.businessName)}</strong>.</p>
     <p>After review, we are unable to move forward with this application.</p>
     <p><strong>Reason:</strong> ${escapeHtml(reason)}</p>
     <p>If you have questions, reply to this email.</p>
     <p>Warm regards,<br/>PrepCorex Partner Team</p>`,
    true
  );
  await sendTransactionalEmail({
    to: application.email,
    subject: "Update on your PrepCorex white-label application",
    text: `Dear ${application.legalName},\n\nAfter review, we are unable to move forward with this application.\n\nReason: ${reason}\n\nPrepCorex Partner Team\n${WHITE_LABEL_PARTNER_PROGRAM_FOOTER}`,
    html,
    fromName: "PrepCorex",
    skipVerify: true,
    forcePlatformSmtp: true,
  });
}

export async function sendWhiteLabelSetupReminderEmail(
  application: WhiteLabelApplicationPublic
): Promise<void> {
  const html = wrapHtml(
    "Your partner setup is underway",
    `<p>Dear ${escapeHtml(application.legalName)},</p>
     <p>This is a courtesy update on your PrepCorex white-label application for <strong>${escapeHtml(application.businessName)}</strong>.</p>
     <p>We have started work on your partner setup. This usually takes less than 48 hours. If request volume is high, setup can take a little longer, and we will keep you informed.</p>
     <p>Requested domain: <strong>${escapeHtml(application.requestedDomain)}</strong></p>
     <p>Thank you for your patience.<br/>PrepCorex Partner Team</p>`,
    true
  );
  await sendTransactionalEmail({
    to: application.email,
    subject: "Your PrepCorex white-label setup is underway",
    text: `Dear ${application.legalName},\n\nWe have started work on your partner setup. This usually takes less than 48 hours, and may take longer if request volume is high.\n\nPrepCorex Partner Team\n${WHITE_LABEL_PARTNER_PROGRAM_FOOTER}`,
    html,
    fromName: "PrepCorex",
    skipVerify: true,
    forcePlatformSmtp: true,
  });
}
