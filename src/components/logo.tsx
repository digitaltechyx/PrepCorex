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
  const { appName, logoUrl, loading, isMaster } = useOrganization();
  const alt = appName || (isMaster ? "PrepCorex" : "App");

  // Avoid flashing PrepCorex logo on partner hosts while /api/organization/current loads.
  if (loading) {
    return (
      <div
        className={cn(
          "flex items-center",
          isAuth && "w-full justify-center",
          className
        )}
        aria-hidden
      >
        <div
          className={cn(
            "w-full animate-pulse rounded-md bg-muted/60",
            isAuth ? "h-16 max-w-[min(100%,280px)]" : "h-10 max-w-[180px]"
          )}
        />
      </div>
    );
  }

  const src = logoUrl || (isMaster ? brandLogoSrc : null);

  return (
    <Link
      href={href}
      className={cn(
        "flex items-center",
        isAuth && "w-full justify-center",
        className
      )}
    >
      {src ? (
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
      ) : (
        <span
          className={cn(
            "font-headline font-semibold tracking-tight text-foreground",
            isAuth ? "text-2xl sm:text-3xl" : "text-lg"
          )}
        >
          {alt}
        </span>
      )}
    </Link>
  );
}
