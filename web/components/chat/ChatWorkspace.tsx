"use client";

import {
  QUESTION_MAX_LENGTH,
  type ChatDetailResponse,
  type ChatView,
  type DocumentListResponse,
  type DocumentView,
  type MessageView,
} from "@docsays/shared";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { askQuestion } from "@/lib/chat";
import { progressText } from "../Documents";
import { Button, Notice, Spinner } from "../ui";
import { Working, WorkingGlyph } from "../Working";
import { AssistantAnswer, PendingAnswerView, type PendingAnswer, type SelectedCitation } from "./Answer";
import { useChats } from "./ChatsContext";
import { CitationPanel } from "./CitationPanel";
import { Composer } from "./Composer";
import { DocumentsPanel, type PanelSide } from "./DocumentsPanel";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SUGGESTIONS = 4;
const POLL_MS = 2500;
const SIDE_KEY = "docsays-documents-side";

/** The chat named in the address (/ask?chat=<id>), and a question passed with ?ask=. */
function fromParams(params: Pick<URLSearchParams, "get">): { chat: string | null; ask: string | null } {
  const chat = params.get("chat");
  return { chat: chat && UUID.test(chat) ? chat.toLowerCase() : null, ask: params.get("ask") };
}

/** The same, from the address bar itself (for back and forward). */
function readUrl() {
  return fromParams(new URLSearchParams(window.location.search));
}

function chatUrl(id: string | null): string {
  return id ? `/ask?chat=${id}` : "/ask";
}

/** Up to four suggested questions, taken in turn from each searchable document. */
function suggestionsFrom(documents: DocumentView[], scope: string[]): string[] {
  const lists = documents
    .filter((d) => d.current && (scope.length === 0 || scope.includes(d.id)))
    .map((d) => d.current!.suggestedQuestions);
  const out: string[] = [];
  for (let round = 0; out.length < MAX_SUGGESTIONS && lists.some((list) => list.length > round); round += 1) {
    for (const list of lists) {
      const question = list[round];
      if (question && !out.includes(question) && out.length < MAX_SUGGESTIONS) out.push(question);
    }
  }
  return out;
}

type ChatState = "idle" | "loading" | "error" | "missing";

/**
 * Rendered only in the browser, after the session is known (see AppShell). The chat to open
 * comes from the router's search params on the first render, and from the address bar after
 * that (the page itself pushes ?chat= as chats change).
 */
