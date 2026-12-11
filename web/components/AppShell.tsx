"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useSession } from "@/lib/session";
import { Button, FullPageStatus, Notice, Spinner } from "./ui";
import { Wordmark } from "./Wordmark";

export type Section = "chat" | "documents" | "settings";

const NAV: { section: Section; href: string; label: string }[] = [
  { section: "chat", href: "/ask", label: "Ask" },
  { section: "documents", href: "/documents", label: "Documents" },
  { section: "settings", href: "/settings", label: "Settings" },
];

/**
 * The signed-in frame: header with navigation, and a guard that sends signed-out visitors
 * to /login. Children render only once the session is known to be valid.
 */
export function AppShell({
  active,
  wide = false,
  children,
}: {
  active: Section;
  /** Full-width content (the chat), instead of the centred column. */
  wide?: boolean;
  children: ReactNode;
}) {
  const router = useRouter();
  const { session, logout, retry } = useSession();
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);

  useEffect(() => {
    if (session.status === "signedOut") router.replace("/login");
  }, [session.status, router]);

  if (session.status === "error") {
    return (
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-4 p-6">
        <Notice tone="error">We could not reach the server to check your session.</Notice>
        <Button onClick={retry} variant="secondary">
          Try again
        </Button>
      </main>
    );
  }

  if (session.status !== "signedIn") {
    return (
      <FullPageStatus>
        <Spinner />
        <span>Loading</span>
      </FullPageStatus>
    );
  }

  async function onLogout() {
    setLoggingOut(true);
    setLogoutError(null);
    try {
      await logout();
    } catch {
      setLogoutError("Could not log out. Try again.");
      setLoggingOut(false);
    }
  }

  return (
    <>
      <header className="border-b border-line">
        <div
          className={`mx-auto flex w-full flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-3 sm:px-6 ${
            wide ? "" : "max-w-6xl"
          }`}
        >
          <div className="flex items-center gap-6">
            <Wordmark href="/ask" />
            <nav aria-label="Main">
              <ul className="flex items-center gap-1">
                {NAV.map((item) => (
                  <li key={item.section}>
                    <Link
                      href={item.href}
                      aria-current={item.section === active ? "page" : undefined}
                      className={`inline-flex min-h-11 items-center rounded-pill px-4 text-sm font-semibold transition-colors ${
                        item.section === active ? "bg-ink text-white" : "text-muted hover:bg-cream hover:text-ink"
                      }`}
                    >
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          </div>
          <div className="flex items-center gap-4">
            <span className="hidden max-w-[16rem] truncate text-sm text-muted sm:inline" title={session.user.email}>
              {session.user.email}
            </span>
            <Button variant="secondary" onClick={onLogout} busy={loggingOut}>
              Log out
            </Button>
          </div>
        </div>
      </header>
      {logoutError ? (
        <div className="mx-auto w-full max-w-6xl px-4 pt-4 sm:px-6">
          <Notice tone="error">{logoutError}</Notice>
        </div>
      ) : null}
      {wide ? (
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      ) : (
        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-10 sm:px-6">{children}</main>
      )}
    </>
  );
}
