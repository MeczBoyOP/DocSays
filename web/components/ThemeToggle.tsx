"use client";

import { useSyncExternalStore, type MouseEvent } from "react";
import { currentTheme, setThemeAnimated, subscribeTheme, type Theme } from "@/lib/theme";

/**
 * Switches between the light and dark theme. The new theme spreads from the button as a
 * growing circle (see setThemeAnimated), and the moon and sun turn as they swap. Both icons
 * are rendered and CSS shows the one for the current theme, so the server-rendered page
 * never disagrees with the browser.
 */
export function ThemeToggle({ className = "" }: { className?: string }) {
  const theme = useSyncExternalStore<Theme | null>(subscribeTheme, currentTheme, () => null);

  function toggle(event: MouseEvent<HTMLButtonElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    // A keyboard press reports no pointer position: grow from the button's centre instead.
    const origin =
      event.clientX || event.clientY
        ? { x: event.clientX, y: event.clientY }
        : { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    setThemeAnimated(currentTheme() === "dark" ? "light" : "dark", origin);
  }

  const icon = "absolute inset-0 m-auto size-5 transition-[rotate,scale,opacity] duration-500 ease-[cubic-bezier(0.34,1.56,0.64,1)]";
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Dark theme"
      aria-pressed={theme === null ? undefined : theme === "dark"}
      title="Switch between light and dark"
      className={`relative inline-flex size-11 shrink-0 items-center justify-center rounded-pill text-ink transition-colors hover:bg-cream ${className}`}
    >
      {/* Moon in light mode (what a click gives), sun in dark mode. */}
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={`${icon} rotate-0 scale-100 opacity-100 dark:-rotate-90 dark:scale-50 dark:opacity-0`}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      >
        <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" strokeLinejoin="round" />
      </svg>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className={`${icon} rotate-90 scale-50 opacity-0 dark:rotate-0 dark:scale-100 dark:opacity-100`}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      >
        <circle cx="12" cy="12" r="4" />
        <path
          d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
}
