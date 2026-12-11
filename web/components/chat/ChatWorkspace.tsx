"use client";

import {
  QUESTION_MAX_LENGTH,
  type ChatDetailResponse,
  type ChatListResponse,
  type ChatView,
  type DocumentListResponse,
  type DocumentView,
  type MessageView,
} from "@docsays/shared";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { askQuestion } from "@/lib/chat";
import { Dialog } from "../Dialog";
import { Button, Notice, Spinner } from "../ui";
import { AssistantAnswer, PendingAnswerView, type PendingAnswer, type SelectedCitation } from "./Answer";
import { ChatList } from "./ChatList";
import { CitationPanel } from "./CitationPanel";
import { Composer } from "./Composer";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SUGGESTIONS = 4;

/** The chat named in the address bar (/ask?chat=<id>), and a question passed with ?ask=. */
function readUrl(): { chat: string | null; ask: string | null } {
  const params = new URLSearchParams(window.location.search);
  const chat = params.get("chat");
  return { chat: chat && UUID.test(chat) ? chat.toLowerCase() : null, ask: params.get("ask") };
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
 * Rendered only in the browser, after the session is known (see AppShell), so reading the
 * address bar during the first render is safe.
 */
export function ChatWorkspace() {
  const [initial] = useState(readUrl);
  const [chatId, setChatId] = useState<string | null>(initial.chat);
  const [chatState, setChatState] = useState<ChatState>(initial.chat ? "loading" : "idle");
  const [reloadKey, setReloadKey] = useState(0);
  const [messages, setMessages] = useState<MessageView[]>([]);
  const [documents, setDocuments] = useState<DocumentView[] | null>(null);
  const [documentsError, setDocumentsError] = useState<string | null>(null);
  const [chats, setChats] = useState<ChatView[] | null>(null);
  const [chatsError, setChatsError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAnswer | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [draft, setDraft] = useState(() => (initial.ask ?? "").slice(0, QUESTION_MAX_LENGTH));
  const [scope, setScope] = useState<string[]>([]);
  const [selected, setSelected] = useState<SelectedCitation | null>(null);
  const [toDelete, setToDelete] = useState<ChatView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [listOpen, setListOpen] = useState(false);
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

  const refreshChats = useCallback(
    () =>
      api<ChatListResponse>("/chats").then(
        (body) => {
          setChats(body.chats);
          setChatsError(null);
        },
        (error: unknown) => setChatsError(error instanceof ApiError ? error.message : "Could not load your chats."),
      ),
    [],
  );

  useEffect(() => {
    void refreshDocuments();
    void refreshChats();
  }, [refreshDocuments, refreshChats]);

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
      setListOpen(false);
      if (history === "push") window.history.pushState(null, "", chatUrl(id));
      if (history === "replace") window.history.replaceState(null, "", chatUrl(id));
    },
    [],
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
        setChats((list) => [chat, ...(list ?? [])]);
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

  async function confirmDeleteChat() {
    if (!toDelete || deleting) return;
    const target = toDelete;
    setDeleting(true);
    try {
      await api(`/chats/${target.id}`, { method: "DELETE" });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) {
        setChatsError(error instanceof ApiError ? error.message : "Could not delete the chat.");
      }
    }
    if (target.id === chatId) openChat(null, "replace");
    await refreshChats();
    setDeleting(false);
    setToDelete(null);
  }

  const busy = pending !== null;
  const searchable = documents?.filter((d) => d.current) ?? [];
  const documentName = (id: string) => documents?.find((d) => d.id === id)?.name ?? "a deleted document";

  const chatList = (
    <ChatList
      chats={chats}
      error={chatsError}
      activeId={chatId}
      onSelect={(id) => openChat(id)}
      onNew={() => {
        openChat(null);
        inputRef.current?.focus();
      }}
      onDelete={setToDelete}
      onRetry={() => void refreshChats()}
    />
  );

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
                onSelect={setSelected}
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
              <PendingAnswerView pending={pending} selectedKey={selected?.key ?? null} onSelect={setSelected} />
            </li>
          </>
        ) : null}
      </ol>
    );
  }

  const canAsk = searchable.length > 0 && chatState !== "missing";

  return (
    <div className="flex flex-1">
      <aside className="hidden w-72 shrink-0 border-r border-line md:block">
        <div className="sticky top-0 max-h-dvh overflow-y-auto p-4">{chatList}</div>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 px-4 pt-4 pb-4 sm:px-6 md:pt-6">
          {/* Phones: the chat list opens as a bottom sheet. */}
          <div className="flex items-center justify-between gap-2 md:hidden">
            <button
              type="button"
              onClick={() => setListOpen(true)}
              className="inline-flex min-h-11 items-center gap-2 rounded-pill border border-line bg-paper px-4 text-sm font-semibold"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8">
                <path d="M4 7h16M4 12h16M4 17h10" strokeLinecap="round" />
              </svg>
              Chats
            </button>
            {chatId !== null ? (
              <button
                type="button"
                onClick={() => {
                  openChat(null);
                  inputRef.current?.focus();
                }}
                className="inline-flex min-h-11 items-center gap-1.5 rounded-pill px-4 text-sm font-semibold text-brand hover:bg-brand/10"
              >
                <span aria-hidden="true" className="text-lg leading-none">
                  +
                </span>
                New chat
              </button>
            ) : null}
          </div>
          {body}
          <div ref={endRef} />
        </div>
        {/* Docked above the phone tab bar; at the window's bottom elsewhere. */}
        <div className="sticky bottom-0 z-10 bg-linear-to-t from-paper from-70% to-paper/0 pt-6 pb-3 max-md:bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:pb-4">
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
      </main>

      {selected ? <CitationPanel citation={selected.citation} onClose={() => setSelected(null)} /> : null}

      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>

      <Dialog open={listOpen} title="Chats" onClose={() => setListOpen(false)}>
        {chatList}
      </Dialog>

      <Dialog
        open={toDelete !== null}
        title="Delete this chat?"
        onClose={() => {
          if (!deleting) setToDelete(null);
        }}
      >
        {toDelete ? (
          <>
            <p className="text-sm text-muted">
              <strong className="text-ink">“{toDelete.title}”</strong> and all its questions and answers will be deleted.
              Your documents are not affected.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" disabled={deleting} onClick={() => setToDelete(null)}>
                Cancel
              </Button>
              <Button variant="danger" busy={deleting} onClick={() => void confirmDeleteChat()}>
                {deleting ? "Deleting" : "Delete chat"}
              </Button>
            </div>
          </>
        ) : null}
      </Dialog>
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

function EmptyState({
  documents,
  error,
  onRetry,
  suggestions,
  onAsk,
}: {
  documents: DocumentView[] | null;
  error: string | null;
  onRetry: () => void;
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
          <p className="font-medium">Your documents are still being processed.</p>
          <p className="text-sm text-muted">You can ask as soon as one is ready.</p>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onRetry}>
              Check again
            </Button>
            <Link href="/documents" className="inline-flex min-h-11 items-center px-3 text-sm font-semibold underline">
              See progress
            </Link>
          </div>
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
