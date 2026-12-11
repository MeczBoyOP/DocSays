"use client";

import { QUESTION_MAX_LENGTH, type DocumentView } from "@docsays/shared";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type Ref } from "react";
import { Button } from "../ui";

/** Choose which documents a question searches. Empty selection means all of them. */
function ScopePicker({
  documents,
  scope,
  onChange,
}: {
  documents: DocumentView[];
  scope: string[];
  onChange: (scope: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const root = useRef<HTMLDivElement>(null);
  const searchable = documents.filter((d) => d.current !== null);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const label =
    scope.length === 0
      ? "All documents"
      : scope.length === 1
        ? (searchable.find((d) => d.id === scope[0])?.name ?? "1 document")
        : `${scope.length} documents`;

  function toggle(id: string) {
    onChange(scope.includes(id) ? scope.filter((s) => s !== id) : [...scope, id]);
  }

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
        className="inline-flex min-h-9 max-w-[16rem] items-center gap-1.5 rounded-pill border border-line bg-paper px-3 text-xs font-semibold hover:border-ink"
      >
        <span className="text-muted">Search in:</span>
        <span className="truncate">{label}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open ? (
        <div
          id={panelId}
          className="absolute bottom-full left-0 z-30 mb-2 w-[min(22rem,calc(100vw-2rem))] rounded-card border border-line bg-paper p-3 shadow-xl"
        >
          <fieldset className="flex max-h-72 flex-col gap-1 overflow-y-auto">
            <legend className="mb-2 text-sm font-semibold">Which documents should this question search?</legend>
            <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-input px-2 text-sm hover:bg-cream">
              <input type="checkbox" checked={scope.length === 0} onChange={() => onChange([])} className="size-4 accent-brand" />
              All documents
            </label>
            {searchable.map((document) => (
              <label
                key={document.id}
                className="flex min-h-9 cursor-pointer items-center gap-2 rounded-input px-2 text-sm hover:bg-cream"
              >
                <input
                  type="checkbox"
                  checked={scope.includes(document.id)}
                  onChange={() => toggle(document.id)}
                  className="size-4 shrink-0 accent-brand"
                />
                <span className="truncate">{document.name}</span>
              </label>
            ))}
            {searchable.length === 0 ? <p className="px-2 text-sm text-muted">No document is ready yet.</p> : null}
          </fieldset>
        </div>
      ) : null}
    </div>
  );
}

export function Composer({
  draft,
  onDraft,
  onSubmit,
  busy,
  onStop,
  documents,
  scope,
  onScope,
  inputRef,
}: {
  draft: string;
  onDraft: (value: string) => void;
  onSubmit: (question: string) => void;
  busy: boolean;
  onStop: () => void;
  documents: DocumentView[];
  scope: string[];
  onScope: (scope: string[]) => void;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const hintId = useId();
  const tooLong = draft.length > QUESTION_MAX_LENGTH;
  const canSend = !busy && draft.trim().length > 0 && !tooLong;

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (canSend) onSubmit(draft.trim());
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // Enter sends; Shift+Enter adds a line. Not while an input method is composing text.
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-2 rounded-panel border border-line bg-paper p-3 shadow-[0_0.75rem_2rem_-1rem_rgb(20_24_80/0.35)] focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20 dark:bg-cream dark:shadow-[0_1rem_2.5rem_-1rem_rgb(0_0_0/0.7)]"
    >
      <label htmlFor="question" className="sr-only">
        Your question
      </label>
      <textarea
        ref={inputRef}
        id="question"
        value={draft}
        onChange={(event) => onDraft(event.target.value)}
        onKeyDown={onKeyDown}
        rows={2}
        placeholder="Ask a question about your documents"
        aria-describedby={hintId}
        aria-invalid={tooLong || undefined}
        className="max-h-48 min-h-12 resize-y rounded-input px-2 py-1.5 text-base outline-none placeholder:text-muted/70 focus-visible:outline-none"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <ScopePicker documents={documents} scope={scope} onChange={onScope} />
        <div className="ml-auto flex items-center gap-3">
          {/* Touch keyboards have no Shift+Enter: the hint stays for screen readers only. */}
          <span
            id={hintId}
            className={`text-xs ${tooLong ? "font-medium text-danger" : "text-muted pointer-coarse:sr-only max-sm:sr-only"}`}
          >
            {tooLong
              ? `Too long: ${draft.length.toLocaleString()} of ${QUESTION_MAX_LENGTH.toLocaleString()} characters`
              : "Enter to send · Shift+Enter for a new line"}
          </span>
          {busy ? (
            <Button type="button" variant="secondary" className="min-h-10" onClick={onStop}>
              Stop
            </Button>
          ) : (
            <Button type="submit" className="min-h-10" disabled={!canSend}>
              Ask
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
