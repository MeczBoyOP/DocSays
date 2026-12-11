"use client";

import Link from "next/link";
import { useRef, type MouseEvent } from "react";

const pill =
  "inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-pill px-6 text-[0.9375rem] font-semibold transition-colors sm:w-auto";

/** Motes of light rising through the panel. Fixed positions, so server and client agree. */
const MOTES = Array.from({ length: 18 }, (_, i) => ({
  left: `${(i * 37 + 11) % 100}%`,
  top: `${(i * 53 + 23) % 100}%`,
  size: i % 3 === 0 ? 3 : 2,
  delay: `${-((i * 1.7) % 9).toFixed(1)}s`,
  duration: `${9 + (i % 5) * 2}s`,
}));

/**
 * The closing panel, in the manner of the Astrylx site: a dark plate inset in the page, with
 * a fine grid, film grain, two drifting pools of emerald and cyan, rising motes, and an
 * emerald light that follows the pointer across it, held back until the moment of the ask.
 *
 * The pointer light is a CSS variable set straight on the element, so moving the mouse
 * never re-renders anything. It stays off for people who ask for reduced motion.
 */
export function ClosingCta() {
  const ref = useRef<HTMLDivElement>(null);

  function onMove(event: MouseEvent<HTMLDivElement>) {
    const panel = ref.current;
    if (!panel || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const rect = panel.getBoundingClientRect();
    panel.style.setProperty("--px", `${event.clientX - rect.left}px`);
    panel.style.setProperty("--py", `${event.clientY - rect.top}px`);
  }

  function onLeave() {
    ref.current?.style.setProperty("--px", "-9999px");
    ref.current?.style.setProperty("--py", "-9999px");
  }

  return (
    <div
      ref={ref}
      onMouseMove={onMove}
      onMouseLeave={onLeave}
      className="cta-plate relative isolate overflow-hidden rounded-panel px-5 py-16 text-center text-white ring-1 ring-white/8 sm:px-10 sm:py-20"
    >
      <div aria-hidden="true" className="line-grid absolute inset-0 opacity-60" />
      <div aria-hidden="true" className="cta-pointer-glow pointer-events-none absolute inset-0" />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="animate-drift absolute top-0 left-1/2 h-104 w-144 -translate-x-1/2 -translate-y-1/2 rounded-full bg-emerald/22 blur-[120px]" />
        <div className="animate-drift-slow absolute -right-20 -bottom-32 h-96 w-96 rounded-full bg-cyan/18 blur-[110px]" />
        {MOTES.map((mote, i) => (
          <span
            key={i}
            className="cta-mote absolute rounded-full bg-[#6ee7b7]"
            style={{
              left: mote.left,
              top: mote.top,
              width: mote.size,
              height: mote.size,
              animationDelay: mote.delay,
              animationDuration: mote.duration,
            }}
          />
        ))}
      </div>

      <div className="relative z-10 mx-auto flex max-w-4xl flex-col items-center">
        <p className="inline-flex items-center gap-3 text-[#6ee7b7]">
          <span aria-hidden="true" className="relative flex size-1.5 shrink-0">
            <span className="animate-pulse-ring absolute inset-0 rounded-full bg-emerald" />
            <span className="relative size-1.5 rounded-full bg-emerald" />
          </span>
          <span className="text-[0.6875rem] font-semibold tracking-[0.2em] uppercase">Next step</span>
          <span aria-hidden="true" className="h-px w-10 bg-linear-to-r from-[#6ee7b7]/60 to-transparent" />
        </p>

        <h2 className="mt-6 max-w-[18ch] font-display text-[clamp(2.2rem,5vw,4rem)] font-semibold leading-[1.04] tracking-[-0.03em] text-balance">
          Start with a document{" "}
          <span className="bg-linear-to-r from-[#34d399] via-[#2dd4bf] to-[#22d3ee] bg-clip-text text-transparent">
            you know well.
          </span>
        </h2>
        <p className="mt-6 max-w-[50ch] text-lg leading-relaxed text-white/70">
          Ask it something you already know the answer to, then open the source and see whether the quote holds up.
        </p>

        <div className="mt-9 flex w-full flex-wrap items-center justify-center gap-4 sm:w-auto">
          <Link
            href="/signup"
            className={`${pill} bg-brand-gradient text-white shadow-[0_0.625rem_1.75rem_-0.5rem_rgb(16_185_129/0.55)] ring-1 ring-white/15`}
          >
            Create an account
            <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </Link>
          <Link href="/login" className={`${pill} border border-white/20 bg-white/5 text-white hover:border-white/40 hover:bg-white/10`}>
            Log in
          </Link>
        </div>
      </div>
    </div>
  );
}
