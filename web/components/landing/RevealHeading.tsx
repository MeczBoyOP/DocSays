"use client";

import { Fragment, useEffect, useRef, type CSSProperties } from "react";

type Token = { text: string; highlight: boolean; spaced: boolean };

/**
 * Split into words, carrying the highlight down from a {brace group}. Braces are resolved
 * before splitting on spaces, so a highlight can span several words, and each word remembers
 * whether a space came before it, so punctuation right after a highlight stays against it.
 */
function tokenize(input: string): Token[] {
  return input
    .split(/(\{[^{}]*\})/g)
    .filter(Boolean)
    .flatMap((part) => {
      const highlight = part.startsWith("{") && part.endsWith("}");
      const body = highlight ? part.slice(1, -1) : part;
      return body
        .split(/(?=\s)/)
        .map((chunk, i) => ({ text: chunk.trim(), highlight, spaced: i > 0 || /^\s/.test(chunk) || highlight }))
        .filter((token) => token.text);
    });
}

/**
 * A heading in the manner of the Astrylx site: deep brand ink, one phrase in {braces} set in
 * the emerald-to-cyan sweep, and the words rising into place one after another as the heading
 * scrolls into view. Each word sits in its own clipped box, so it rises from behind a hard
 * edge rather than fading in place.
 *
 * The words are in the server HTML, so the heading reads without JavaScript. The script only
 * arms the entrance for headings still below the fold, and does nothing for people who ask
 * for reduced motion. Spaces are real text between the word boxes, so copying the heading
 * copies a sentence.
 */
export function RevealHeading({
  text,
  as: Tag = "h2",
  id,
  className = "",
}: {
  text: string;
  as?: "h1" | "h2";
  id?: string;
  className?: string;
}) {
  const ref = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const heading = ref.current;
    if (!heading || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    heading.dataset.armed = "";
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        heading.dataset.seen = "";
        observer.disconnect();
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.01 },
    );
    observer.observe(heading);
    return () => observer.disconnect();
  }, []);

  const tokens = tokenize(text);
  return (
    <Tag ref={ref} id={id} className={`reveal-heading text-heading ${className}`}>
      {tokens.map((token, i) => (
        <Fragment key={`${token.text}-${i}`}>
          {i > 0 && token.spaced ? " " : null}
          {/* Room under the clip for descenders (g, y, p); align-top keeps words on the line. */}
          <span className="-mb-[0.14em] inline-block overflow-hidden pb-[0.14em] align-top">
            <span
              className={`reveal-word inline-block origin-bottom ${token.highlight ? "text-brand-sweep" : ""}`}
              style={{ "--word": i } as CSSProperties}
            >
              {token.text}
            </span>
          </span>
        </Fragment>
      ))}
    </Tag>
  );
}
