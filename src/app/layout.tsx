import type { Metadata } from "next";
import { headers } from "next/headers";
import "./globals.css";
import { AuthProvider } from "@/hooks/use-auth";
import { OrganizationProvider } from "@/hooks/use-organization";
import { Toaster } from "@/components/ui/toaster";
import { WhatsAppFloatingButton } from "@/components/whatsapp-floating-button";
import { ViewAsClientProviders } from "@/components/admin/view-as-client-providers";
import { PartnerHardNavigation } from "@/components/partner-hard-navigation";
import { OrganizationUnavailableGate } from "@/components/organization-unavailable-gate";
import {
  resolveAppDisplayName,
  resolveFaviconUrl,
} from "@/lib/organization-branding";
import { isMasterAppHost } from "@/lib/organization-host";
import {
  readAppHostFromHeaders,
  resolveOrganizationForHost,
} from "@/lib/organization-resolve-server";

const PREPCOREX_ICONS: NonNullable<Metadata["icons"]> = {
  icon: [
    // Provide multiple size hints so browsers scale the SVG appropriately for tabs/shortcuts.
    { url: "/PCX%20Testing-11.svg", type: "image/svg+xml", sizes: "16x16" },
    { url: "/PCX%20Testing-11.svg", type: "image/svg+xml", sizes: "32x32" },
    { url: "/PCX%20Testing-11.svg", type: "image/svg+xml", sizes: "64x64" },
  ],
  apple: "/PCX%20Testing-11.svg",
  shortcut: "/PCX%20Testing-11.svg",
};

export async function generateMetadata(): Promise<Metadata> {
  try {
    const headerList = await headers();
    const host = readAppHostFromHeaders(headerList);
    const resolved = await resolveOrganizationForHost(host);
    if (resolved.ok && !resolved.organization.isMaster) {
      const org = resolved.organization;
      const title = resolveAppDisplayName(org.branding, org.name);
      const favicon = resolveFaviconUrl(org.branding);
      return {
        title,
        description:
          String(org.branding?.loginTagline || "").trim() ||
          `${title} inventory management`,
        icons: favicon
          ? {
              icon: [{ url: favicon }],
              apple: favicon,
              shortcut: favicon,
            }
          : { icon: [] },
        // Avoid serving the PrepCorex webmanifest name/icons on partner hosts.
        manifest: undefined,
      };
    }
    if (!resolved.ok || !isMasterAppHost(host)) {
      return {
        title: "Portal",
        description: "Inventory management",
        icons: { icon: [] },
        manifest: undefined,
      };
    }
  } catch (e) {
    console.error("[layout] generateMetadata org resolve failed", e);
    try {
      const headerList = await headers();
      const host = readAppHostFromHeaders(headerList);
      if (!isMasterAppHost(host)) {
        return {
          title: "Portal",
          description: "Inventory management",
          icons: { icon: [] },
          manifest: undefined,
        };
      }
    } catch {
      /* master metadata below */
    }
  }

  return {
    title: "PrepCorex",
    description:
      "Inventory Management System - Modern inventory management with real-time updates",
    icons: PREPCOREX_ICONS,
    manifest: "/site.webmanifest",
  };
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link
          rel="preconnect"
          href="https://fonts.gstatic.com"
          crossOrigin="anonymous"
        />
        <link
          href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="font-body antialiased">
        <AuthProvider>
          <OrganizationProvider>
            <ViewAsClientProviders>
              <PartnerHardNavigation />
              <OrganizationUnavailableGate>{children}</OrganizationUnavailableGate>
              <Toaster />
              <WhatsAppFloatingButton />
            </ViewAsClientProviders>
          </OrganizationProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
