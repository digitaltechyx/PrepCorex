"use client";

import Link from "next/link";
import { cn } from "@/lib/utils";
import { useOrganization } from "@/hooks/use-organization";

/** Public URL for the PrepCorex wordmark SVG (spaces URL-encoded). */
export const brandLogoSrc = "/PCX%20Testing-16.svg";

type LogoProps = {
  className?: string;
  href?: string;
  /**
   * `auth` — larger, centered (login / register / register-agent).
   * `default` — sidebars, compact headers.
   */
  variant?: "default" | "auth";
};

export function Logo({ className, variant = "default", href = "/" }: LogoProps) {
  const isAuth = variant === "auth";
  const { appName, logoUrl } = useOrganization();
  const src = logoUrl || brandLogoSrc;
  const alt = appName || "PrepCorex";

  return (
    <Link
      href={href}
      className={cn(
        "flex items-center",
        isAuth && "w-full justify-center",
        className
      )}
    >
      <img
        src={src}
        alt={alt}
        className={cn(
          "h-auto w-full object-contain",
          isAuth
            ? "max-h-28 max-w-[min(100%,min(92vw,560px))] object-center sm:max-h-32 md:max-h-36"
            : "max-h-16 max-w-[min(100%,420px)] object-left sm:max-h-[4.5rem]"
        )}
        width={418}
        height={100}
        decoding="async"
      />
    </Link>
  );
}
