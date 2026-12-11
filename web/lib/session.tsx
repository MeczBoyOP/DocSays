"use client";

import type { AuthResponse, User } from "@docsays/shared";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, ApiError, onSessionExpired } from "./api";

type SessionState =
  | { status: "loading"; user: null }
  /** `notice` is shown on the login page (for example after the account was deleted). */
  | { status: "signedOut"; user: null; notice?: string }
  | { status: "signedIn"; user: User }
  | { status: "error"; user: null };

interface SessionContextValue {
  session: SessionState;
  /** Called after a successful sign-up or login. */
  setUser(user: User): void;
  /** Revokes the session on the server, then forgets the user locally. */
  logout(): Promise<void>;
  /** Forgets the user locally when the server has already ended the session. */
  signedOut(notice?: string): void;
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

  // Any later call that gets 401 UNAUTHORIZED means the session expired or was revoked:
  // forget the user so the signed-in pages send them back to /login. While loading, the
  // /auth/me call above already handles its own 401.
  useEffect(
    () =>
      onSessionExpired(() =>
        setSession((current) => (current.status === "signedIn" ? { status: "signedOut", user: null } : current)),
      ),
    [],
  );

  const setUser = useCallback((user: User) => setSession({ status: "signedIn", user }), []);

  const logout = useCallback(async () => {
    await api<void>("/auth/logout", { method: "POST" });
    setSession({ status: "signedOut", user: null });
  }, []);

  const signedOut = useCallback((notice?: string) => setSession({ status: "signedOut", user: null, notice }), []);

  const retry = useCallback(() => {
    setSession({ status: "loading", user: null });
    setAttempt((value) => value + 1);
  }, []);

  const value = useMemo(
    () => ({ session, setUser, logout, signedOut, retry }),
    [session, setUser, logout, signedOut, retry],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession must be used inside <SessionProvider>");
  return value;
}
