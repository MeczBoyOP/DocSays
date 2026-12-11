import Link from "next/link";

/** The product name, set in the display face with a single brand-coloured mark. */
export function Wordmark({ href = "/" }: { href?: string }) {
  return (
    <Link
      href={href}
      className="inline-flex items-center gap-2 rounded-input font-display text-xl font-semibold tracking-tight text-ink"
    >
      <span aria-hidden="true" className="bg-brand-gradient inline-block size-3 rounded-full dark:bg-[linear-gradient(115deg,#8f94ff,#b98cff)]" />
      Docsays
    </Link>
  );
}
