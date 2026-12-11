import type { Metadata } from "next";
import { Settings } from "@/components/Settings";

/**
 * Rendered only once the browser has confirmed the session (AppShell shows a spinner until
 * then; the cookie is httpOnly), so prerendering never reaches this page and Next.js cannot
 * validate it for instant navigation. Moving between signed-in pages is instant anyway:
 * the shell stays mounted. See DECISIONS D49.
 */
export const instant = false;

export const metadata: Metadata = { title: "Settings" };

export default function SettingsPage() {
  return <Settings />;
}
