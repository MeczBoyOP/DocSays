import Link from "next/link";
import type { ReactNode } from "react";

const TONES = {
  brand: {
    pill: "bg-brand-gradient text-white shadow-[0_0.625rem_1.5rem_-0.75rem_rgb(58_31_214/0.7)]",
    circle: "bg-brand-gradient text-white",
  },
  ink: { pill: "bg-ink text-paper", circle: "bg-ink text-paper" },
  light: { pill: "bg-white text-indigo", circle: "bg-white text-indigo" },
} as const;

/**
 * A call to action drawn as a pill with a round arrow beside it. Both halves are one link,
 * so it is one stop for the keyboard; the arrow turns on hover.
 */
export function ArrowPill({
  href,
  tone = "brand",
  size = "lg",
  className = "",
  children,
}: {
  href: string;
  tone?: keyof typeof TONES;
  size?: "md" | "lg";
  className?: string;
  children: ReactNode;
}) {
  const t = TONES[tone];
  const height = size === "lg" ? "h-12" : "h-11";
  return (
    <Link href={href} className={`group inline-flex shrink-0 items-center gap-1 rounded-pill ${className}`}>
      <span
        className={`inline-flex ${height} items-center whitespace-nowrap rounded-pill font-semibold ${
          size === "lg" ? "px-6 text-[0.9375rem]" : "px-3.5 text-sm sm:px-5"
        } ${t.pill}`}
      >
        {children}
      </span>
      <span
        aria-hidden="true"
        className={`inline-flex ${height} aspect-square items-center justify-center rounded-full ${t.circle}`}
      >
        <svg
          viewBox="0 0 24 24"
          className="size-4 transition-transform duration-200 group-hover:rotate-45"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M8 16 16 8M9.5 8H16v6.5" />
        </svg>
      </span>
    </Link>
  );
}
