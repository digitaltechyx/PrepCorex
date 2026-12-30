export type AccountEmailBrand = {
  brandName?: string | null;
  footerLine?: string | null;
  contactSales?: boolean;
  whiteLabel?: boolean;
};

function brandOf(input?: AccountEmailBrand | null): {
  brandName: string;
  footerLine: string;
  whiteLabel: boolean;
} {
  const whiteLabel = Boolean(input?.whiteLabel);
  const brandName = String(input?.brandName || "").trim() || "PrepCorex";
  const footerLine = whiteLabel
    ? ""
    : String(input?.footerLine || "").trim() ||
      (brandName === "PrepCorex"
        ? "Prep Services FBA LLC · PrepCorex Client Portal"
        : `${brandName} Client Portal`);
  return { brandName, footerLine, whiteLabel };
}

function emailShell(title: string, bodyHtml: string, brand?: AccountEmailBrand | null): string {
  const { brandName, footerLine, whiteLabel } = brandOf(brand);
  const footerRow = whiteLabel
    ? ""
    : `<tr>
            <td style="padding:0 28px 24px;font-size:12px;line-height:1.6;color:#6b7280;">
              ${footerLine}<br />
              This is a transactional message about your account. Please do not reply to automated notices unless you need support.
            </td>
          </tr>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
</head>
<body style="margin:0;padding:0;background:#f4f6fb;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f2937;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f6fb;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e7eb;">
          <tr>
            <td style="background:linear-gradient(135deg,#4338ca,#6366f1);padding:24px 28px;">
              <p style="margin:0;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:rgba(255,255,255,0.85);">${brandName}</p>
              <h1 style="margin:8px 0 0;font-size:22px;line-height:1.3;color:#ffffff;">${title}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              ${bodyHtml}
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

export function buildWelcomeAccountEmail(input: {
  contactName: string;
  companyName: string;
  loginUrl: string;
  brandName?: string | null;
  footerLine?: string | null;
  whiteLabel?: boolean;
}) {
  const brand = brandOf(input);
  const subject = `Welcome to ${brand.brandName} — your account is under review`;
  const text = `Hello ${input.contactName},

Welcome to ${brand.brandName}.

Your account for ${input.companyName} has been created successfully and is currently under review by our team.

Most accounts are reviewed within 1 business day. Once approved, we will send you another email and you can sign in here:
${input.loginUrl}

Thank you for choosing ${brand.brandName}.

${brand.brandName} Team
${brand.footerLine}`;

  const html = emailShell(
    `Welcome to ${brand.brandName}`,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">Hello <strong>${input.contactName}</strong>,</p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">Thank you for creating your ${brand.brandName} account for <strong>${input.companyName}</strong>.</p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">Your registration was received successfully. Your account is now <strong>under review</strong>. Our team typically completes reviews within <strong>1 business day</strong>.</p>
<p style="margin:0 0 20px;font-size:15px;line-height:1.6;">When your account is approved, we will email you again with login instructions. You do not need to take any further action right now.</p>
<p style="margin:0 0 24px;">
  <a href="${input.loginUrl}" style="display:inline-block;background:#4338ca;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;font-size:14px;">Go to Login</a>
</p>
<p style="margin:0;font-size:14px;line-height:1.6;color:#4b5563;">We appreciate your business,<br /><strong>${brand.brandName} Team</strong></p>`,
    brand
  );

  return { subject, text, html };
}

