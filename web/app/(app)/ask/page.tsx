import type { Metadata } from "next";
import { Suspense } from "react";
import { ChatWorkspace } from "@/components/chat/ChatWorkspace";

/**
 * Rendered only once the browser has confirmed the session (AppShell shows a spinner until
 * then; the cookie is httpOnly), so prerendering never reaches this page and Next.js cannot
 * validate it for instant navigation. Moving between signed-in pages is instant anyway:
 * the shell stays mounted. See DECISIONS D49.
 */
export const instant = false;

export const metadata: Metadata = { title: "Ask" };

export default function AskPage() {
  // ChatWorkspace reads the address (?chat=, ?ask=) with useSearchParams, which needs a
  // Suspense boundary.
  return (
    <Suspense>
      <ChatWorkspace />
    </Suspense>
  );
}
