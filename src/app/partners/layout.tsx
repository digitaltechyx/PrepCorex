import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Become a PrepCorex White-Label Partner",
  description:
    "Apply to launch your own branded warehouse and fulfillment platform on PrepCorex. Submit your details, review partner agreements, and start setup.",
};

export default function PartnersLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link
        href="https://fonts.googleapis.com/css2?family=Great+Vibes&display=swap"
        rel="stylesheet"
      />
      {children}
    </>
  );
}
