import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PartnerLandingPage } from "@/components/partners/partner-landing-page";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";

export default async function PartnersPage() {
  const headerList = await headers();
  const host = readAppHostFromHeaders(headerList);
  const resolved = await resolveOrganizationForHost(host);
  if (!resolved.ok || !resolved.organization.isMaster) {
    redirect("/login");
  }
  return <PartnerLandingPage />;
}
