"use client";

import type { ChatListResponse, ChatView } from "@docsays/shared";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError } from "@/lib/api";

/** What the open chat page does when the sidebar asks it to switch chats. */
export type ChatHandlers = {
  select: (id: string) => void;
  newChat: () => void;
  /** A chat was deleted from the sidebar; the page leaves it if it is open. */
  deleted: (id: string) => void;
};

type ChatsValue = {
  chats: ChatView[] | null;
  error: string | null;
  refresh: () => Promise<void>;
  /** Puts a chat created on the page at the top of the list before the next refresh. */
  add: (chat: ChatView) => void;
  activeId: string | null;
  setActiveId: (id: string | null) => void;
  /** The chat page registers itself while it is open; returns the unregister function. */
  register: (handlers: ChatHandlers) => () => void;
  handlers: () => ChatHandlers | null;
};

const ChatsContext = createContext<ChatsValue | null>(null);

/**
 * The chat list belongs to the app frame, not the chat page, so the sidebar shows recent
 * chats on every signed-in page and stays loaded while moving between them.
 */
export function ChatsProvider({ children }: { children: ReactNode }) {
  const [chats, setChats] = useState<ChatView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const handlersRef = useRef<ChatHandlers | null>(null);

  const refresh = useCallback(
    () =>
      api<ChatListResponse>("/chats").then(
        (body) => {
          setChats(body.chats);
          setError(null);
        },
        (failure: unknown) => setError(failure instanceof ApiError ? failure.message : "Could not load your chats."),
      ),
    [],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const add = useCallback((chat: ChatView) => setChats((list) => [chat, ...(list ?? []).filter((c) => c.id !== chat.id)]), []);

  const register = useCallback((handlers: ChatHandlers) => {
    handlersRef.current = handlers;
    return () => {
      if (handlersRef.current === handlers) handlersRef.current = null;
    };
  }, []);

  const handlers = useCallback(() => handlersRef.current, []);

  const value = useMemo(
    () => ({ chats, error, refresh, add, activeId, setActiveId, register, handlers }),
    [chats, error, refresh, add, activeId, register, handlers],
  );
  return <ChatsContext.Provider value={value}>{children}</ChatsContext.Provider>;
}

export function useChats(): ChatsValue {
  const value = useContext(ChatsContext);
  if (!value) throw new Error("useChats must be used inside ChatsProvider");
  return value;
}
