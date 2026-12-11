"use client";

import { useEffect, useState } from "react";

/** A star that grows and shrinks, after the terminal's "working" line. */
const FRAMES = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
const FRAME_MS = 120;
/** The frame shown when motion is reduced. */
const STILL = 4;

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The star on its own, for small places such as a badge. */
export function WorkingGlyph({ className = "" }: { className?: string }) {
  const [frame, setFrame] = useState(STILL);
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const timer = setInterval(() => setFrame((f) => (f + 1) % FRAMES.length), FRAME_MS);
    return () => clearInterval(timer);
  }, []);
  return (
    <span aria-hidden="true" className={`inline-block w-[1.1em] text-center leading-none ${className}`}>
      {FRAMES[frame]}
    </span>
  );
}

/**
 * Something is in progress: the star, the label swept by a band of light, and the time it has
 * taken so far. `since` is when the work began (ms since the epoch); without it, the clock
 * starts when this appears. The clock is hidden from screen readers so a live region around
 * this does not announce every second.
 */
export function Working({ label, since, className = "" }: { label: string; since?: number; className?: string }) {
  const [start] = useState(() => since ?? Date.now());
  const [elapsed, setElapsed] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [start]);
  return (
    <span className={`inline-flex items-baseline gap-2 ${className}`}>
      <WorkingGlyph className="text-brand" />
      <span className="shimmer-text">{label}…</span>
      {elapsed !== null && elapsed > 0 ? (
        <span aria-hidden="true" className="text-xs font-normal tabular-nums text-muted">
          {formatElapsed(elapsed)}
        </span>
      ) : null}
    </span>
  );
}
