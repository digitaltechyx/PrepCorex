const crypto = require("crypto");
const nodemailer = require("nodemailer");

const MASTER_ORGANIZATION_ID = "prepcorex";
const PREFIX = "enc.v1";
const SCRYPT_SALT = "prepcorex-org-connectors-v1";
const keyCache = new Map();

function asString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function isWhiteLabelOrganizationId(organizationId) {
  const id = asString(organizationId);
  return Boolean(id) && id !== MASTER_ORGANIZATION_ID;
}

function normalizeSecret(raw) {
  return String(raw || "")
    .replace(/^\uFEFF/, "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
}

function candidateSecrets() {
  return Array.from(
    new Set(
      [
        process.env.ORG_CONNECTORS_SECRET,
        process.env.GOOGLE_CLIENT_SECRET,
        process.env.STRIPE_SECRET_KEY,
      ]
        .map(normalizeSecret)
        .filter(Boolean)
    )
  );
}

function keyFromSecret(secret) {
  const cached = keyCache.get(secret);
  if (cached) return cached;
  const key = crypto.scryptSync(secret, SCRYPT_SALT, 32);
  keyCache.set(secret, key);
  return key;
}

function parseEncryptedPayload(payload) {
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

function isEncryptedOrgSecret(value) {
  return typeof value === "string" && value.startsWith(`${PREFIX}.`);
}

function decryptOrgSecret(payload) {
  const { iv, tag, data } = parseEncryptedPayload(payload);
  const secrets = candidateSecrets();
  if (secrets.length === 0) {
    throw new Error(
      "ORG_CONNECTORS_SECRET is required on Cloud Functions to send white-label partner email."
    );
  }
  let lastError = null;
  for (const secret of secrets) {
    try {
      const decipher = crypto.createDecipheriv("aes-256-gcm", keyFromSecret(secret), iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
    } catch (error) {
      lastError = error;
    }
  }
  console.error("[partner-email] decrypt failed", { candidateCount: secrets.length, lastError });
  throw new Error("Partner SMTP password could not be unlocked.");
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function brandWhiteLabelEmailCopy(text, brandName) {
  const brand = asString(brandName);
  if (!brand) return String(text || "");
  return String(text || "")
    .split("Prep Services FBA")
    .join(brand)
    .split("PrepCorex")
    .join(brand);
}

function wrapWhiteLabelPlainEmailHtml(input) {
  const title = asString(input.title);
  const brandName = asString(input.brandName);
  const body = escapeHtml(input.bodyText).replace(/\n/g, "<br/>");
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
              <div style="font-size:12px;letter-spacing:0.18em;text-transform:uppercase;color:#ff8806;">${escapeHtml(headerLabel)}</div>
              ${title ? `<div style="font-size:24px;font-weight:700;margin-top:8px;">${escapeHtml(title)}</div>` : ""}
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

async function loadOrganization(db, organizationId) {
  const id = asString(organizationId);
  if (!id) return null;
  const snap = await db.collection("organizations").doc(id).get();
  if (!snap.exists) return null;
  return { id, ...(snap.data() || {}) };
}

function brandNameFromOrganization(org) {
  if (!org) return "Support";
  const branding = org.branding || {};
  return (
    asString(branding.emailFromName) ||
    asString(branding.appName) ||
    asString(org.name) ||
    "Support"
  );
}

function loginUrlFromOrganization(org) {
  const domain = asString(org && org.primaryDomain)
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  return domain ? `https://${domain}/login` : "/login";
}

async function resolvePartnerSmtpConfig(db, organizationId) {
  const id = asString(organizationId);
  if (!isWhiteLabelOrganizationId(id)) return null;
  const org = await loadOrganization(db, id);
  const smtp = org && org.connectors && org.connectors.smtp;
  if (!smtp || !smtp.enabled) {
    throw new Error(
      "This white-label organization has not set up its own email yet. Save the partner SMTP settings before sending."
    );
  }
  const stored = asString(smtp.passwordEnc) || asString(smtp.passwordEncrypted) || asString(smtp.password);
  if (!stored) {
    throw new Error(
      "Partner SMTP is enabled but no password is saved. Save the partner mailbox password before sending."
    );
  }
  const password = isEncryptedOrgSecret(stored) ? decryptOrgSecret(stored) : stored;
  if (!password) {
    throw new Error("Partner SMTP password is empty. Re-enter it in Organization settings and save.");
  }
  const smtpHost = asString(smtp.host);
  const smtpUser = asString(smtp.user);
  const smtpFrom = asString(smtp.fromEmail) || smtpUser;
  if (!smtpHost || !smtpUser || !smtpFrom) {
    throw new Error("Partner SMTP host, username, and from address are required.");
  }
  return {
    smtpHost,
    smtpPort: Number(smtp.port) || 587,
    smtpUser,
    smtpPassword: password,
    smtpSecure: Boolean(smtp.secure),
    smtpFrom,
    smtpFromName: asString(smtp.fromName) || brandNameFromOrganization(org),
    brandName: brandNameFromOrganization(org),
    loginUrl: loginUrlFromOrganization(org),
    organizationId: id,
  };
}

function createTransporterFromConfig(cfg) {
  return nodemailer.createTransport({
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpSecure,
    requireTLS: !cfg.smtpSecure,
    auth: { user: cfg.smtpUser, pass: cfg.smtpPassword },
    tls: { rejectUnauthorized: false },
  });
}

async function resolveUserOrganizationId(db, userId) {
  const uid = asString(userId);
  if (!uid) return null;
  const snap = await db.collection("users").doc(uid).get();
  const orgId = asString(snap.exists ? snap.data().organizationId : "");
  return isWhiteLabelOrganizationId(orgId) ? orgId : null;
}

async function resolveOrganizationIdForEmail(db, email) {
  const raw = asString(email);
  if (!raw) return null;
  const lower = raw.toLowerCase();
  let snap = await db.collection("users").where("email", "==", lower).limit(1).get();
  if (snap.empty && raw !== lower) {
    snap = await db.collection("users").where("email", "==", raw).limit(1).get();
  }
  if (snap.empty) return null;
  const orgId = asString(snap.docs[0].data().organizationId);
  return isWhiteLabelOrganizationId(orgId) ? orgId : null;
}

function isPartnerOperatorDoc(data) {
  if (!data) return false;
  const orgId = asString(data.organizationId);
  const orgRole = asString(data.organizationRole);
  return (
    isWhiteLabelOrganizationId(orgId) &&
    (orgRole === "org_owner" || orgRole === "org_admin" || orgRole === "org_staff")
  );
}

async function resolveSenderWhiteLabelOrganizationId(db, uid) {
  const id = asString(uid);
  if (!id) return null;
  const snap = await db.collection("users").doc(id).get();
  const data = snap.exists ? snap.data() || {} : {};
  return isPartnerOperatorDoc(data) ? asString(data.organizationId) : null;
}

async function sendWhiteLabelMail(cfg, input) {
  const transporter = createTransporterFromConfig(cfg);
  const brandedSubject = brandWhiteLabelEmailCopy(input.subject, cfg.brandName);
  const brandedText = brandWhiteLabelEmailCopy(input.text, cfg.brandName);
  const html =
    input.html ||
    wrapWhiteLabelPlainEmailHtml({
      title: brandedSubject,
      bodyText: brandWhiteLabelEmailCopy(input.text, cfg.brandName),
      brandName: cfg.brandName,
    });
  await transporter.sendMail({
    from: `${cfg.smtpFromName} <${cfg.smtpFrom}>`,
    to: input.to,
    subject: brandedSubject,
    text: brandedText,
    html,
    attachments: input.attachments || [],
    replyTo: cfg.smtpFrom,
  });
  return { subject: brandedSubject, message: brandedText };
}

module.exports = {
  MASTER_ORGANIZATION_ID,
  isWhiteLabelOrganizationId,
  brandWhiteLabelEmailCopy,
  wrapWhiteLabelPlainEmailHtml,
  resolvePartnerSmtpConfig,
  resolveUserOrganizationId,
  resolveOrganizationIdForEmail,
  resolveSenderWhiteLabelOrganizationId,
  sendWhiteLabelMail,
  loadOrganization,
  brandNameFromOrganization,
  loginUrlFromOrganization,
};
