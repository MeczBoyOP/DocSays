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
