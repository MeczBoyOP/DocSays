import Link from "next/link";
import { useId } from "react";

/**
 * The DocSays mark: one document page whose lower-left corner becomes a speech bubble's tail,
 * with its corner folded and one line on it marked, the quote an answer stands on. The page
 * and the bubble are one shape: the document is what speaks.
 *
 * Drawn in code, so it is sharp at every size and follows the theme: its fill comes from
 * --mark-a and --mark-b, which the light and dark themes (and any `dark` scope, such as the
 * landing footer) set in globals.css.
 */
export function LogoMark({ className = "size-8" }: { className?: string }) {
  const id = useId();
  const fill = `${id}-fill`;
  return (
    <svg aria-hidden="true" viewBox="0 0 32 32" className={`shrink-0 ${className}`}>
      <defs>
        <linearGradient id={fill} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" style={{ stopColor: "var(--mark-a)" }} />
          <stop offset="100%" style={{ stopColor: "var(--mark-b)" }} />
        </linearGradient>
      </defs>
      {/* The page, with the bubble's tail at its foot. */}
      <path
        d="M8 2.5h11.2L27 10.3V23a3.5 3.5 0 0 1-3.5 3.5H13.2l-5.6 4.2a.6.6 0 0 1-1-.5v-3.9A3.5 3.5 0 0 1 4.5 23V6A3.5 3.5 0 0 1 8 2.5Z"
        fill={`url(#${fill})`}
      />
      {/* The folded corner. */}
      <path d="M19.2 2.5V8a2.3 2.3 0 0 0 2.3 2.3H27Z" fill="#ffffff" fillOpacity="0.38" />
      {/* Two lines of text, and between them the one that is marked. */}
      <rect x="9" y="11" width="7.5" height="1.9" rx="0.95" fill="#ffffff" fillOpacity="0.6" />
      <rect x="9" y="15.4" width="13.5" height="3.6" rx="1.2" fill="#ffffff" />
      <rect x="9" y="21.4" width="10" height="1.9" rx="0.95" fill="#ffffff" fillOpacity="0.6" />
    </svg>
  );
}

const SIZES = {
  md: { mark: "size-7", word: "text-[1.375rem]" },
  lg: { mark: "size-8 sm:size-9", word: "text-[1.5rem] sm:text-[1.75rem]" },
} as const;

/**
 * The DocSays logo, linked: the mark, then the name set in the display face, "Doc" in the
 * heading ink and "Says" in the brand sweep. Type rather than an image, so it changes with
 * the theme and costs no request. Sizes ease, so the landing header can shrink it on scroll.
 */
export function Wordmark({ href = "/", size = "md" }: { href?: string; size?: keyof typeof SIZES }) {
  return (
    <Link
      href={href}
      translate="no"
      className="group inline-flex shrink-0 items-center gap-2 rounded-input focus-visible:outline-offset-4"
    >
      <LogoMark
        className={`${SIZES[size].mark} transition-[width,height,rotate] duration-500 ease-out group-hover:-rotate-6`}
      />
      <span
        className={`font-display leading-none font-bold tracking-[-0.045em] transition-[font-size] duration-500 ease-out ${SIZES[size].word}`}
      >
        <span className="text-heading">Doc</span>
        <span className="text-brand-sweep">Says</span>
      </span>
    </Link>
  );
}
