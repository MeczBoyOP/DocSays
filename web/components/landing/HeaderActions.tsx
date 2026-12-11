"use client";

import Link from "next/link";
import { useSession } from "@/lib/session";

const pill =
  "inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-pill px-3.5 text-sm font-semibold transition-colors sm:px-5";

/**
 * The landing page stays static; only these links know about the session. Someone already
 * signed in gets a way back to their documents instead of a sign-up button.
 */
export function HeaderActions() {
  const { session } = useSession();
  if (session.status === "signedIn") {
    return (
      <Link href="/ask" className={`${pill} bg-ink text-white hover:bg-brand`}>
        Open your documents
      </Link>
    );
  }
  return (
    <div className="flex items-center gap-1 sm:gap-2">
      <Link href="/login" className={`${pill} text-ink hover:bg-cream`}>
        Log in
      </Link>
      {/* On phones the hero's own button is right below; the header stays one line. */}
      <Link href="/signup" className={`${pill} bg-ink text-white hover:bg-brand max-sm:hidden`}>
        Create an account
      </Link>
    </div>
  );
}
