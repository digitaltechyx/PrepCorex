import type { Metadata } from "next";
import "./globals.css";
import { AuthProvider } from "@/hooks/use-auth";
import { OrganizationProvider } from "@/hooks/use-organization";
import { Toaster } from "@/components/ui/toaster";
import { WhatsAppFloatingButton } from "@/components/whatsapp-floating-button";
import { ViewAsClientProviders } from "@/components/admin/view-as-client-providers";

export const metadata: Metadata = {
  title: "PrepCorex",
  description: "Inventory Management System - Modern inventory management with real-time updates",
  icons: {
    icon: [
      // Provide multiple size hints so browsers scale the SVG appropriately for tabs/shortcuts.
      { url: "/PCX%20Testing-11.svg", type: "image/svg+xml", sizes: "16x16" },
      { url: "/PCX%20Testing-11.svg", type: "image/svg+xml", sizes: "32x32" },
      { url: "/PCX%20Testing-11.svg", type: "image/svg+xml", sizes: "64x64" },
    ],
    apple: "/PCX%20Testing-11.svg",
    shortcut: "/PCX%20Testing-11.svg",
  },
  manifest: "/site.webmanifest",
};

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
              {children}
              <Toaster />
              <WhatsAppFloatingButton />
            </ViewAsClientProviders>
          </OrganizationProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
