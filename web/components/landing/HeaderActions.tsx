"use client";

import Link from "next/link";
import { useSession } from "@/lib/session";
import { ThemeToggle } from "../ThemeToggle";
import { ArrowPill } from "./ArrowPill";

const pill =
  "inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-pill px-3.5 text-sm font-semibold transition-colors sm:px-5";

/**
 * The landing page stays static; only these links know about the session. Someone already
 * signed in gets a way back to their documents instead of a sign-up button.
 */
export function HeaderActions() {
  const { session } = useSession();
  return (
    <div className="flex items-center gap-1 sm:gap-2">
      <ThemeToggle />
      {session.status === "signedIn" ? (
        <ArrowPill href="/ask" tone="ink" size="md">
          <span className="max-sm:hidden">Open your documents</span>
          <span className="sm:hidden">Open</span>
        </ArrowPill>
      ) : (
        <>
          <Link href="/login" className={`${pill} text-ink hover:bg-ink/6`}>
            Log in
          </Link>
          {/* On phones the hero's own button is right below; the header stays one line. */}
          <ArrowPill href="/signup" tone="ink" size="md" className="max-sm:hidden">
            Create an account
          </ArrowPill>
        </>
      )}
    </div>
  );
}
