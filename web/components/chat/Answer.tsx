"use client";

import { NOT_FOUND_ANSWER, type AnswerSentence, type AnswerStage, type CitationView, type MessageView } from "@docsays/shared";
import { Button } from "../ui";
import { Working } from "../Working";

export interface SelectedCitation {
  key: string;
  citation: CitationView;
}

export const STAGE_LABEL: Record<AnswerStage, string> = {
  rewriting: "Understanding your follow-up question",
  searching: "Searching your documents",
  reading: "Reading the most relevant passages",
  answering: "Writing an answer from those passages",
  verifying: "Checking every quote against your documents",
};

function pagesLabel(citation: CitationView): string | null {
  if (citation.pageStart === null) return null;
  return citation.pageEnd !== null && citation.pageEnd !== citation.pageStart
    ? `pages ${citation.pageStart}–${citation.pageEnd}`
    : `page ${citation.pageStart}`;
}

export function citationLabel(citation: CitationView): string {
  if (citation.redacted) return `Source ${citation.n}: removed, the document was deleted`;
  const parts = [citation.documentName ?? "Unknown document", pagesLabel(citation)].filter(Boolean);
  return `Source ${citation.n}: ${parts.join(", ")}`;
}

function CitationChip({
  citation,
  selected,
  onSelect,
}: {
  citation: CitationView;
  selected: boolean;
  onSelect: () => void;
}) {
  const look = citation.redacted
    ? "bg-line text-muted"
    : selected
      ? "bg-brand text-on-brand"
      : citation.outdated
        ? "bg-coral/15 text-ink hover:bg-coral/25"
        : "bg-brand/10 text-brand hover:bg-brand/20";
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-label={citationLabel(citation)}
      aria-pressed={selected}
      title={citationLabel(citation)}
      className={`relative -top-px mx-0.5 inline-flex h-6 min-w-6 items-center justify-center rounded-pill px-1.5 align-middle text-xs font-semibold transition-colors ${look}`}
    >
      {citation.n}
    </button>
  );
}

/** Answer sentences with a chip for each citation. */
export function Sentences({
  sentences,
  citations,
  keyPrefix,
  selectedKey,
  onSelect,
}: {
  sentences: AnswerSentence[];
  citations: CitationView[];
  keyPrefix: string;
  selectedKey: string | null;
  onSelect: (selection: SelectedCitation) => void;
}) {
  const byN = new Map(citations.map((c) => [c.n, c]));
  const renderSentence = (sentence: AnswerSentence, index: number) => (
        <span key={index}>
          {sentence.text === null ? (
            <span className="italic text-muted">[Removed: the document this came from was deleted.]</span>
          ) : (
            sentence.text
          )}
          {sentence.citations.map((n) => {
            const citation = byN.get(n);
            if (!citation) return null;
            const key = `${keyPrefix}:${n}`;
            return (
              <CitationChip
                key={n}
                citation={citation}
                selected={selectedKey === key}
                onSelect={() => onSelect({ key, citation })}
              />
            );
          })}{" "}
        </span>
  );

  // "p" starts a paragraph, "li" is a bullet (consecutive bullets share one list), and a
  // sentence without a block continues whatever came before it.
  // Each group is a paragraph (one run of sentences) or a list (one run per bullet). A
  // sentence without a block after a bullet continues that bullet.
  type Run = number[];
  const groups: { kind: "p" | "ul"; runs: Run[] }[] = [];
  sentences.forEach((sentence, index) => {
    const last = groups.at(-1);
    if (sentence.block === "li") {
      if (last?.kind === "ul") last.runs.push([index]);
      else groups.push({ kind: "ul", runs: [[index]] });
    } else if (sentence.block === "p" || !last) {
      groups.push({ kind: "p", runs: [[index]] });
    } else {
      last.runs.at(-1)!.push(index);
    }
  });

  return (
    <div className="space-y-3 leading-relaxed">
      {groups.map((group, g) =>
        group.kind === "ul" ? (
          <ul key={g} className="list-disc space-y-1.5 pl-5 marker:text-muted">
            {group.runs.map((run) => (
              <li key={run[0]}>{run.map((i) => renderSentence(sentences[i]!, i))}</li>
            ))}
          </ul>
        ) : (
          <p key={g}>{group.runs[0]!.map((i) => renderSentence(sentences[i]!, i))}</p>
        ),
      )}
    </div>
  );
}

