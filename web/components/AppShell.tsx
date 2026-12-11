"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ChatView } from "@docsays/shared";
import { api, ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ChatsProvider, useChats } from "./chat/ChatsContext";
import { Dialog } from "./Dialog";
import { ThemeToggle } from "./ThemeToggle";
import { Button, FullPageStatus, Notice, Spinner } from "./ui";
import { Wordmark } from "./Wordmark";

type Section = "chat" | "documents" | "settings";

const SIDEBAR_KEY = "docsays-sidebar";

function sectionOf(pathname: string): Section {
  if (pathname.startsWith("/documents")) return "documents";
  if (pathname.startsWith("/settings")) return "settings";
  return "chat";
}

/* Icons: 24px grid, drawn with the current text colour. */
function Icon({ children, className = "size-5" }: { children: ReactNode; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={`shrink-0 ${className}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}
const MenuIcon = () => (
  <Icon>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </Icon>
);
const CloseIcon = () => (
  <Icon>
    <path d="M6 6l12 12M18 6 6 18" />
  </Icon>
);
const NewChatIcon = () => (
  <Icon>
    <path d="M12 4H7a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-5" />
    <path d="M17.5 3.5a2.1 2.1 0 0 1 3 3L13 14l-4 1 1-4Z" />
  </Icon>
);
const AskIcon = ({ className }: { className?: string }) => (
  <Icon className={className}>
    <path d="M4.5 6.5a3 3 0 0 1 3-3h9a3 3 0 0 1 3 3v6.5a3 3 0 0 1-3 3H11l-4.5 4v-4a3 3 0 0 1-2-2.8Z" />
    <path d="M8.5 8.5h7M8.5 11.5h4.5" />
  </Icon>
);
const DocumentsIcon = ({ className }: { className?: string }) => (
  <Icon className={className}>
    <path d="M7 3.5h7l4 4V18a2.5 2.5 0 0 1-2.5 2.5h-8A2.5 2.5 0 0 1 5 18V6a2.5 2.5 0 0 1 2-2.5Z" />
    <path d="M13.5 3.5V8h4.5M8.5 12h7M8.5 15.5h5" />
  </Icon>
);
const SettingsIcon = ({ className }: { className?: string }) => (
  <Icon className={className}>
    <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
    <circle cx="15" cy="7" r="2" />
    <circle cx="9" cy="17" r="2" />
  </Icon>
);
const LogoutIcon = () => (
  <Icon>
    <path d="M14 4h3a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3h-3M10 8l-4 4 4 4M6 12h9" />
  </Icon>
);
const TrashIcon = () => (
  <Icon className="size-4">
    <path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10.5 10.5v5M13.5 10.5v5" />
  </Icon>
);

const NAV: { section: Section; href: string; label: string; icon: (props: { className?: string }) => ReactNode }[] = [
  { section: "chat", href: "/ask", label: "Ask", icon: AskIcon },
  { section: "documents", href: "/documents", label: "Documents", icon: DocumentsIcon },
  { section: "settings", href: "/settings", label: "Settings", icon: SettingsIcon },
];

function Avatar({ email, className = "size-9 text-sm" }: { email: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`bg-brand-gradient inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white ${className}`}
    >
      {email.slice(0, 1).toUpperCase()}
    </span>
  );
}

const railButton =
  "inline-flex size-11 shrink-0 items-center justify-center rounded-pill text-ink transition-colors hover:bg-ink/6";

/**
 * The signed-in frame, laid out like a chat app: a sidebar (navigation, recent chats and the
 * account) and a top bar stay put, and only the content between them scrolls. On desktops
 * the sidebar folds to a rail of icons; on phones it is a drawer opened from the top bar,
 * and the main sections are also on a tab bar at the bottom.
 *
 * It also guards the pages: signed-out visitors are sent to /login, and pages render only
 * once the session is known to be valid.
 */
export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { session, retry } = useSession();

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

  return (
    <ChatsProvider>
      <Frame email={session.user.email}>{children}</Frame>
    </ChatsProvider>
  );
}

function Frame({ email, children }: { email: string; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const active = sectionOf(pathname);
  const { logout } = useSession();
  const { chats, error: chatsError, refresh, activeId, handlers } = useChats();

  const [collapsed, setCollapsed] = useState(
    () => typeof window !== "undefined" && window.localStorage.getItem(SIDEBAR_KEY) === "collapsed",
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<ChatView | null>(null);
  const [deleting, setDeleting] = useState(false);
  const mainRef = useRef<HTMLElement>(null);

  // A new page starts at its top: the frame (and its scroll position) outlives pages.
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
  }, [pathname]);

  function toggleCollapsed() {
    setCollapsed((was) => {
      try {
        window.localStorage.setItem(SIDEBAR_KEY, was ? "open" : "collapsed");
      } catch {
        // Private mode: the choice lasts for this page only.
      }
      return !was;
    });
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

  function selectChat(id: string) {
    setDrawerOpen(false);
    const page = handlers();
    if (page) page.select(id);
    else router.push(`/ask?chat=${id}`);
  }

  function newChat() {
    setDrawerOpen(false);
    const page = handlers();
    if (page) page.newChat();
    else router.push("/ask");
  }

  async function confirmDelete() {
    if (!toDelete || deleting) return;
    const target = toDelete;
    setDeleting(true);
    try {
      await api(`/chats/${target.id}`, { method: "DELETE" });
    } catch (failure) {
      if (!(failure instanceof ApiError && failure.status === 404)) {
        setLogoutError(failure instanceof ApiError ? failure.message : "Could not delete the chat.");
      }
    }
    handlers()?.deleted(target.id);
    await refresh();
    setDeleting(false);
    setToDelete(null);
  }

  const title =
    active === "documents"
      ? "Documents"
      : active === "settings"
        ? "Settings"
        : (chats?.find((chat) => chat.id === activeId)?.title ?? "New chat");

  const sidebar = (inDrawer: boolean) => (
    <Sidebar
      collapsed={!inDrawer && collapsed}
      inDrawer={inDrawer}
      onMenu={inDrawer ? () => setDrawerOpen(false) : toggleCollapsed}
      active={active}
      email={email}
      chats={chats}
      chatsError={chatsError}
      activeChatId={active === "chat" ? activeId : null}
      onRetry={() => void refresh()}
      onSelect={selectChat}
      onNew={newChat}
      onDelete={setToDelete}
      onNavigate={() => setDrawerOpen(false)}
      onLogout={() => void onLogout()}
      loggingOut={loggingOut}
    />
  );

  return (
    <div className="flex h-dvh w-full overflow-hidden">
      <aside
        className={`flex shrink-0 flex-col bg-(--tint-a) transition-[width] duration-200 max-md:hidden ${
          collapsed ? "w-18" : "w-72"
        }`}
      >
        {sidebar(false)}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="z-20 shrink-0 bg-paper pt-[env(safe-area-inset-top)] max-md:border-b max-md:border-line">
          <div className="flex h-14 items-center gap-1 px-2 md:h-16 md:gap-3 md:px-6">
            <button
              type="button"
              className={`${railButton} md:hidden`}
              aria-label="Open menu"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(true)}
            >
              <MenuIcon />
            </button>
            <p className="min-w-0 flex-1 truncate font-display text-base font-semibold tracking-tight md:text-lg" title={title}>
              {title}
            </p>
            {active === "chat" && activeId !== null ? (
              <button type="button" className={`${railButton} md:hidden`} aria-label="New chat" onClick={newChat}>
                <NewChatIcon />
              </button>
            ) : null}
            <ThemeToggle />
            <Link
              href="/settings"
              title={email}
              aria-label="Account settings"
              className="inline-flex size-11 items-center justify-center rounded-pill max-md:hidden"
            >
              <Avatar email={email} />
            </Link>
          </div>
        </header>

        {logoutError ? (
          <div className="shrink-0 px-4 pt-3 md:px-6">
            <Notice tone="error">{logoutError}</Notice>
          </div>
        ) : null}

        <main
          ref={mainRef}
          className={`min-h-0 flex-1 ${active === "chat" ? "flex flex-col overflow-hidden" : "overflow-y-auto overscroll-contain"}`}
        >
          {active === "chat" ? (
            children
          ) : (
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 md:px-10 md:py-8">{children}</div>
          )}
        </main>

        {/* Phone tab bar: the last row of the screen, clear of the home indicator. */}
        <nav aria-label="Sections" className="shrink-0 border-t border-line bg-paper pb-[env(safe-area-inset-bottom)] md:hidden">
          <ul className="mx-auto grid max-w-md grid-cols-3">
            {NAV.map((item) => {
              const current = item.section === active;
              const ItemIcon = item.icon;
              return (
                <li key={item.section}>
                  <Link
                    href={item.href}
                    aria-current={current ? "page" : undefined}
                    className={`flex h-16 flex-col items-center justify-center gap-1 text-[0.6875rem] font-semibold ${
                      current ? "text-brand" : "text-muted"
                    }`}
                  >
                    <span
                      className={`inline-flex h-8 w-14 items-center justify-center rounded-pill transition-colors ${
                        current ? "bg-brand/12" : ""
                      }`}
                    >
                      <ItemIcon className="size-6" />
                    </span>
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>

      <Drawer open={drawerOpen} onClose={() => setDrawerOpen(false)}>
        {sidebar(true)}
      </Drawer>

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
              <Button variant="danger" busy={deleting} onClick={() => void confirmDelete()}>
                {deleting ? "Deleting" : "Delete chat"}
              </Button>
            </div>
          </>
        ) : null}
      </Dialog>
    </div>
  );
}

function Sidebar({
  collapsed,
  inDrawer,
  onMenu,
  active,
  email,
  chats,
  chatsError,
  activeChatId,
  onRetry,
  onSelect,
  onNew,
  onDelete,
  onNavigate,
  onLogout,
  loggingOut,
}: {
  collapsed: boolean;
  inDrawer: boolean;
  onMenu: () => void;
  active: Section;
  email: string;
  chats: ChatView[] | null;
  chatsError: string | null;
  activeChatId: string | null;
  onRetry: () => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (chat: ChatView) => void;
  onNavigate: () => void;
  onLogout: () => void;
  loggingOut: boolean;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1 px-3.5 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className="flex h-11 items-center gap-2 md:mt-1">
        <button
          type="button"
          className={railButton}
          onClick={onMenu}
          aria-label={inDrawer ? "Close menu" : collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={inDrawer ? true : !collapsed}
          title={inDrawer ? "Close menu" : collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {inDrawer ? <CloseIcon /> : <MenuIcon />}
        </button>
        {collapsed ? null : <Wordmark href="/ask" />}
      </div>

      <button
        type="button"
        onClick={onNew}
        title={collapsed ? "New chat" : undefined}
        aria-label={collapsed ? "New chat" : undefined}
        className={`mt-4 inline-flex min-h-11 items-center gap-3 rounded-pill text-sm font-semibold transition-colors ${
          collapsed
            ? "size-11 justify-center bg-paper text-ink shadow-[0_0.0625rem_0.25rem_rgb(0_0_0/0.08)] hover:text-brand"
            : "w-fit bg-paper py-2 pr-5 pl-3.5 text-ink shadow-[0_0.0625rem_0.25rem_rgb(0_0_0/0.08)] hover:text-brand"
        }`}
      >
        <NewChatIcon />
        {collapsed ? null : "New chat"}
      </button>

      <nav aria-label="Main" className="mt-4">
        <ul className="flex flex-col gap-0.5">
          {NAV.map((item) => {
            const current = item.section === active;
            const ItemIcon = item.icon;
            return (
              <li key={item.section}>
                <Link
                  href={item.href}
                  onClick={onNavigate}
                  aria-current={current ? "page" : undefined}
                  aria-label={collapsed ? item.label : undefined}
                  title={collapsed ? item.label : undefined}
                  className={`flex min-h-11 items-center gap-3 rounded-pill text-sm font-medium transition-colors ${
                    collapsed ? "w-11 justify-center" : "px-3.5"
                  } ${current ? "bg-brand/12 text-brand" : "text-ink hover:bg-ink/6"}`}
                >
                  <ItemIcon />
                  {collapsed ? null : item.label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      {collapsed ? (
        <div className="flex-1" />
      ) : (
        <section aria-labelledby={inDrawer ? "recent-drawer" : "recent-sidebar"} className="mt-5 flex min-h-0 flex-1 flex-col">
          <h2 id={inDrawer ? "recent-drawer" : "recent-sidebar"} className="px-3.5 pb-1.5 text-xs font-semibold text-muted">
            Recent chats
          </h2>
          <div className="-mx-1.5 min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5">
            {chats === null && chatsError ? (
              <div className="flex flex-col gap-2 px-3.5 text-sm">
                <p className="text-danger">{chatsError}</p>
                <button type="button" className="w-fit text-muted underline hover:text-ink" onClick={onRetry}>
                  Try again
                </button>
              </div>
            ) : chats === null ? (
              <p role="status" className="flex items-center gap-2 px-3.5 text-sm text-muted">
                <Spinner /> Loading chats
              </p>
            ) : chats.length === 0 ? (
              <p className="px-3.5 text-sm text-muted">Your questions are saved here as chats.</p>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {chats.map((chat) => {
                  const current = chat.id === activeChatId;
                  return (
                    <li key={chat.id} className="group relative">
                      <button
                        type="button"
                        onClick={() => onSelect(chat.id)}
                        aria-current={current ? "page" : undefined}
                        className={`flex min-h-10 w-full items-center rounded-pill py-2 pr-11 pl-3.5 text-left text-sm transition-colors ${
                          current ? "bg-brand/12 font-medium text-ink" : "text-ink/85 hover:bg-ink/6"
                        }`}
                      >
                        <span className="truncate">{chat.title}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onDelete(chat)}
                        aria-label={`Delete chat “${chat.title}”`}
                        title="Delete chat"
                        className="absolute inset-y-0 right-1 my-auto inline-flex size-9 items-center justify-center rounded-pill text-muted transition-opacity hover:bg-danger/10 hover:text-danger focus-visible:opacity-100 pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100"
                      >
                        <TrashIcon />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      )}

      <div className={`mt-2 flex items-center gap-2 border-t border-line pt-3 ${collapsed ? "flex-col" : ""}`}>
        {collapsed ? null : (
          <>
            <Avatar email={email} />
            <p className="min-w-0 flex-1 truncate text-sm text-muted" title={email}>
              {email}
            </p>
          </>
        )}
        <button
          type="button"
          onClick={onLogout}
          disabled={loggingOut}
          aria-label="Log out"
          title="Log out"
          className={`${railButton} text-muted hover:text-ink disabled:opacity-50`}
        >
          {loggingOut ? <Spinner /> : <LogoutIcon />}
        </button>
      </div>
    </div>
  );
}

/** Phones: the sidebar slides in from the left as a modal drawer. */
function Drawer({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // Widening the window past the phone layout closes it (the sidebar is visible there).
  useEffect(() => {
    if (!open) return;
    const wide = window.matchMedia("(min-width: 48rem)");
    const onChange = () => {
      if (wide.matches) onClose();
    };
    wide.addEventListener("change", onChange);
    return () => wide.removeEventListener("change", onChange);
  }, [open, onClose]);

  return (
    <dialog
      ref={ref}
      aria-label="Menu"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="animate-drawer-in m-0 h-dvh max-h-none w-[min(19rem,86vw)] max-w-none border-0 bg-(--tint-a) p-0 text-ink shadow-2xl backdrop:bg-black/45"
    >
      {open ? <div className="flex h-full flex-col">{children}</div> : null}
    </dialog>
  );
}