export function ChatWorkspace() {
  // From the router, not window.location: arriving from another page (a chat picked in the
  // sidebar while on Documents, say), the address bar is updated only after this first render.
  const searchParams = useSearchParams();
  const [initial] = useState(() => fromParams(searchParams));
  const [chatId, setChatId] = useState<string | null>(initial.chat);
  const [chatState, setChatState] = useState<ChatState>(initial.chat ? "loading" : "idle");
  const [reloadKey, setReloadKey] = useState(0);
  const [messages, setMessages] = useState<MessageView[]>([]);
  const [documents, setDocuments] = useState<DocumentView[] | null>(null);
  const [documentsError, setDocumentsError] = useState<string | null>(null);

  const [pending, setPending] = useState<PendingAnswer | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [draft, setDraft] = useState(() => (initial.ask ?? "").slice(0, QUESTION_MAX_LENGTH));
  const [scope, setScope] = useState<string[]>([]);
  const [selected, setSelected] = useState<SelectedCitation | null>(null);
  const [docsOpen, setDocsOpen] = useState(false);
  const [docsSide, setDocsSide] = useState<PanelSide>(() =>
    window.localStorage.getItem(SIDE_KEY) === "left" ? "left" : "right",
  );
  const router = useRouter();
  const { add: addChat, refresh: refreshChats, setActiveId, register } = useChats();
  const [announcement, setAnnouncement] = useState("");

  const controllerRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  /** A chat created in this tab for the question being asked: there is nothing to load yet. */
  const freshChatRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  // A question handed over with ?ask= is now in the box: take it out of the address bar.
  useEffect(() => {
    if (initial.ask !== null) {
      window.history.replaceState(null, "", chatUrl(initial.chat));
      inputRef.current?.focus();
    }
  }, [initial]);

  const refreshDocuments = useCallback(
    () =>
      api<DocumentListResponse>("/documents").then(
        (body) => {
          setDocuments(body.documents);
          setDocumentsError(null);
          return body.documents;
        },
        (error: unknown) => {
          setDocumentsError(error instanceof ApiError ? error.message : "Could not load your documents.");
          return null;
        },
      ),
    [],
  );

  useEffect(() => {
    void refreshDocuments();
  }, [refreshDocuments]);

  // Uploading comes first: with no documents there is nothing to ask, so a new chat sends
  // the user to the upload page (an old chat can still be read).
  const noDocuments = documents !== null && documents.length === 0;
  useEffect(() => {
    if (noDocuments && chatId === null) router.replace("/documents");
  }, [noDocuments, chatId, router]);

  // While a document is still being read, keep its status (and whether the chat can be
  // used yet) up to date.
  const processing = documents?.some((d) => d.processing) ?? false;
  useEffect(() => {
    if (!processing) return;
    const timer = setTimeout(() => void refreshDocuments(), POLL_MS);
    return () => clearTimeout(timer);
  }, [processing, documents, refreshDocuments]);

  // One side panel at a time: a source and the documents never squeeze the chat together.
  const selectCitation = useCallback((citation: SelectedCitation | null) => {
    setSelected(citation);
    if (citation) setDocsOpen(false);
  }, []);
  const openDocuments = () => {
    setSelected(null);
    setDocsOpen(true);
  };
  const closeDocuments = useCallback(() => setDocsOpen(false), []);
  function swapSides() {
    const next = docsSide === "right" ? "left" : "right";
    setDocsSide(next);
    try {
      window.localStorage.setItem(SIDE_KEY, next);
    } catch {
      // Private mode: the choice lasts for this page only.
    }
  }

  // Load the open chat's messages.
  useEffect(() => {
    if (chatId === null || freshChatRef.current === chatId) return;
    const controller = new AbortController();
    api<ChatDetailResponse>(`/chats/${chatId}`, { signal: controller.signal }).then(
      (body) => {
        setMessages(body.messages);
        setChatState("idle");
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setChatState(error instanceof ApiError && error.status === 404 ? "missing" : "error");
      },
    );
    return () => controller.abort();
  }, [chatId, reloadKey]);

  /** Switches to another chat (or a new one) and records it in the address bar. */
  const openChat = useCallback(
    (id: string | null, history: "push" | "replace" | "none" = "push") => {
      // Stop an answer in progress; dropping the reference tells ask() not to add its
      // "stopped" reply to the chat being opened.
      controllerRef.current?.abort();
      controllerRef.current = null;
      freshChatRef.current = null;
      setChatId(id);
      setChatState(id ? "loading" : "idle");
      setMessages([]);
      setPending(null);
      setSelected(null);
      setAskError(null);
      if (history === "push") window.history.pushState(null, "", chatUrl(id));
      if (history === "replace") window.history.replaceState(null, "", chatUrl(id));
    },
    [],
  );

  // The sidebar (in the app frame) shows which chat is open and can switch chats here.
  useEffect(() => {
    setActiveId(chatId);
  }, [chatId, setActiveId]);
  useEffect(() => () => setActiveId(null), [setActiveId]);
  useEffect(
    () =>
      register({
        select: (id) => openChat(id),
        newChat: () => {
          openChat(null);
          inputRef.current?.focus();
        },
        deleted: (id) => {
          if (id === chatId) openChat(null, "replace");
        },
      }),
    [register, openChat, chatId],
  );

  // Back and forward move between chats.
  useEffect(() => {
    const onPop = () => openChat(readUrl().chat, "none");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [openChat]);

  // Leaving the page stops an answer in progress (the server saves it as stopped).
  useEffect(() => () => controllerRef.current?.abort(), []);

  // Keep the newest content in view.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, pending]);

  async function ask(question: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    const controller = new AbortController();
    controllerRef.current = controller;
    setAskError(null);
    setAnnouncement("");
    setPending({ question, stage: null, sentences: [] });
    setDraft("");

    let questionMessage: MessageView | null = null;
    let finished = false;
    let id = chatId;
    try {
      if (id === null) {
        const { chat } = await api<{ chat: ChatView }>("/chats", { method: "POST", json: {} });
        id = chat.id;
        freshChatRef.current = id;
        addChat(chat);
        setChatId(id);
        window.history.pushState(null, "", chatUrl(id));
      }
      await askQuestion(
        id,
        { question, ...(scope.length > 0 ? { documentIds: scope } : {}) },
        (event) => {
          switch (event.type) {
            case "question":
              questionMessage = event.message;
              break;
            case "stage":
              setPending((p) => (p ? { ...p, stage: event.stage } : p));
              break;
            case "sentence":
              setPending((p) => (p ? { ...p, sentences: [...p.sentences, { sentence: event.sentence, citations: event.citations }] } : p));
              break;
            case "done": {
              finished = true;
              const answer = event.message;
              const asked = questionMessage;
              setMessages((list) => [...list, ...(asked ? [asked] : []), answer]);
              setPending(null);
              setAnnouncement(
                answer.status === "not_found"
                  ? "No answer found in your documents."
                  : answer.status === "error"
                    ? "The answer could not be produced."
                    : "Answer ready.",
              );
              break;
            }
            case "error":
              setAskError(event.error.message);
              break;
          }
        },
        controller.signal,
      );
      if (!finished && !controller.signal.aborted) {
        // The stream ended without an answer (connection cut): show what the server saved.
        setAskError("The connection was interrupted. Showing what was saved.");
        freshChatRef.current = null;
        setReloadKey((key) => key + 1);
      }
    } catch (error) {
      const asked = questionMessage as MessageView | null;
      if (controller.signal.aborted) {
        // Stopped by the user (or by switching chats). The server saves the question with a
        // "stopped" reply; show the same here if this chat is still open.
        if (asked && controllerRef.current === controller) {
          const stopped: MessageView = {
            ...asked,
            id: `stopped-${asked.id}`,
            role: "assistant",
            content: "The answer was stopped before it finished.",
            status: "error",
            standaloneQuestion: null,
          };
          setMessages((list) => [...list, asked, stopped]);
        }
      } else if (error instanceof ApiError && asked === null) {
        // Refused before anything was saved: put the question back so it is not lost.
        setDraft(question);
        if (error.status === 404 && scope.length > 0) {
          const fresh = await refreshDocuments();
          if (fresh) setScope((current) => current.filter((s) => fresh.some((d) => d.id === s && d.current)));
          setAskError("A document you selected no longer exists. The selection has been updated; ask again.");
        } else {
          setAskError(error.message);
        }
      } else {
        setAskError("The connection was lost while answering. Showing what was saved.");
        freshChatRef.current = null;
        setReloadKey((key) => key + 1);
      }
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      busyRef.current = false;
      setPending(null);
      void refreshChats();
    }
  }

  const busy = pending !== null;
  const searchable = documents?.filter((d) => d.current) ?? [];
  const documentName = (id: string) => documents?.find((d) => d.id === id)?.name ?? "a deleted document";

  let body;
  if (chatState === "loading") {
    body = (
      <p role="status" className="flex items-center gap-2 text-muted">
        <Spinner /> Loading the chat
      </p>
    );
  } else if (chatState === "missing" || chatState === "error") {
    body = (
      <div className="flex flex-col items-start gap-3">
        <Notice tone={chatState === "missing" ? "info" : "error"}>
          {chatState === "missing" ? "This chat does not exist. It may have been deleted." : "Could not load this chat."}
        </Notice>
        <div className="flex gap-2">
          {chatState === "error" ? (
            <Button variant="secondary" onClick={() => setReloadKey((key) => key + 1)}>
              Try again
            </Button>
          ) : null}
          <Button onClick={() => openChat(null, "replace")}>Start a new chat</Button>
        </div>
      </div>
    );
  } else if (messages.length === 0 && !pending) {
    body = (
      <EmptyState
        documents={documents}
        error={documentsError}
        onRetry={() => void refreshDocuments()}
        onShowDocuments={openDocuments}
        suggestions={documents ? suggestionsFrom(documents, scope) : []}
        onAsk={(question) => void ask(question)}
      />
    );
  } else {
    body = (
      <ol className="flex flex-col gap-8" aria-label="Conversation">
        {messages.map((message, index) => {
          if (message.role === "user") {
            return (
              <li key={message.id}>
                <UserBubble
                  text={message.content}
                  standalone={message.standaloneQuestion}
                  scope={message.documentIds.map(documentName)}
                />
              </li>
            );
          }
          const previous = messages[index - 1];
          return (
            <li key={message.id}>
              <AssistantAnswer
                message={message}
                question={previous?.role === "user" ? previous.content : null}
                selectedKey={selected?.key ?? null}
                onSelect={selectCitation}
                onAskAgain={(question) => void ask(question)}
                busy={busy}
              />
            </li>
          );
        })}
        {pending ? (
          <>
            <li>
              <UserBubble text={pending.question} standalone={null} scope={scope.map(documentName)} />
            </li>
            <li>
              <PendingAnswerView pending={pending} selectedKey={selected?.key ?? null} onSelect={selectCitation} />
            </li>
          </>
        ) : null}
      </ol>
    );
  }

  const canAsk = searchable.length > 0 && chatState !== "missing";

  return (
    <div className="flex min-h-0 flex-1">
      <div className="relative isolate flex min-w-0 flex-1 flex-col">
        {/* A soft glow in the brand's indigo, violet and blue, rising behind the question box. */}
        <div aria-hidden="true" className="chat-glow pointer-events-none absolute inset-0 -z-10" />
        {/* Only the conversation scrolls; the composer stays docked below it. Its last
            1.5rem fades out, so text slides under the glow rather than being cut off. */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_bottom,black_calc(100%-1.5rem),transparent)]">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pt-4 pb-20 sm:px-6 md:pt-6">
            {body}
            <div ref={endRef} />
          </div>
        </div>
        <div className="relative shrink-0 pb-3 md:pb-4">
          {/* Floats just above the question box, at the right edge of the chat. */}
          {documents && documents.length > 0 && !docsOpen ? (
            <button
              type="button"
              onClick={openDocuments}
              aria-label={`Show your documents (${documents.length})`}
              title="Show your documents"
              className={`bg-brand-gradient absolute -top-15 z-10 inline-flex h-12 items-center gap-2 rounded-pill pr-4 pl-3.5 text-sm font-semibold text-white shadow-[0_0.75rem_1.75rem_-0.5rem_rgb(123_53_232/0.65)] ring-1 ring-white/15 transition-transform hover:-translate-y-0.5 ${
                docsSide === "left" ? "left-4 sm:left-6" : "right-4 sm:right-6"
              }`}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M7 3.5h7l4 4V18a2.5 2.5 0 0 1-2.5 2.5h-8A2.5 2.5 0 0 1 5 18V6a2.5 2.5 0 0 1 2-2.5Z" />
                <path d="M13.5 3.5V8h4.5M8.5 12h7M8.5 15.5h5" />
              </svg>
              <span>Documents</span>
              <span className="inline-flex min-w-6 items-center justify-center rounded-pill bg-white/20 px-1.5 text-xs">
                {processing ? <WorkingGlyph className="text-sm" /> : documents.length}
              </span>
            </button>
          ) : null}
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 sm:px-6">
            {askError ? <Notice tone="error">{askError}</Notice> : null}
            {canAsk || messages.length > 0 ? (
              <Composer
                draft={draft}
                onDraft={setDraft}
                onSubmit={(question) => void ask(question)}
                busy={busy}
                onStop={() => controllerRef.current?.abort()}
                documents={documents ?? []}
                scope={scope}
                onScope={setScope}
                inputRef={inputRef}
              />
            ) : null}
            <p className="text-center text-xs text-muted max-sm:hidden">
              Answers use only your documents. Every sentence links to the exact words it is based on.
            </p>
          </div>
        </div>
      </div>

      {selected ? <CitationPanel citation={selected.citation} onClose={() => setSelected(null)} /> : null}

      {docsOpen ? (
        <DocumentsPanel
          documents={documents}
          side={docsSide}
          onSwap={swapSides}
          onClose={closeDocuments}
          onAskAbout={(id) => {
            setScope([id]);
            // On narrow screens the panel covers the chat; on wide ones it can stay.
            if (!window.matchMedia("(min-width: 64rem)").matches) setDocsOpen(false);
            inputRef.current?.focus();
          }}
        />
      ) : null}

      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

function UserBubble({ text, standalone, scope }: { text: string; standalone: string | null; scope: string[] }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <p className="max-w-[85%] rounded-card rounded-br-md bg-cream px-4 py-2.5 whitespace-pre-wrap wrap-break-word">{text}</p>
      {standalone ? <p className="max-w-[85%] text-right text-xs text-muted">Searched as: “{standalone}”</p> : null}
      {scope.length > 0 ? <p className="max-w-[85%] text-right text-xs text-muted">In: {scope.join(", ")}</p> : null}
    </div>
  );
}

/** How many documents in progress are listed before the rest are counted. */
const MAX_LISTED = 5;

/** The documents still being read, each with what is happening to it and how far along it is. */
function ReadingProgress({ documents }: { documents: DocumentView[] }) {
  const reading = documents.flatMap((d) => {
    const version = d.processing ? d.pending : null;
    return version ? [{ id: d.id, name: d.name, version }] : [];
  });
  // The clock counts from the earliest upload still being read, not from when this appeared.
  const started = reading.map((r) => Date.parse(r.version.createdAt)).filter(Number.isFinite);
  const since = started.length > 0 ? Math.min(...started) : undefined;
  const listed = reading.slice(0, MAX_LISTED);
  return (
    <>
      <p className="font-medium">
        <Working label="Reading your documents" since={since} />
      </p>
      {listed.length > 0 ? (
        <ul className="flex w-full flex-col gap-3">
          {listed.map(({ id, name, version }) => {
            const known = version.status === "parsing" && version.pageCount ? version.pageCount : null;
            const share = known ? Math.min(1, Math.max(version.pagesDone, 1) / known) : null;
            return (
              <li key={id} className="flex flex-col gap-1.5">
                <div className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate font-medium">{name}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted">{progressText(version)}</span>
                </div>
                <div className="h-1 overflow-hidden rounded-pill bg-line" aria-hidden="true">
                  {share === null ? (
                    <div className="progress-indeterminate bg-brand-gradient h-full rounded-pill" />
                  ) : (
                    <div
                      className="bg-brand-gradient h-full rounded-pill transition-[width] duration-700 ease-out"
                      style={{ width: `${Math.round(share * 100)}%` }}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {reading.length > listed.length ? (
        <p className="text-xs text-muted">and {reading.length - listed.length} more</p>
      ) : null}
      <p className="text-sm text-muted">You can ask as soon as one is ready; this page updates by itself.</p>
    </>
  );
}

function EmptyState({
  documents,
  error,
  onRetry,
  onShowDocuments,
  suggestions,
  onAsk,
}: {
  documents: DocumentView[] | null;
  error: string | null;
  onRetry: () => void;
  onShowDocuments: () => void;
  suggestions: string[];
  onAsk: (question: string) => void;
}) {
  if (documents === null) {
    return error ? (
      <div className="flex flex-col items-start gap-3">
        <Notice tone="error">{error}</Notice>
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      </div>
    ) : (
      <p role="status" className="flex items-center gap-2 text-muted">
        <Spinner /> Loading
      </p>
    );
  }

  const ready = documents.filter((d) => d.current);
  return (
    <section aria-labelledby="ask-heading" className="flex flex-col gap-5 pt-6 sm:pt-12">
      <div>
        <h1 id="ask-heading" className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
          What do you want to know?
        </h1>
        <p className="mt-2 max-w-xl text-muted">
          Answers come only from your own documents. Each sentence shows the exact words it is based on, and if your
          documents do not say, you are told so instead of getting a guess.
        </p>
      </div>
      {documents.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-card border border-line bg-cream px-6 py-5">
          <p className="font-medium">Upload a document first.</p>
          <p className="text-sm text-muted">PDF, Word, text or Markdown. It takes a moment to process, then you can ask.</p>
          <Link
            href="/documents"
            className="bg-brand-gradient inline-flex min-h-11 items-center rounded-pill px-6 text-sm font-semibold text-white"
          >
            Go to documents
          </Link>
        </div>
      ) : ready.length === 0 ? (
        <div className="flex flex-col items-start gap-3 rounded-card border border-line bg-cream px-6 py-5">
          {documents.some((d) => d.processing) ? (
            <ReadingProgress documents={documents} />
          ) : (
            <>
              <p className="font-medium">None of your documents could be read.</p>
              <p className="text-sm text-muted">See why in the documents list, then retry or upload another file.</p>
            </>
          )}
          <Button variant="secondary" onClick={onShowDocuments}>
            Show progress
          </Button>
        </div>
      ) : suggestions.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">Try asking</p>
          <ul className="grid gap-2 sm:grid-cols-2">
            {suggestions.map((question) => (
              <li key={question}>
                <button
                  type="button"
                  onClick={() => onAsk(question)}
                  className="h-full w-full rounded-card border border-line bg-paper px-4 py-3 text-left text-sm transition-colors hover:border-brand hover:bg-brand/5"
                >
                  {question}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-muted">
          {ready.length === 1 ? "1 document is" : `${ready.length} documents are`} ready to search.
        </p>
      )}
    </section>
  );
}
