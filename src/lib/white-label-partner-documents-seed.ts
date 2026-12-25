import { PLATFORM_DOCUMENT_CONTENT_SCHEMA_VERSION } from "@/lib/platform-documents-types";
import type { WhiteLabelPartnerDocument, WhiteLabelPartnerDocumentSlug } from "@/lib/white-label-partner-types";
import { WHITE_LABEL_PARTNER_DOCUMENT_LABELS } from "@/lib/white-label-partner-types";

function nowIso() {
  return new Date().toISOString();
}

const SEED: Record<
  WhiteLabelPartnerDocumentSlug,
  Pick<WhiteLabelPartnerDocument, "title" | "subtitle" | "headerLine" | "footerLine" | "sections">
> = {
  msa: {
    title: WHITE_LABEL_PARTNER_DOCUMENT_LABELS.msa.title,
    subtitle: "Agreement between Prep Services FBA LLC and the white-label partner",
    headerLine: "PREP SERVICES FBA LLC | White-label Partner MSA",
    footerLine: "Prep Services FBA LLC",
    sections: [
      {
        title: "1. Parties and purpose",
        body: "This White-label Partner Master Service Agreement is entered into by Prep Services FBA LLC (\"PrepCorex\") and the business named in the partner application (\"Partner\"). It governs Partner's use of the PrepCorex platform under Partner's own brand, domain, and client relationships.",
      },
      {
        title: "2. White-label license",
        body: "PrepCorex grants Partner a limited, non-exclusive, non-transferable right to offer the platform to Partner's clients under Partner branding. Partner may not resell source code, reverse engineer the platform, or present PrepCorex as the client-facing brand unless separately agreed in writing.",
      },
      {
        title: "3. Partner responsibilities",
        body: "Partner is responsible for its client contracts, pricing, support communications, brand claims, tax collection where applicable, and lawful use of the platform. Partner must keep login credentials confidential and notify PrepCorex promptly of any suspected unauthorized access.",
      },
      {
        title: "4. Setup and go-live",
        body: "After PrepCorex accepts an application, setup typically completes in less than 48 hours. Timing may extend when request volume is high, domain verification is pending, or additional brand assets are required. Partner will provide accurate business, domain, and login details.",
      },
      {
        title: "5. Fees and commercial terms",
        body: "Commercial terms, including subscription or usage fees, are set out in the Partner Terms or a written order. Failure to pay may result in suspension of the partner environment after notice.",
      },
      {
        title: "6. Data protection",
        body: "Each party will process personal data only as needed to provide the services and as described in the Partner Privacy Policy. Partner remains responsible for notices and consents required for its own clients.",
      },
      {
        title: "7. Intellectual property",
        body: "PrepCorex retains all rights in the platform, software, and documentation. Partner retains rights in its trademarks, logos, and client relationships. Feedback may be used by PrepCorex to improve the platform.",
      },
      {
        title: "8. Term and termination",
        body: "This agreement begins when Partner signs the application and continues until terminated. Either party may terminate for material breach that remains uncured after written notice. Upon termination, Partner access may be disabled and client data handled according to the Privacy Policy and applicable law.",
      },
      {
        title: "9. Limitation of liability",
        body: "To the fullest extent permitted by law, PrepCorex is not liable for indirect, incidental, or consequential damages. Aggregate liability arising out of this agreement is limited to fees paid by Partner to PrepCorex in the three months before the claim.",
      },
      {
        title: "10. Acceptance",
        body: "By typing a legal name and submitting the partner application, the authorized representative confirms they have authority to bind the business and that they have reviewed and accepted this agreement, the Partner Terms, and the Partner Privacy Policy.",
      },
    ],
  },
  terms: {
    title: WHITE_LABEL_PARTNER_DOCUMENT_LABELS.terms.title,
    subtitle: "Commercial and operating terms for white-label partners",
    headerLine: "PREP SERVICES FBA LLC | White-label Partner Terms",
    footerLine: "Prep Services FBA LLC",
    sections: [
      {
        title: "1. Scope",
        body: "These Terms apply to every approved white-label partner environment, including the partner domain, admin login, branding, and client workspaces created under that organization.",
      },
      {
        title: "2. Acceptable use",
        body: "Partner will not use the platform for unlawful activity, spam, credential sharing outside its team, or attempts to disrupt PrepCorex systems. PrepCorex may suspend access that creates security, legal, or operational risk.",
      },
      {
        title: "3. Branding and domain",
        body: "Partner is responsible for domain ownership, DNS, and brand assets. PrepCorex may require verification before a custom domain is marked live. Placeholder or third-party icon URLs should be replaced with Partner's own logo and favicon.",
      },
      {
        title: "4. Support",
        body: "PrepCorex provides platform support to the partner operator. Partner remains the first line of support for its own clients unless a different support model is agreed in writing.",
      },
      {
        title: "5. Changes",
        body: "PrepCorex may update these Terms by publishing a new version. Continued use of the partner environment after notice constitutes acceptance of the updated Terms.",
      },
    ],
  },
  privacy: {
    title: WHITE_LABEL_PARTNER_DOCUMENT_LABELS.privacy.title,
    subtitle: "How partner application and environment data is handled",
    headerLine: "PREP SERVICES FBA LLC | White-label Partner Privacy",
    footerLine: "Prep Services FBA LLC",
    sections: [
      {
        title: "1. Information we collect",
        body: "When you apply, we collect your legal name, contact details, business information, tax identifier, requested domain, login email, and signed acceptance records. After go-live, the partner environment stores operational data needed to run warehouse and client workflows.",
      },
      {
        title: "2. How we use information",
        body: "We use application data to review eligibility, create the partner organization, send status emails, prevent abuse, and meet legal obligations. We do not sell partner application data.",
      },
      {
        title: "3. Sharing",
        body: "We share information with service providers that host, email, or secure the platform, and when required by law. Partner client data is isolated to the partner organization except where PrepCorex staff need access for support or security.",
      },
      {
        title: "4. Retention and security",
        body: "Application records are retained while needed for onboarding, audit, and legal purposes. Login passwords submitted with an application are stored encrypted and used only to create the partner owner account after approval.",
      },
      {
        title: "5. Contact",
        body: "Privacy questions may be sent to info@prepservicesfba.com. Prep Services FBA LLC, New Jersey, USA.",
      },
    ],
  },
};

export function getSeedWhiteLabelPartnerDocument(
  slug: WhiteLabelPartnerDocumentSlug
): WhiteLabelPartnerDocument {
  const seed = SEED[slug];
  const now = nowIso();
  return {
    slug,
    audience: "white_label_partner",
    title: seed.title,
    subtitle: seed.subtitle,
    headerLine: seed.headerLine,
    footerLine: seed.footerLine,
    showDocumentControlHeading: slug === "msa",
    sections: seed.sections,
    version: 1,
    effectiveAt: now,
    contentSchemaVersion: PLATFORM_DOCUMENT_CONTENT_SCHEMA_VERSION,
    updatedAt: now,
    updatedByName: "System",
    organizationName: "PrepCorex",
    documentControl: [
      { field: "Document", value: seed.title },
      { field: "Version", value: "1.0" },
      { field: "Audience", value: "White-label partner applicants" },
      { field: "Approved By", value: "Prep Services FBA LLC" },
      { field: "Status", value: "Active" },
    ],
  };
}
