/** Where the visitor's light/dark choice is kept. Absent means "follow the system". */
export const THEME_STORAGE_KEY = "docsays-theme";

export type Theme = "light" | "dark";
export type ThemePreference = Theme | "system";

/** Calls back whenever the theme on <html> changes (for useSyncExternalStore). */
export function subscribeTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

export function currentTheme(): Theme {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function systemTheme(): Theme {
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function themePreference(): ThemePreference {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "light" || saved === "dark" ? saved : "system";
  } catch {
    return "system";
  }
}

export function setThemePreference(preference: ThemePreference): void {
  const theme = preference === "system" ? systemTheme() : preference;
  document.documentElement.classList.toggle("dark", theme === "dark");
  try {
    if (preference === "system") localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Private mode or storage disabled: the choice lasts for this page only.
  }
}

export function setTheme(theme: Theme): void {
  setThemePreference(theme);
}

/** How long the new theme takes to spread across the page. */
const SWITCH_MS = 900;

/**
 * Switches theme the way the Astrylx site does: the new theme spreads across the page as a
 * circle growing from the point that was clicked, sized to reach the farthest corner. It runs
 * inside a view transition, so the old and new pages are snapshots and only the circle moves.
 *
 * Plain switch where the browser has no view transitions or the visitor asks for reduced
 * motion. A keyboard press has no pointer position, so the circle grows from `origin`'s
 * fallback, the control's centre.
 */
export function setThemeAnimated(theme: Theme, origin: { x: number; y: number }): void {
  const root = document.documentElement;
  if (
    typeof document.startViewTransition !== "function" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    setTheme(theme);
    return;
  }
  const { x, y } = origin;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  root.dataset.themeTransition = "";
  const transition = document.startViewTransition(() => setTheme(theme));
  transition.ready
    .then(() =>
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: SWITCH_MS, easing: "cubic-bezier(0.65, 0, 0.35, 1)", pseudoElement: "::view-transition-new(root)" },
      ),
    )
    .catch(() => undefined);
  void transition.finished.finally(() => delete root.dataset.themeTransition);
}
