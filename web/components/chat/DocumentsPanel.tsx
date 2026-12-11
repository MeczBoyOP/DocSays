"use client";

import type { DocumentPassage, DocumentTextResponse, DocumentView } from "@docsays/shared";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { StatusBadge, TYPE_LABEL } from "../Documents";
import { Button, Notice, Spinner } from "../ui";

export type PanelSide = "left" | "right";

function Icon({ d, className = "size-5" }: { d: string; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={`shrink-0 ${className}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}
const ICON_SWAP = "M7 7h12m0 0-3-3m3 3-3 3M17 17H5m0 0 3-3m-3 3 3 3";
const ICON_CLOSE = "M6 6l12 12M18 6 6 18";
const ICON_BACK = "m14 6-6 6 6 6";

const iconButton =
  "inline-flex size-10 shrink-0 items-center justify-center rounded-pill text-muted transition-colors hover:bg-ink/6 hover:text-ink";

function placeOf(passage: DocumentPassage): string {
  const pages =
    passage.pageStart === null
      ? null
      : passage.pageEnd !== null && passage.pageEnd !== passage.pageStart
        ? `Pages ${passage.pageStart}–${passage.pageEnd}`
        : `Page ${passage.pageStart}`;
  return [pages, passage.section].filter(Boolean).join(" · ");
}

/**
 * This chat's documents, beside it: what is uploaded and how far each one has been read, and a
 * reader for each that shows the passages DocSays took from it, the same text answers quote.
 * On wide screens it is a column on either side of the chat (the user picks); on narrow ones
 * it covers the screen.
 */
export function DocumentsPanel({
  documents,
  side,
  onSwap,
  onClose,
  onAddFiles,
}: {
  documents: DocumentView[] | null;
  side: PanelSide;
  onSwap: () => void;
  onClose: () => void;
  /** Opens the file picker: files go into this chat. */
  onAddFiles: () => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const open = documents?.find((d) => d.id === openId) ?? null;

  // Focus lands on the panel's heading when it opens and when the view changes, so keyboard
  // and screen-reader users are where they asked to be. Escape closes it.
  useEffect(() => {
    heading.current?.focus();
  }, [openId]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside
      aria-label="This chat’s documents"
      className={`fixed inset-0 z-50 flex flex-col bg-paper pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] lg:static lg:z-auto lg:w-[28rem] lg:shrink-0 lg:pt-0 lg:pb-0 xl:w-[32rem] ${
        side === "left" ? "lg:order-first lg:border-r" : "lg:border-l"
      } border-line`}
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-line px-3 py-2.5">
        {open ? (
          <button type="button" className={iconButton} aria-label="Back to all documents" onClick={() => setOpenId(null)}>
            <Icon d={ICON_BACK} />
          </button>
        ) : null}
        <h2 ref={heading} tabIndex={-1} className="min-w-0 flex-1 truncate px-1 font-display text-lg font-semibold outline-none">
          {open ? open.name : "This chat’s documents"}
        </h2>
        <button
          type="button"
          className={`${iconButton} max-lg:hidden`}
          onClick={onSwap}
          aria-label={side === "right" ? "Move documents to the left" : "Move documents to the right"}
          title={side === "right" ? "Move to the left" : "Move to the right"}
        >
          <Icon d={ICON_SWAP} />
        </button>
        <button type="button" className={iconButton} aria-label="Close documents" title="Close" onClick={onClose}>
          <Icon d={ICON_CLOSE} />
        </button>
      </div>

      <div className="side-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {open ? (
          <Reader key={open.id} document={open} />
        ) : (
          <DocumentList documents={documents} onOpen={setOpenId} onAddFiles={onAddFiles} />
        )}
      </div>
    </aside>
  );
}

function DocumentList({
  documents,
  onOpen,
  onAddFiles,
}: {
  documents: DocumentView[] | null;
  onOpen: (id: string) => void;
  onAddFiles: () => void;
}) {
  if (documents === null) {
    return (
      <p role="status" className="flex items-center gap-2 p-5 text-sm text-muted">
        <Spinner /> Loading your documents
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3 p-4">
      {documents.length === 0 ? <p className="px-1 text-sm text-muted">No documents in this chat yet.</p> : null}
      <ul className="flex flex-col gap-2">
        {documents.map((document) => {
          const shown = document.current ?? document.pending;
          return (
            <li key={document.id}>
              <button
                type="button"
                onClick={() => onOpen(document.id)}
                className="flex w-full flex-col items-start gap-2 rounded-card border border-line bg-paper p-4 text-left transition-colors hover:border-brand hover:bg-brand/5"
              >
                <span className="w-full font-semibold wrap-break-word">{document.name}</span>
                {document.current ? (
                  <span className="text-xs text-muted">
                    Version {document.current.versionNumber} · {TYPE_LABEL[document.current.fileType]}
                    {document.current.pageCount ? ` · ${document.current.pageCount} pages` : ""} ·{" "}
                    {document.current.chunkCount === 1 ? "1 passage" : `${document.current.chunkCount} passages`}
                  </span>
                ) : null}
                {shown ? <StatusBadge version={shown} /> : null}
                {document.pending && document.current ? (
                  <span className="text-xs text-muted">
                    Version {document.pending.versionNumber} is on its way; answers use version{" "}
                    {document.current.versionNumber} until it is ready.
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={onAddFiles}>Add files</Button>
        <Link
          href="/documents"
          className="inline-flex min-h-11 w-fit items-center rounded-pill border border-line px-5 text-sm font-semibold hover:border-ink"
        >
          Manage all documents
        </Link>
      </div>
    </div>
  );
}

/** The passages of one document's current version, loaded a page at a time. */
function Reader({ document }: { document: DocumentView }) {
  const [text, setText] = useState<DocumentTextResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const versionId = document.current?.id ?? null;

  const load = useCallback(
    (from: number, signal?: AbortSignal) =>
      api<DocumentTextResponse>(`/documents/${document.id}/text${from > 0 ? `?from=${from}` : ""}`, { signal }).then(
        (body) => {
          setError(null);
          setText((previous) =>
            from > 0 && previous && previous.version?.id === body.version?.id
              ? { ...body, passages: [...previous.passages, ...body.passages] }
              : body,
          );
        },
        (failure: unknown) => {
          if (signal?.aborted) return;
          setError(failure instanceof ApiError ? failure.message : "Could not load this document.");
        },
      ),
    [document.id],
  );

  // Load again when a newer version becomes current: the old one's passages are gone.
  useEffect(() => {
    const controller = new AbortController();
    void load(0, controller.signal);
    return () => controller.abort();
  }, [load, versionId]);

  const current = document.current;
  const shown = current ?? document.pending;

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-col gap-2">
        {current ? (
          <p className="text-sm text-muted">
            Version {current.versionNumber} · {TYPE_LABEL[current.fileType]}
            {current.pageCount ? ` · ${current.pageCount} pages` : ""}
          </p>
        ) : null}
        {shown && !current ? <StatusBadge version={shown} /> : null}
        {current?.summary ? <p className="text-sm leading-relaxed">{current.summary}</p> : null}
        {current ? (
          <div className="flex flex-wrap gap-2">
            <a
              href={`/api/documents/${document.id}/file`}
              className="inline-flex min-h-11 items-center rounded-pill border border-line px-5 text-sm font-semibold hover:border-ink"
            >
              Download original
            </a>
          </div>
        ) : null}
      </div>

      {error ? (
        <div className="flex flex-col items-start gap-2">
          <Notice tone="error">{error}</Notice>
          <Button variant="secondary" onClick={() => void load(0)}>
            Try again
          </Button>
        </div>
      ) : text === null ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted">
          <Spinner /> Loading the text
        </p>
      ) : text.version === null ? (
        <p className="rounded-input bg-cream px-4 py-3 text-sm text-muted">
          This document is still being read. Its text appears here once it is ready.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted">
            The text DocSays read from this file, in {text.total === 1 ? "1 passage" : `${text.total} passages`}. Answers quote these words exactly.
          </p>
          <ol className="flex flex-col gap-3">
            {text.passages.map((passage) => {
              const place = placeOf(passage);
              return (
                <li key={passage.n} className="rounded-input border border-line bg-paper">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3.5 py-2 text-xs text-muted">
                    <span className="font-semibold text-ink">Passage {passage.n}</span>
                    {place ? <span>{place}</span> : null}
                    {passage.kind === "table" ? <span className="rounded-pill bg-brand/10 px-2 py-0.5 text-brand">Table</span> : null}
                    {passage.fromImage ? <span className="rounded-pill bg-cream px-2 py-0.5">Read from a page image</span> : null}
                  </p>
                  {/* Plain text only: document content is never rendered as markup. */}
                  <p
                    className={`px-3.5 py-3 ${
                      passage.kind === "table"
                        ? "overflow-x-auto font-mono text-xs leading-relaxed whitespace-pre"
                        : "text-sm leading-relaxed whitespace-pre-wrap wrap-break-word"
                    }`}
                  >
                    {passage.text}
                  </p>
                </li>
              );
            })}
          </ol>
          {text.nextFrom !== null ? (
            <Button
              variant="secondary"
              busy={loadingMore}
              onClick={async () => {
                setLoadingMore(true);
                await load(text.nextFrom!);
                setLoadingMore(false);
              }}
            >
              {loadingMore ? "Loading" : `Show more (${text.total - text.passages.length} left)`}
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}
