"use client";

import type { CitationView } from "@docsays/shared";
import { useEffect, useRef } from "react";

function pages(citation: CitationView): string | null {
  if (citation.pageStart === null) return null;
  return citation.pageEnd !== null && citation.pageEnd !== citation.pageStart
    ? `Pages ${citation.pageStart}–${citation.pageEnd}`
    : `Page ${citation.pageStart}`;
}

/**
 * Where a cited sentence came from: the document, version, place and the exact words.
 * On wide screens it sits beside the chat; on narrow ones it covers the bottom of the screen.
 */
export function CitationPanel({ citation, onClose }: { citation: CitationView; onClose: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);

  // Move focus to the panel when a citation is opened, so keyboard and screen-reader users
  // land on what they asked for; Escape closes it.
  useEffect(() => {
    heading.current?.focus();
  }, [citation]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const place = [pages(citation), citation.section].filter(Boolean).join(" · ");

  return (
    <aside
      aria-label="Source"
      className="fixed inset-x-0 bottom-0 z-40 max-h-[75dvh] overflow-y-auto rounded-t-panel border-t border-line bg-paper p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] shadow-[0_-0.75rem_2.5rem_rgba(0,0,0,0.25)] lg:sticky lg:pb-6 lg:top-0 lg:z-auto lg:max-h-dvh lg:w-104 lg:shrink-0 lg:self-start lg:rounded-none lg:border-t-0 lg:border-l lg:shadow-none"
    >
      <div className="flex items-start justify-between gap-3">
        <h2 ref={heading} tabIndex={-1} className="font-display text-lg font-semibold outline-none">
          Source {citation.n}
        </h2>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-11 items-center rounded-pill px-3 text-sm text-muted hover:bg-cream hover:text-ink"
        >
          Close
        </button>
      </div>

      {citation.redacted ? (
        <p className="mt-4 rounded-input border border-line bg-cream px-3.5 py-3 text-sm text-muted">
          The document this came from has been deleted, so its name and words were removed from this answer.
        </p>
      ) : (
        <div className="mt-4 flex flex-col gap-4">
          <div>
            <p className="font-semibold wrap-break-word">{citation.documentName}</p>
            <p className="text-sm text-muted">
              Version {citation.versionNumber}
              {place ? ` · ${place}` : ""}
            </p>
          </div>

          {citation.outdated ? (
            <p className="rounded-input border border-coral/40 bg-coral/5 px-3.5 py-3 text-sm">
              This quote is from version {citation.versionNumber}. The document has been replaced by a newer version
              since this answer was written, and the newer version may say something different.
            </p>
          ) : null}

          <figure className="flex flex-col gap-2">
            <figcaption className="text-xs font-semibold tracking-wide text-muted uppercase">Exact words in the document</figcaption>
            <blockquote className="rounded-input border-l-4 border-brand bg-brand/5 px-4 py-3 leading-relaxed whitespace-pre-wrap">
              {citation.quote}
            </blockquote>
          </figure>
          <p className="text-xs text-muted">
            Checked automatically: these words appear in the passage the answer cites, so the sentence can be traced
            back to your document.
          </p>

          {citation.documentId && !citation.outdated ? (
            <a
              href={`/api/documents/${citation.documentId}/file`}
              className="inline-flex min-h-11 w-fit items-center rounded-pill border border-line px-5 text-sm font-semibold hover:border-ink"
            >
              Download the document
            </a>
          ) : null}
        </div>
      )}
    </aside>
  );
}