function StatusLabel({ status }: { status: "verified" | "partly_verified" }) {
  return status === "verified" ? (
    <p className="flex items-start gap-2 text-xs text-success">
      <span aria-hidden="true">✓</span>
      <span>
        <strong className="font-semibold">Verified.</strong> Every sentence is backed by an exact quote, checked against
        your documents.
      </span>
    </p>
  ) : (
    <p className="flex items-start gap-2 text-xs text-ink">
      <span aria-hidden="true" className="text-coral">
        ◐
      </span>
      <span>
        <strong className="font-semibold">Partly verified.</strong> Some statements were removed because their quotes
        could not be found in your documents. What is shown here was checked.
      </span>
    </p>
  );
}

/** A saved assistant message, whatever its outcome. */
export function AssistantAnswer({
  message,
  question,
  selectedKey,
  onSelect,
  onAskAgain,
  busy,
}: {
  message: MessageView;
  /** The question this answers, for "ask again". */
  question: string | null;
  selectedKey: string | null;
  onSelect: (selection: SelectedCitation) => void;
  onAskAgain: (question: string) => void;
  busy: boolean;
}) {
  const askAgain =
    question !== null ? (
      <Button variant="secondary" className="min-h-9 px-4 text-xs" disabled={busy} onClick={() => onAskAgain(question)}>
        Ask again
      </Button>
    ) : null;

  if (message.status === "not_found") {
    return (
      <div className="flex flex-col gap-2 rounded-card border border-dashed border-line bg-cream px-5 py-4">
        <p className="font-medium">{message.content || NOT_FOUND_ANSWER}</p>
        <p className="text-sm text-muted">
          Nothing in this chat’s documents was close enough to answer this, so no answer was made up. Try different
          words, or add the right document to this chat.
        </p>
      </div>
    );
  }

  if (message.status === "error") {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-card border border-danger/30 bg-danger/5 px-5 py-4">
        <p className="text-sm text-danger">{message.content}</p>
        {askAgain}
      </div>
    );
  }

  const outdated = [...new Set(message.citations.filter((c) => c.outdated && !c.redacted).map((c) => c.documentName))];
  const redacted = message.citations.some((c) => c.redacted);
  return (
    <div className="flex flex-col gap-3">
      <Sentences
        sentences={message.sentences}
        citations={message.citations}
        keyPrefix={message.id}
        selectedKey={selectedKey}
        onSelect={onSelect}
      />
      {message.status === "verified" || message.status === "partly_verified" ? <StatusLabel status={message.status} /> : null}
      {outdated.length > 0 ? (
        <div className="flex flex-col items-start gap-2 rounded-input border border-coral/40 bg-coral/5 px-3.5 py-3 text-sm">
          <p>
            <strong className="font-semibold">Based on an older version</strong> of {outdated.map((name) => `“${name}”`).join(", ")}.
            The document has been updated since, so this answer may be out of date.
          </p>
          {askAgain}
        </div>
      ) : null}
      {redacted ? (
        <p className="text-xs text-muted">
          Part of this answer came from a document that has since been deleted. Its words were removed.
        </p>
      ) : null}
    </div>
  );
}

export interface PendingAnswer {
  question: string;
  stage: AnswerStage | null;
  sentences: { sentence: AnswerSentence; citations: CitationView[] }[];
}

/** An answer being worked on: the current stage, then checked sentences as they arrive. */
export function PendingAnswerView({
  pending,
  selectedKey,
  onSelect,
}: {
  pending: PendingAnswer;
  selectedKey: string | null;
  onSelect: (selection: SelectedCitation) => void;
}) {
  const citations = pending.sentences.flatMap((s) => s.citations);
  return (
    <div className="flex flex-col gap-3">
      {pending.sentences.length > 0 ? (
        <Sentences
          sentences={pending.sentences.map((s) => s.sentence)}
          citations={citations}
          keyPrefix="pending"
          selectedKey={selectedKey}
          onSelect={onSelect}
        />
      ) : null}
      <p role="status" className="text-sm">
        <Working label={pending.stage ? STAGE_LABEL[pending.stage] : "Sending your question"} />
      </p>
    </div>
  );
}