export function buildAccountApprovedEmail(input: {
  contactName: string;
  companyName: string;
  loginUrl: string;
  brandName?: string | null;
  footerLine?: string | null;
  whiteLabel?: boolean;
}) {
  const brand = brandOf(input);
  const subject = `Your ${brand.brandName} account has been approved`;
  const text = `Hello ${input.contactName},

Good news — your ${brand.brandName} account for ${input.companyName} has been approved.

Sign in to complete your profile and accept the Master Service Agreement:
${input.loginUrl}

Welcome aboard,
${brand.brandName} Team
${brand.footerLine}`;

  const html = emailShell(
    "Your account is approved",
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">Hello <strong>${input.contactName}</strong>,</p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">Good news — your ${brand.brandName} account for <strong>${input.companyName}</strong> has been <strong>approved</strong>.</p>
<p style="margin:0 0 20px;font-size:15px;line-height:1.6;">Sign in to complete your business profile, review the Master Service Agreement, and activate your account.</p>
<p style="margin:0 0 24px;">
  <a href="${input.loginUrl}" style="display:inline-block;background:#059669;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;font-size:14px;">Sign in to ${brand.brandName}</a>
</p>
<p style="margin:0;font-size:14px;line-height:1.6;color:#4b5563;">Welcome aboard,<br /><strong>${brand.brandName} Team</strong></p>`,
    brand
  );

  return { subject, text, html };
}

export function buildEmailVerificationEmail(input: {
  contactName?: string;
  verificationUrl: string;
  brandName?: string | null;
  footerLine?: string | null;
  whiteLabel?: boolean;
}) {
  const brand = brandOf(input);
  const greetingName = input.contactName?.trim() || "there";
  const subject = `Verify your ${brand.brandName} email address`;
  const text = `Hello ${greetingName},

Please verify your email address to continue setting up your ${brand.brandName} account.

Verify your email:
${input.verificationUrl}

If you did not create a ${brand.brandName} account, you can ignore this message.

Thanks,
${brand.brandName} Team
${brand.footerLine}`;

  const html = emailShell(
    "Verify your email",
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">Hello <strong>${greetingName}</strong>,</p>
<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">Thanks for registering with <strong>${brand.brandName}</strong>. Please confirm your email address to continue setting up your account.</p>
<p style="margin:0 0 24px;">
  <a href="${input.verificationUrl}" style="display:inline-block;background:#4338ca;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;font-size:14px;">Verify email address</a>
</p>
<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#4b5563;">If the button does not work, copy and paste this link into your browser:</p>
<p style="margin:0 0 20px;font-size:13px;line-height:1.5;word-break:break-all;color:#4338ca;">${input.verificationUrl}</p>
<p style="margin:0 0 8px;font-size:14px;line-height:1.6;color:#4b5563;">If you did not create a ${brand.brandName} account, you can safely ignore this email.</p>
<p style="margin:0;font-size:14px;line-height:1.6;color:#4b5563;">Thanks,<br /><strong>${brand.brandName} Team</strong></p>`,
    brand
  );

  return { subject, text, html };
}

function accountNoticeEmail(input: {
  title: string;
  subject: string;
  contactName: string;
  bodyParagraphs: string[];
  loginUrl?: string;
  buttonLabel?: string;
  buttonColor?: string;
  brandName?: string | null;
  footerLine?: string | null;
  whiteLabel?: boolean;
}) {
  const brand = brandOf(input);
  const greetingName = input.contactName.trim() || "there";
  const text = `Hello ${greetingName},

${input.bodyParagraphs.join("\n\n")}

${input.loginUrl ? `Sign in: ${input.loginUrl}\n\n` : ""}${brand.brandName} Team
${brand.footerLine}`;

  const paragraphsHtml = input.bodyParagraphs
    .map(
      (p) =>
        `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">${p}</p>`
    )
    .join("");

  const buttonHtml = input.loginUrl
    ? `<p style="margin:0 0 24px;">
  <a href="${input.loginUrl}" style="display:inline-block;background:${input.buttonColor || "#4338ca"};color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;font-size:14px;">${input.buttonLabel || "Go to Login"}</a>
</p>`
    : "";

  const html = emailShell(
    input.title,
    `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;">Hello <strong>${greetingName}</strong>,</p>
${paragraphsHtml}
${buttonHtml}
<p style="margin:0;font-size:14px;line-height:1.6;color:#4b5563;">${brand.brandName} Team</p>`,
    brand
  );

  return { subject: input.subject, text, html };
}

export function buildAccountLockedEmail(input: {
  contactName: string;
  loginUrl: string;
  brandName?: string | null;
  contactSales?: boolean;
  whiteLabel?: boolean;
}) {
  const brand = brandOf(input);
  return accountNoticeEmail({
    title: "Account locked",
    subject: `Your ${brand.brandName} account has been locked`,
    contactName: input.contactName,
    brandName: brand.brandName,
    whiteLabel: brand.whiteLabel,
    bodyParagraphs: [
      `Your ${brand.brandName} client account has been locked because there has been no login activity for 30 days, or an administrator locked your account manually.`,
      "You can still sign in to view this notice, but dashboard access is paused until an administrator unlocks your account.",
      input.contactSales
        ? "Please contact the sales team to restore access."
        : "Please contact support or your account administrator to restore access.",
    ],
    loginUrl: input.loginUrl,
    buttonLabel: `Sign in to ${brand.brandName}`,
    buttonColor: "#d97706",
  });
}

