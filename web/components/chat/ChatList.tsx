"use client";

import type { ChatView } from "@docsays/shared";
import { Button, Spinner } from "../ui";

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export function ChatList({
  chats,
  error,
  activeId,
  onSelect,
  onNew,
  onDelete,
  onRetry,
}: {
  chats: ChatView[] | null;
  error: string | null;
  activeId: string | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (chat: ChatView) => void;
  onRetry: () => void;
}) {
  return (
    <nav aria-label="Chats" className="flex flex-col gap-3">
      <Button onClick={onNew} variant={activeId === null ? "secondary" : "primary"}>
        New chat
      </Button>
      {chats === null && error ? (
        <div className="flex flex-col gap-2 text-sm">
          <p className="text-danger">{error}</p>
          <button type="button" className="w-fit text-muted underline hover:text-ink" onClick={onRetry}>
            Try again
          </button>
        </div>
      ) : chats === null ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted">
          <Spinner /> Loading chats
        </p>
      ) : chats.length === 0 ? (
        <p className="text-sm text-muted">Your chats will appear here.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {chats.map((chat) => {
            const active = chat.id === activeId;
            return (
              <li key={chat.id} className="group flex items-stretch gap-1">
                <button
                  type="button"
                  onClick={() => onSelect(chat.id)}
                  aria-current={active ? "page" : undefined}
                  className={`flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-input px-3 py-1.5 text-left transition-colors ${
                    active ? "bg-cream" : "hover:bg-cream/70"
                  }`}
                >
                  <span className="truncate text-sm font-medium">{chat.title}</span>
                  <span className="text-xs text-muted">{dateFormat.format(new Date(chat.updatedAt))}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onDelete(chat)}
                  aria-label={`Delete chat “${chat.title}”`}
                  title="Delete chat"
                  className="inline-flex min-h-11 w-9 shrink-0 items-center justify-center rounded-input text-muted opacity-100 hover:bg-danger/10 hover:text-danger md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                >
                  <span aria-hidden="true">✕</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </nav>
  );
}
