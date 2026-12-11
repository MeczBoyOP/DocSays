"use client";

import type { AuthResponse, User } from "@docsays/shared";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";

type SessionState =
  | { status: "loading"; user: null }
  | { status: "signedOut"; user: null }
  | { status: "signedIn"; user: User }
  | { status: "error"; user: null };

interface SessionContextValue {
  session: SessionState;
  /** Called after a successful sign-up or login. */
  setUser(user: User): void;
  /** Revokes the session on the server, then forgets the user locally. */
  logout(): Promise<void>;
  retry(): void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>({ status: "loading", user: null });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api<AuthResponse>("/auth/me", { signal: controller.signal })
      .then(({ user }) => setSession({ status: "signedIn", user }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) setSession({ status: "signedOut", user: null });
        else setSession({ status: "error", user: null });
      });
    return () => controller.abort();
  }, [attempt]);

  const setUser = useCallback((user: User) => setSession({ status: "signedIn", user }), []);

  const logout = useCallback(async () => {
    await api<void>("/auth/logout", { method: "POST" });
    setSession({ status: "signedOut", user: null });
  }, []);

  const retry = useCallback(() => {
    setSession({ status: "loading", user: null });
    setAttempt((value) => value + 1);
  }, []);

  const value = useMemo(() => ({ session, setUser, logout, retry }), [session, setUser, logout, retry]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside <SessionProvider>");
  return value;
}
