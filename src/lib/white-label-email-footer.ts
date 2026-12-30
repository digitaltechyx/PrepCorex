export const WHITE_LABEL_PARTNER_PROGRAM_FOOTER = "PrepCorex White-Label Partner Program";

export function whiteLabelPartnerProgramOrigin(): string {
  return String(process.env.NEXT_PUBLIC_APP_URL || "https://prepcorex.com").replace(/\/$/, "");
}

export function whiteLabelPartnerProgramLogoUrl(): string {
  return `${whiteLabelPartnerProgramOrigin()}/prepcorex-partners-logo.png`;
}

/** Navy footer used only on the four PrepCorex partner application emails. */
export function whiteLabelPartnerProgramFooterCellHtml(): string {
  const logoUrl = whiteLabelPartnerProgramLogoUrl();
  return `<td style="background:#0f172a;padding:24px 32px;color:#ffffff;">
              <div style="font-size:12px;letter-spacing:0.18em;text-transform:uppercase;color:#ff8806;">${WHITE_LABEL_PARTNER_PROGRAM_FOOTER}</div>
              <img src="${logoUrl}" alt="PrepCorex" width="180" style="display:block;margin-top:14px;height:40px;width:auto;border:0;" />
            </td>`;
}

export function escapeWhiteLabelEmailHtml(value: string): string {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function brandWhiteLabelEmailCopy(text: string, brandName: string): string {
  const brand = String(brandName || "").trim();
  if (!brand) return String(text || "");
  return String(text || "")
    .split("Prep Services FBA")
    .join(brand)
    .split("PrepCorex")
    .join(brand);
}

export function wrapWhiteLabelPlainEmailHtml(input: {
  title?: string;
  bodyText: string;
  brandName?: string;
}): string {
  const title = String(input.title || "").trim();
  const brandName = String(input.brandName || "").trim();
  const body = escapeWhiteLabelEmailHtml(input.bodyText).replace(/\n/g, "<br/>");
  const headerLabel = brandName || "PrepCorex White-label";
  return `<!DOCTYPE html>
<html>
<body style="margin:0;padding:0;background:#fff8f1;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#fff8f1;padding:32px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e8ecf1;">
          <tr>
            <td style="background:#0f172a;padding:28px 32px;color:#ffffff;">
              <div style="font-size:12px;letter-spacing:0.18em;text-transform:uppercase;color:#ff8806;">${escapeWhiteLabelEmailHtml(headerLabel)}</div>
              ${title ? `<div style="font-size:24px;font-weight:700;margin-top:8px;">${escapeWhiteLabelEmailHtml(title)}</div>` : ""}
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px;font-size:15px;line-height:1.65;color:#1f2937;">
              ${body}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
