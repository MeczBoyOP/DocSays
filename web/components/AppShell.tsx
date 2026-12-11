"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useSession } from "@/lib/session";
import { ThemeToggle } from "./ThemeToggle";
import { Button, FullPageStatus, Notice, Spinner } from "./ui";
import { Wordmark } from "./Wordmark";

export type Section = "chat" | "documents" | "settings";

function AskIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M4.5 6.5a3 3 0 0 1 3-3h9a3 3 0 0 1 3 3v6.5a3 3 0 0 1-3 3H11l-4.5 4v-4h0a3 3 0 0 1-2-2.8Z" strokeLinejoin="round" />
      <path d="M8.5 8.5h7M8.5 11.5h4.5" strokeLinecap="round" />
    </svg>
  );
}

function DocumentsIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M7 3.5h7l4 4V18a2.5 2.5 0 0 1-2.5 2.5h-8A2.5 2.5 0 0 1 5 18V6a2.5 2.5 0 0 1 2-2.5Z" strokeLinejoin="round" />
      <path d="M13.5 3.5V8h4.5M8.5 12h7M8.5 15.5h5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" strokeLinecap="round" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
    </svg>
  );
}

const NAV: { section: Section; href: string; label: string; icon: () => ReactNode }[] = [
  { section: "chat", href: "/ask", label: "Ask", icon: AskIcon },
  { section: "documents", href: "/documents", label: "Documents", icon: DocumentsIcon },
  { section: "settings", href: "/settings", label: "Settings", icon: SettingsIcon },
];

/**
 * The signed-in frame, and a guard that sends signed-out visitors to /login. Children
 * render only once the session is known to be valid.
 *
 * Tablets and desktops get a header with navigation. Phones get an app layout instead: a
 * compact top bar and a tab bar fixed to the bottom of the screen, clear of the home
 * indicator (safe-area insets).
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
      {/* Tablet and desktop header. */}
      <header className="sticky top-0 z-20 border-b border-line bg-paper/85 backdrop-blur-md max-md:hidden">
        <div
          className={`mx-auto flex w-full items-center justify-between gap-6 px-6 py-3 ${wide ? "" : "max-w-7xl"}`}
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
                        item.section === active ? "bg-ink text-paper" : "text-muted hover:bg-cream hover:text-ink"
                      }`}
                    >
                      {item.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          </div>
          <div className="flex items-center gap-3">
            <span className="hidden max-w-[16rem] truncate text-sm text-muted lg:inline" title={session.user.email}>
              {session.user.email}
            </span>
            <ThemeToggle />
            <Button variant="secondary" onClick={onLogout} busy={loggingOut}>
              Log out
            </Button>
          </div>
        </div>
      </header>

      {/* Phone top bar. */}
      <header className="sticky top-0 z-20 border-b border-line bg-paper/85 pt-[env(safe-area-inset-top)] backdrop-blur-md md:hidden">
        <div className="flex h-14 items-center justify-between gap-2 pr-2 pl-4">
          <Wordmark href="/ask" />
          <ThemeToggle />
        </div>
      </header>

      {logoutError ? (
        <div className="mx-auto w-full max-w-7xl px-4 pt-4 sm:px-6">
          <Notice tone="error">{logoutError}</Notice>
        </div>
      ) : null}
      {wide ? (
        <div className="flex min-h-0 flex-1 flex-col max-md:pb-tabbar">{children}</div>
      ) : (
        <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-6 px-4 py-6 max-md:pb-tabbar sm:px-6 md:py-10">
          {children}
        </main>
      )}

      {/* Phone tab bar. */}
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-paper/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
      >
        <ul className="mx-auto grid max-w-md grid-cols-3">
          {NAV.map((item) => {
            const current = item.section === active;
            const Icon = item.icon;
            return (
              <li key={item.section}>
                <Link
                  href={item.href}
                  aria-current={current ? "page" : undefined}
                  className={`flex h-17 flex-col items-center justify-center gap-1 text-[0.6875rem] font-semibold ${
                    current ? "text-brand" : "text-muted"
                  }`}
                >
                  <span
                    className={`inline-flex h-8 w-14 items-center justify-center rounded-pill transition-colors ${
                      current ? "bg-brand/12" : ""
                    }`}
                  >
                    <Icon />
                  </span>
                  {item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </>
  );
}
