"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useSession } from "@/lib/session";
import { Button, FullPageStatus, Notice, Spinner } from "./ui";
import { Wordmark } from "./Wordmark";

export function Home() {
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
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <Wordmark />
          <div className="flex items-center gap-4">
            <span className="max-w-[16rem] truncate text-sm text-muted" title={session.user.email}>
              {session.user.email}
            </span>
            <Button variant="secondary" onClick={onLogout} busy={loggingOut}>
              Log out
            </Button>
          </div>
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-4 py-10 sm:px-6">
        {logoutError ? <Notice tone="error">{logoutError}</Notice> : null}
        <section className="rounded-panel bg-cream p-8 sm:p-12">
          <h1 className="font-display text-3xl font-semibold tracking-tight text-ink sm:text-4xl">You are signed in.</h1>
          <p className="mt-3 max-w-2xl text-muted">
            Your account and session are working. Document upload and chat are the next parts to be built and will
            appear here.
          </p>
        </section>
      </main>
    </>
  );
}
