"use client";

import type { ChatView, DocumentListResponse, DocumentVersionView, DocumentView, NameConflictDetails } from "@docsays/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { api, ApiError } from "@/lib/api";
import { ACCEPTED_EXTENSIONS, precheck, uploadFile, type UploadMode } from "@/lib/upload";
import { useChats } from "./chat/ChatsContext";
import { Dialog } from "./Dialog";
import { Button, Notice, Spinner } from "./ui";

export const IN_PROGRESS = new Set(["queued", "parsing", "indexing"]);
const POLL_MS = 2000;
const MAX_BACKOFF_MS = 30_000;
/** How long a new conflict prompt ignores its answer buttons, so a double click meant for
 * the previous prompt cannot answer one the user has not read. */
const ARM_MS = 400;

interface UploadItem {
  key: string;
  file: File;
  progress: number;
  error: string | null;
}

/** An upload the server refused with NAME_CONFLICT, waiting for "new version or separate". */
interface Conflict {
  key: string;
  file: File;
  chatId: string;
  details: NameConflictDetails;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const TYPE_LABEL: Record<DocumentVersionView["fileType"], string> = { pdf: "PDF", docx: "Word", txt: "Text", md: "Markdown" };

export function progressText(version: DocumentVersionView): string {
  switch (version.status) {
    case "queued":
      return "Waiting to be processed";
    case "parsing":
      return version.pageCount ? `Reading page ${Math.max(version.pagesDone, 1)} of ${version.pageCount}` : "Reading the file";
    case "indexing":
      return "Indexing for search";
    case "failed":
      return "Could not be processed";
    default:
      return "Ready";
  }
}

export function Documents() {
  const router = useRouter();
  const { add: addChat } = useChats();
  const [documents, setDocuments] = useState<DocumentView[] | null>(null);
  // The last refresh failed. Before the first good load this replaces the list; after it,
  // the last good list stays and this is shown as a small notice while polling retries.
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [failures, setFailures] = useState(0);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  // Same-name uploads waiting for the user's answer, asked one at a time in arrival order.
  const [conflicts, setConflicts] = useState<Conflict[]>([]);
  const [toDelete, setToDelete] = useState<DocumentView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  // Refs, not state, guard against repeat clicks: two clicks in one tick both see old state.
  const deletingRef = useRef(false);
  const retryingRef = useRef(new Set<string>());
  // Several refreshes can be in flight (poll, upload done, retry); an older answer must not
  // overwrite a newer one.
  const requestSeq = useRef(0);
  const appliedSeq = useRef(0);

  // Never rejects. State is only set in the promise callbacks, so the initial load can call
  // it from an effect.
  const refresh = useCallback((): Promise<void> => {
    const id = ++requestSeq.current;
    return api<DocumentListResponse>("/documents").then(
      (body) => {
        if (id < appliedSeq.current) return;
        appliedSeq.current = id;
        setDocuments(body.documents);
        setRefreshError(null);
        setFailures(0);
      },
      (error: unknown) => {
        if (id < appliedSeq.current) return;
        // A 401 has already switched the session to signed out (see lib/session), which
        // unmounts this component and sends the user to /login.
        setRefreshError(error instanceof ApiError ? error.message : "Could not load your documents.");
        setFailures((count) => count + 1);
      },
    );
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Poll while any version is still being processed (`processing` covers every version, not
  // only the one shown as pending), and keep retrying with backoff after a failed refresh,
  // since the list on screen may then be out of date.
  const processing = documents?.some((d) => d.processing) ?? false;
  useEffect(() => {
    if (!processing && failures === 0) return;
    const delay = failures === 0 ? POLL_MS : Math.min(POLL_MS * 2 ** failures, MAX_BACKOFF_MS);
    const timer = setTimeout(() => void refresh(), delay);
    return () => clearTimeout(timer);
  }, [processing, documents, failures, refresh]);

  const send = useCallback(
    /** Resolves true once the file is stored and queued for reading. */
    async (file: File, target: UploadMode): Promise<boolean> => {
      const key = `${file.name}-${file.size}-${Math.random().toString(36).slice(2)}`;
      const problem = precheck(file);
      setUploads((items) => [...items, { key, file, progress: 0, error: problem }]);
      if (problem) return false;
      try {
        await uploadFile(file, target, (progress) =>
          setUploads((items) => items.map((item) => (item.key === key ? { ...item, progress } : item))),
        );
        setUploads((items) => items.filter((item) => item.key !== key));
        await refresh();
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.code === "NAME_CONFLICT" && error.conflict && target.mode !== "new_version") {
          const details = error.conflict;
          setUploads((items) => items.filter((item) => item.key !== key));
          setConflicts((queue) => [...queue, { key, file, chatId: target.chatId, details }]);
          return false;
        }
        const message = error instanceof ApiError ? error.message : "The upload failed. Try again.";
        setUploads((items) => items.map((item) => (item.key === key ? { ...item, error: message } : item)));
        return false;
      }
    },
    [refresh],
  );

  /**
   * Each chat answers from its own documents, so files uploaded here start a new chat
   * together. Once all of them are in, that chat opens and they are read in the background
   * while it does. If any file failed, the page stays so the reason can be read.
   */
  async function sendAll(files: FileList | File[]) {
    const list = Array.from(files);
    if (list.length === 0) return;
    let chat: ChatView;
    try {
      ({ chat } = await api<{ chat: ChatView }>("/chats", { method: "POST", json: {} }));
    } catch (error) {
      setActionError(error instanceof ApiError ? error.message : "Could not start a chat for these files. Try again.");
      return;
    }
    addChat(chat);
    const results = await Promise.all(list.map((file) => send(file, { mode: "auto", chatId: chat.id })));
    if (results.every(Boolean)) router.push(`/ask?chat=${chat.id}`);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length > 0) void sendAll(event.dataTransfer.files);
  }

  /** Answers the conflict at the head of the queue; the next one (if any) is shown after. */
  function resolveConflict(conflict: Conflict, target: UploadMode | null) {
    setConflicts((queue) => queue.filter((item) => item.key !== conflict.key));
    if (target) void send(conflict.file, target);
  }

  async function retry(document: DocumentView, version: DocumentVersionView) {
    if (retryingRef.current.has(version.id)) return;
    retryingRef.current.add(version.id);
    setRetrying(new Set(retryingRef.current));
    setActionError(null);
    try {
      await api(`/documents/${document.id}/versions/${version.id}/retry`, { method: "POST" });
    } catch (error) {
      // CONFLICT means the version is no longer failed (already retried, say from another
      // tab); the refreshed list shows where it is now, so that is not an error.
      if (!(error instanceof ApiError && error.code === "CONFLICT")) {
        setActionError(error instanceof ApiError ? error.message : "Could not retry. Try again.");
      }
    }
    // Stay busy until the list shows the new status, so the button cannot be pressed again
    // for a version that is already queued.
    await refresh();
    retryingRef.current.delete(version.id);
    setRetrying(new Set(retryingRef.current));
  }

  async function confirmDelete() {
    if (!toDelete || deletingRef.current) return;
    const target = toDelete;
    deletingRef.current = true;
    setDeleting(true);
    setActionError(null);
    try {
      await api(`/documents/${target.id}`, { method: "DELETE" });
    } catch (error) {
      // 404: it is already gone (deleted from another tab, say), which is what was asked.
      if (!(error instanceof ApiError && error.status === 404)) {
        setActionError(error instanceof ApiError ? error.message : "Could not delete the document. Try again.");
      }
    }
    await refresh();
    deletingRef.current = false;
    setDeleting(false);
    setToDelete(null);
  }

  const conflict = conflicts[0];

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="upload-heading" className="flex flex-col gap-4">
        <div>
          <h1 id="upload-heading" className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
            {documents?.length === 0 ? "Start with your documents" : "Your documents"}
          </h1>
          <p className="mt-2 max-w-2xl text-muted">
            Each chat answers only from the files uploaded into it. Files you upload here start a new chat together:
            PDF, Word, text or Markdown, up to 50 MB each. Only you can see them. As soon as they are in, the chat
            opens and they are read in the background. To add files to a chat you already have, use Add files in that
            chat.
          </p>
        </div>

        <div
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`flex flex-col items-center justify-center gap-3 rounded-panel border-2 border-dashed px-6 py-10 text-center transition-colors ${
            dragging ? "border-brand bg-brand/5" : "border-line bg-cream"
          }`}
        >
          <p className="font-display text-lg font-semibold">Drop files here</p>
          <p className="text-sm text-muted">or</p>
          <Button onClick={() => fileInput.current?.click()}>Choose files</Button>
          <input
            ref={fileInput}
            type="file"
            multiple
            accept={ACCEPTED_EXTENSIONS.join(",")}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              if (event.target.files) void sendAll(Array.from(event.target.files));
              event.target.value = "";
            }}
          />
          <p className="text-xs text-muted">PDF · DOCX · TXT · MD · up to 50 MB and 1,000 pages</p>
        </div>

        {uploads.length > 0 ? (
          <ul className="flex flex-col gap-2" aria-label="Uploads">
            {uploads.map((item) => (
              <li key={item.key} className="flex flex-col gap-1.5 rounded-input border border-line px-4 py-3">
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span className="truncate font-medium">{item.file.name}</span>
                  {item.error ? (
                    <button
                      type="button"
                      className="shrink-0 text-muted underline hover:text-ink"
                      onClick={() => setUploads((items) => items.filter((i) => i.key !== item.key))}
                    >
                      Dismiss
                    </button>
                  ) : (
                    <span className="shrink-0 text-muted">{Math.round(item.progress * 100)}%</span>
                  )}
                </div>
                {item.error ? (
                  <p role="alert" className="text-sm text-danger">
                    {item.error}
                  </p>
                ) : (
                  <div
                    role="progressbar"
                    aria-label={`Uploading ${item.file.name}`}
                    aria-valuenow={Math.round(item.progress * 100)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-1.5 overflow-hidden rounded-pill bg-line"
                  >
                    <div className="h-full bg-brand transition-[width]" style={{ width: `${item.progress * 100}%` }} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      {actionError ? <Notice tone="error">{actionError}</Notice> : null}

      <section aria-label="Document list" className="flex flex-col gap-4">
        {documents !== null && refreshError ? (
          <Notice tone="info">
            Could not refresh your documents, so this list may be out of date. Trying again automatically.{" "}
            <button type="button" className="text-muted underline hover:text-ink" onClick={() => void refresh()}>
              Refresh now
            </button>
          </Notice>
        ) : null}
        {documents === null && refreshError ? (
          <div className="flex flex-col items-start gap-3">
            <Notice tone="error">{refreshError}</Notice>
            <Button variant="secondary" onClick={() => void refresh()}>
              Try again
            </Button>
          </div>
        ) : documents === null ? (
          <div role="status" className="flex items-center gap-3 text-muted">
            <Spinner /> Loading your documents
          </div>
        ) : documents.length === 0 ? (
          <p className="rounded-card border border-line px-6 py-8 text-center text-muted">
            No documents yet. Upload one above to start asking questions about it.
          </p>
        ) : (
          <>
          <ul className="grid gap-4 md:grid-cols-2">
            {documents.map((document) => (
              <li key={document.id}>
                <DocumentCard
                  document={document}
                  onReplace={(file) => void send(file, { mode: "new_version", documentId: document.id })}
                  onRetry={(version) => void retry(document, version)}
                  retrying={document.pending ? retrying.has(document.pending.id) : false}
                  onDelete={() => setToDelete(document)}
                />
              </li>
            ))}
          </ul>
          </>
        )}
      </section>

      <Dialog
        open={conflict !== undefined}
        title="A document with this name exists"
        onClose={() => {
          if (conflict) resolveConflict(conflict, null);
        }}
      >
        {conflict ? (
          // Keyed by upload, so each conflict gets a fresh prompt: conflicts that arrive while
          // one is open wait in the queue and never change the one being read.
          <ConflictPrompt
            key={conflict.key}
            conflict={conflict}
            onAnswer={(target) => resolveConflict(conflict, target)}
          />
        ) : null}
      </Dialog>

      <Dialog
        open={toDelete !== null}
        title="Delete this document?"
        onClose={() => {
          if (!deleting) setToDelete(null);
        }}
      >
        {toDelete ? (
          <>
            <p className="text-sm text-muted">
              <strong className="text-ink">“{toDelete.name}”</strong> will be deleted for good: every version, the stored
              file and everything indexed from it. Chat answers that quoted it will show the quote as removed. This
              cannot be undone.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" disabled={deleting} onClick={() => setToDelete(null)}>
                Cancel
              </Button>
              <Button variant="danger" busy={deleting} onClick={() => void confirmDelete()}>
                {deleting ? "Deleting" : "Delete document"}
              </Button>
            </div>
          </>
        ) : null}
      </Dialog>
    </div>
  );
}

/** Asks about one conflicting upload. Its content is fixed for its lifetime (see key above). */
function ConflictPrompt({ conflict, onAnswer }: { conflict: Conflict; onAnswer: (target: UploadMode | null) => void }) {
  const { file, details } = conflict;
  const question = useRef<HTMLParagraphElement>(null);
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    // When this prompt follows another in the same open dialog, move focus to the question
    // so a screen reader reads which file is being asked about. On the first prompt the
    // dialog is not open yet, so this does nothing and showModal() moves focus in itself.
    question.current?.focus();
    const timer = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(timer);
  }, []);

  return (
    <>
      <p ref={question} tabIndex={-1} className="text-sm text-muted outline-none">
        The file <strong className="text-ink">“{file.name}”</strong> ({formatBytes(file.size)}) has the same name as{" "}
        <strong className="text-ink">“{details.name}”</strong>
        {details.currentVersionNumber ? ` (version ${details.currentVersionNumber})` : ""}, already in this chat. Is
        it a newer version of that document, or a different document?
      </p>
      <p className="text-sm text-muted">
        A new version replaces the old one once it has been processed. Until then, answers keep using the old one.
        Cancel skips this file; it is not uploaded.
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={() => onAnswer(null)}>
          Cancel
        </Button>
        <Button variant="secondary" disabled={!armed} onClick={() => onAnswer({ mode: "separate", chatId: conflict.chatId })}>
          Separate document
        </Button>
        <Button disabled={!armed} onClick={() => onAnswer({ mode: "new_version", documentId: details.documentId })}>
          New version
        </Button>
      </div>
    </>
  );
}

export function StatusBadge({ version }: { version: DocumentVersionView }) {
  const look =
    version.status === "ready"
      ? "bg-success/10 text-success"
      : version.status === "failed"
        ? "bg-danger/10 text-danger"
        : "bg-brand/10 text-brand";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-pill px-2.5 py-1 text-xs font-semibold ${look}`}>
      {IN_PROGRESS.has(version.status) ? <Spinner /> : null}
      {progressText(version)}
    </span>
  );
}

function DocumentCard({
  document,
  onReplace,
  onRetry,
  retrying,
  onDelete,
}: {
  document: DocumentView;
  onReplace: (file: File) => void;
  onRetry: (version: DocumentVersionView) => void;
  retrying: boolean;
  onDelete: () => void;
}) {
  const replaceInput = useRef<HTMLInputElement>(null);
  const { current, pending } = document;
  const shown = current ?? pending;

  return (
    <article className="flex h-full flex-col gap-3 rounded-card border border-line bg-paper p-5">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <h2 className="min-w-0 wrap-break-word font-display text-lg font-semibold">{document.name}</h2>
        {shown ? <StatusBadge version={shown} /> : null}
      </header>

      <p className="text-sm">
        {document.chatId ? (
          <Link href={`/ask?chat=${document.chatId}`} className="font-medium text-brand underline-offset-4 hover:underline">
            In chat: {document.chatTitle ?? "Untitled chat"}
          </Link>
        ) : (
          <span className="text-muted">Not in a chat (uploaded before each chat had its own documents)</span>
        )}
      </p>

      {current ? (
        <p className="text-sm text-muted">
          Version {current.versionNumber} · {TYPE_LABEL[current.fileType]}
          {current.pageCount ? ` · ${current.pageCount} pages` : ""} · {formatBytes(current.byteSize)} · updated{" "}
          {dateFormat.format(new Date(current.readyAt ?? current.createdAt))}
          {current.visionPages > 0 ? ` · ${current.visionPages} pages read from images` : ""}
        </p>
      ) : null}

      {current?.summary ? <p className="text-sm leading-relaxed">{current.summary}</p> : null}

      {current && document.chatId && current.suggestedQuestions.length > 0 ? (
        <div className="text-sm">
          <p className="font-medium">You could ask:</p>
          <ul className="mt-1 flex flex-col gap-1">
            {current.suggestedQuestions.map((question) => (
              <li key={question}>
                <Link
                  href={`/ask?${document.chatId ? `chat=${document.chatId}&` : ""}ask=${encodeURIComponent(question)}`}
                  className="text-brand underline-offset-4 hover:underline"
                >
                  {question}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {pending && current ? (
        <div className="rounded-input bg-cream px-3.5 py-3 text-sm">
          <p>
            <span className="font-medium">Version {pending.versionNumber}</span> ({pending.fileName}):{" "}
            {progressText(pending)}
            {IN_PROGRESS.has(pending.status) ? `. Answers use version ${current.versionNumber} until it is ready.` : "."}
          </p>
          {pending.status === "failed" && pending.error ? <p className="mt-1 text-danger">{pending.error}</p> : null}
        </div>
      ) : null}

      {!current && pending?.status === "failed" && pending.error ? (
        <p className="text-sm text-danger">{pending.error}</p>
      ) : null}

      <div className="mt-auto flex flex-wrap gap-2 pt-2">
        {pending?.status === "failed" ? (
          <Button variant="secondary" busy={retrying} onClick={() => onRetry(pending)}>
            {retrying ? "Retrying" : "Retry"}
          </Button>
        ) : null}
        <Button variant="secondary" onClick={() => replaceInput.current?.click()}>
          Replace with new version
        </Button>
        <input
          ref={replaceInput}
          type="file"
          accept={ACCEPTED_EXTENSIONS.join(",")}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) onReplace(file);
            event.target.value = "";
          }}
        />
        {current ? (
          <a
            href={`/api/documents/${document.id}/file`}
            className="inline-flex min-h-11 items-center rounded-pill border border-line px-6 text-sm font-semibold hover:border-ink"
          >
            Download
          </a>
        ) : null}
        <Button variant="secondary" className="text-danger hover:border-danger" onClick={onDelete}>
          Delete
        </Button>
      </div>
    </article>
  );
}
