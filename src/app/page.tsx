import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { HomeGateway } from "@/components/marketing/home-gateway";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";

export const metadata: Metadata = {
  title: "PrepCorex | Warehouse & Fulfillment Operations, Connected",
  description:
    "Run receiving, inventory, prep, picking, packing, shipping, returns, billing, and client visibility from one connected fulfillment platform.",
  keywords: [
    "warehouse management",
    "3PL software",
    "prep center software",
    "inventory management",
    "fulfillment operations",
    "shipping management",
  ],
  openGraph: {
    title: "PrepCorex | From inbound to dispatched. Every unit under control.",
    description:
      "The connected operating platform for modern prep centers, warehouses, and fulfillment teams.",
    type: "website",
  },
};

export default async function Home() {
  const headerList = await headers();
  const host = readAppHostFromHeaders(headerList);
  const resolved = await resolveOrganizationForHost(host);
  // Partner domains are login-only. A server redirect avoids the client
  // handoff that can stick on "Opening … login…".
  if (!resolved.ok || !resolved.organization.isMaster) {
    redirect("/login");
  }
  return <HomeGateway />;
}
