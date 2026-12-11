import Image from "next/image";
import Link from "next/link";
import logoDark from "@/public/brand/docsays-logo-dark.png";
import logoLight from "@/public/brand/docsays-logo-light.png";

/**
 * The DocSays logo, linked. Two drawings of one logo: navy "Doc" for light surfaces and
 * white "Doc" for dark ones. The `dark` variant follows the theme and also any `dark` scope
 * (the landing footer), so the right one shows on every surface.
 */
export function Wordmark({ href = "/", size = "md" }: { href?: string; size?: "md" | "lg" }) {
  const height = size === "lg" ? "h-9 sm:h-11" : "h-8";
  return (
    <Link href={href} className="inline-flex shrink-0 items-center rounded-input">
      {/* Only one is displayed at a time; the hidden one is skipped by screen readers too. */}
      <Image src={logoLight} alt="DocSays" priority className={`${height} w-auto dark:hidden`} />
      <Image src={logoDark} alt="DocSays" priority className={`${height} hidden w-auto dark:block`} />
    </Link>
  );
}
