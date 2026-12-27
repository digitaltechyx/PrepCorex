"use client";

import { useOrganization } from "@/hooks/use-organization";

/** Invoice / quotation mark: PrepCorex on master, partner upload only on white-label hosts. */
export function BrandedDocumentLogo({ className }: { className?: string }) {
  const { isMaster, logoUrl, appName } = useOrganization();
  if (isMaster) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img src="/quote-logo.png" alt="Prep Services FBA" className={className} />
    );
  }
  if (!logoUrl) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={logoUrl} alt={appName || "Logo"} className={className} />
  );
}