export function buildAccountUnlockedEmail(input: {
  contactName: string;
  loginUrl: string;
  brandName?: string | null;
  whiteLabel?: boolean;
}) {
  const brand = brandOf(input);
  return accountNoticeEmail({
    title: "Account unlocked",
    subject: `Your ${brand.brandName} account has been unlocked`,
    contactName: input.contactName,
    brandName: brand.brandName,
    whiteLabel: brand.whiteLabel,
    bodyParagraphs: [
      `Good news — your ${brand.brandName} client account has been unlocked by an administrator.`,
      "You can sign in and use the dashboard again. Your inactivity timer has been reset from today.",
    ],
    loginUrl: input.loginUrl,
    buttonLabel: `Sign in to ${brand.brandName}`,
    buttonColor: "#059669",
  });
}

export function buildAccountDisabledEmail(input: {
  contactName: string;
  loginUrl: string;
  brandName?: string | null;
  contactSales?: boolean;
  whiteLabel?: boolean;
}) {
  const brand = brandOf(input);
  return accountNoticeEmail({
    title: "Account disabled",
    subject: `Your ${brand.brandName} account has been disabled`,
    contactName: input.contactName,
    brandName: brand.brandName,
    whiteLabel: brand.whiteLabel,
    bodyParagraphs: [
      `Your ${brand.brandName} client account has been disabled because there has been no login activity for 60 days, or an administrator disabled your account manually.`,
      "You can still sign in to view this notice, but dashboard access remains unavailable until an administrator re-enables your account.",
      input.contactSales
        ? "Please contact the sales team for assistance."
        : "Please contact support or your account administrator for assistance.",
    ],
    loginUrl: input.loginUrl,
    buttonLabel: `Sign in to ${brand.brandName}`,
    buttonColor: "#dc2626",
  });
}

export function buildAccountEnabledEmail(input: {
  contactName: string;
  loginUrl: string;
  brandName?: string | null;
  whiteLabel?: boolean;
}) {
  const brand = brandOf(input);
  return accountNoticeEmail({
    title: "Account re-enabled",
    subject: `Your ${brand.brandName} account has been re-enabled`,
    contactName: input.contactName,
    brandName: brand.brandName,
    whiteLabel: brand.whiteLabel,
    bodyParagraphs: [
      `Your ${brand.brandName} client account has been re-enabled by an administrator.`,
      "You can sign in and use the dashboard again. Your inactivity timer has been reset from today.",
    ],
    loginUrl: input.loginUrl,
    buttonLabel: `Sign in to ${brand.brandName}`,
    buttonColor: "#059669",
  });
}

export function buildAccountDeletedEmail(input: {
  contactName: string;
  loginUrl: string;
  brandName?: string | null;
  contactSales?: boolean;
  whiteLabel?: boolean;
}) {
  const brand = brandOf(input);
  return accountNoticeEmail({
    title: "Account deleted",
    subject: `Your ${brand.brandName} account has been deleted`,
    contactName: input.contactName,
    brandName: brand.brandName,
    whiteLabel: brand.whiteLabel,
    bodyParagraphs: [
      `Your ${brand.brandName} client account has been deleted by an administrator.`,
      input.contactSales
        ? "If you believe this was done in error, please contact the sales team."
        : "If you believe this was done in error, please contact support. Accounts can be restored by an administrator when appropriate.",
    ],
    loginUrl: input.loginUrl,
    buttonLabel: "Contact via login page",
    buttonColor: "#6b7280",
  });
}

export function buildAccountRestoredEmail(input: {
  contactName: string;
  loginUrl: string;
  brandName?: string | null;
  whiteLabel?: boolean;
}) {
  const brand = brandOf(input);
  return accountNoticeEmail({
    title: "Account restored",
    subject: `Your ${brand.brandName} account has been restored`,
    contactName: input.contactName,
    brandName: brand.brandName,
    whiteLabel: brand.whiteLabel,
    bodyParagraphs: [
      `Your ${brand.brandName} client account has been restored by an administrator.`,
      "You can sign in and use the dashboard again. Your inactivity timer has been reset from today.",
    ],
    loginUrl: input.loginUrl,
    buttonLabel: `Sign in to ${brand.brandName}`,
    buttonColor: "#059669",
  });
}
