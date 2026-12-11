"use client";

import Link from "next/link";
import { useSession } from "@/lib/session";
import { ThemeToggle } from "../ThemeToggle";

const pillBase =
  "inline-flex items-center justify-center whitespace-nowrap rounded-pill px-3.5 text-sm font-semibold sm:px-5";

/**
 * The landing page stays static; only these links know about the session. Someone already
 * signed in gets a way back to their documents instead of a sign-up button.
 */
export function HeaderActions({ compact = false }: { compact?: boolean }) {
  const { session } = useSession();
  // Shrinks with the bar once the page scrolls.
  const pill = `${pillBase} transition-[min-height,background-color,color] duration-500 ${compact ? "min-h-10" : "min-h-11"}`;
  return (
    <div className="flex items-center gap-1 sm:gap-2">
      <ThemeToggle />
      {session.status === "signedIn" ? (
        <Link href="/ask" className={`${pill} bg-ink text-paper hover:bg-brand`}>
          <span className="max-sm:hidden">Open your documents</span>
          <span className="sm:hidden">Open</span>
        </Link>
      ) : (
        <>
          <Link href="/login" className={`${pill} text-ink hover:bg-cream`}>
            Log in
          </Link>
          {/* On phones the hero's own button is right below; the header stays one line. */}
          <Link href="/signup" className={`${pill} bg-ink text-paper hover:bg-brand max-sm:hidden`}>
            Create an account
          </Link>
        </>
      )}
    </div>
  );
}
