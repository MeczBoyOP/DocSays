"use client";

import { QUESTION_MAX_LENGTH } from "@docsays/shared";
import { useId, type FormEvent, type KeyboardEvent, type Ref } from "react";
import { Button } from "../ui";

export function Composer({
  draft,
  onDraft,
  onSubmit,
  busy,
  onStop,
  onAttach,
  inputRef,
}: {
  draft: string;
  onDraft: (value: string) => void;
  onSubmit: (question: string) => void;
  busy: boolean;
  onStop: () => void;
  /** Opens the file picker: files added here go into this chat. */
  onAttach: () => void;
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
      className="flex flex-col gap-1 rounded-panel border border-line bg-paper px-3 pt-2.5 pb-2 shadow-[0_0.75rem_2rem_-1rem_rgb(10_30_24/0.3)] focus-within:border-brand focus-within:ring-2 focus-within:ring-brand/20 dark:bg-cream dark:shadow-[0_1rem_2.5rem_-1rem_rgb(0_0_0/0.7)]"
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
        rows={1}
        placeholder="Ask a question about this chat’s documents"
        aria-describedby={hintId}
        aria-invalid={tooLong || undefined}
        className="field-sizing-content max-h-48 min-h-7 resize-none rounded-input px-1.5 py-1 text-base leading-6 outline-none placeholder:text-muted/70 focus-visible:outline-none"
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={onAttach}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-pill px-2.5 text-xs font-semibold text-muted transition-colors hover:bg-ink/6 hover:text-ink"
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="m20 11.5-7.8 7.8a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.4 8.4a1.7 1.7 0 0 1-2.4-2.4l7.7-7.7" />
          </svg>
          Add files
        </button>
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
            <Button type="button" variant="secondary" className="min-h-9! px-4!" onClick={onStop}>
              Stop
            </Button>
          ) : (
            <Button type="submit" className="min-h-9! px-4!" disabled={!canSend}>
              Ask
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
