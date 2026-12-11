"use client";

import { useEffect, useState } from "react";
import { Wordmark } from "../Wordmark";
import { HeaderActions } from "./HeaderActions";

const NAV = [
  { href: "#refusals", label: "What it won’t do" },
  { href: "#steps", label: "How it works" },
  { href: "#yours", label: "Privacy" },
];

/** How far the page moves before the bar condenses. */
const SCROLL_THRESHOLD = 24;

function useScrolled(threshold: number) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > threshold);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [threshold]);
  return scrolled;
}

const SECTION_IDS = NAV.map((item) => item.href.slice(1));

/** The section in the middle band of the screen, so its link stays lit while you read it. */
function useCurrentSection() {
  const [current, setCurrent] = useState<string | null>(null);
  useEffect(() => {
    // The ids are on the headings; the whole section is what you are reading.
    const targets = SECTION_IDS.flatMap((id) => {
      const heading = document.getElementById(id);
      const section = heading?.closest("section") ?? heading;
      return section ? [{ id, section }] : [];
    });
    if (targets.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = targets.find((t) => t.section === entry.target)?.id;
          if (!id) continue;
          if (entry.isIntersecting) setCurrent(id);
          else setCurrent((was) => (was === id ? null : was));
        }
      },
      { rootMargin: "-45% 0px -50% 0px" },
    );
    targets.forEach((t) => observer.observe(t.section));
    return () => observer.disconnect();
  }, []);
  return current;
}

/**
 * The landing page's header, in the manner of the Astrylx site: full width and transparent
 * over the hero, then contracting into a floating frosted bar once the page moves. Both
 * states are one element, so the change is a height, padding and surface transition
 * rather than a swap. The bar's surface bleeds past the content column while its contents
 * stay on it, so the logo lines up with every heading below in both states.
 */
export function LandingHeader({ container }: { container: string }) {
  const scrolled = useScrolled(SCROLL_THRESHOLD);
  const current = useCurrentSection();
  const [hovered, setHovered] = useState<string | null>(null);

  return (
    <>
      <header
        className={`fixed inset-x-0 top-0 z-40 pt-[env(safe-area-inset-top)] transition-[padding] duration-500 ease-out ${
          scrolled ? "md:pt-2.5" : "md:pt-4"
        }`}
      >
        <div className={container}>
          <div
            className={`relative -mx-4 flex items-center justify-between gap-4 px-4 transition-[height,background-color,border-color,box-shadow,border-radius] duration-500 ease-out ${
              scrolled
                ? "h-16 border border-line bg-paper/90 shadow-[0_0.75rem_2rem_-1rem_rgb(10_30_24/0.22)] backdrop-blur-xl backdrop-saturate-150 max-md:rounded-none max-md:border-x-0 max-md:border-t-0 md:h-14 md:rounded-card"
                : "h-16 rounded-card border border-transparent md:h-18"
            }`}
          >
            <Wordmark size={scrolled ? "md" : "lg"} />

            <nav aria-label="On this page" className="absolute left-1/2 -translate-x-1/2 max-lg:hidden">
              <ul className="flex items-center gap-1" onMouseLeave={() => setHovered(null)}>
                {NAV.map((item) => {
                  const id = item.href.slice(1);
                  const isCurrent = current === id;
                  const isLit = hovered === id;
                  return (
                    <li key={item.href} onMouseEnter={() => setHovered(id)}>
                      <a
                        href={item.href}
                        aria-current={isCurrent ? "location" : undefined}
                        className={`relative inline-flex h-9 items-center px-3.5 text-sm whitespace-nowrap transition-colors duration-200 ${
                          isCurrent ? "font-semibold text-brand" : isLit ? "font-medium text-ink" : "font-medium text-muted"
                        }`}
                      >
                        <span className="relative">
                          {item.label}
                          {/* Hover or current: a dot rises in under the word. */}
                          <span
                            aria-hidden="true"
                            className={`bg-brand-gradient absolute -bottom-1.5 left-1/2 size-1 -translate-x-1/2 rounded-full transition-[opacity,scale,translate] duration-300 ${
                              isLit || isCurrent ? "translate-y-0 scale-100 opacity-100" : "translate-y-1 scale-0 opacity-0"
                            }`}
                          />
                        </span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            </nav>

            <HeaderActions compact={scrolled} />
          </div>
        </div>
      </header>
      {/* Holds the header's unscrolled height in the flow, since the header itself is fixed. */}
      <div aria-hidden="true" className="h-[calc(4rem+env(safe-area-inset-top))] shrink-0 md:h-[5.5rem]" />
    </>
  );
}
