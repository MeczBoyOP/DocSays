"use client";

import { useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { api, ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { setThemePreference, subscribeTheme, themePreference, type ThemePreference } from "@/lib/theme";
import { Dialog } from "./Dialog";
import { Button, Field } from "./ui";

const APPEARANCE: { value: ThemePreference; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "Match system" },
];

/** Light, dark, or whatever the device uses. Kept in this browser only. */
function AppearancePicker() {
  // Follows the header toggle too: both change the class on <html>.
  const preference = useSyncExternalStore<ThemePreference>(subscribeTheme, themePreference, () => "system");
  return (
    <section aria-labelledby="appearance-heading" className="flex flex-col gap-3 rounded-card border border-line p-6">
      <h2 id="appearance-heading" className="font-display text-lg font-semibold">
        Appearance
      </h2>
      <div role="radiogroup" aria-labelledby="appearance-heading" className="grid grid-cols-3 gap-1 rounded-pill bg-cream p-1">
        {APPEARANCE.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={preference === option.value}
            onClick={() => setThemePreference(option.value)}
            className={`min-h-11 rounded-pill px-2 text-sm font-semibold transition-colors ${
              preference === option.value ? "bg-paper text-ink shadow-sm" : "text-muted hover:text-ink"
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </section>
  );
}

export function Settings() {
  const { session, signedOut, logout } = useSession();
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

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
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  function close() {
    if (deleting) return;
    setOpen(false);
    setPassword("");
    setError(null);
  }

  async function onDelete(event: FormEvent) {
    event.preventDefault();
    if (deleting) return;
    if (!password) {
      setError("Enter your password to confirm.");
      passwordRef.current?.focus();
      return;
    }
    setDeleting(true);
    setError(null);
    try {
      await api<void>("/auth/delete-account", { method: "POST", json: { password } });
      // The app frame sends signed-out visitors to the login page, which shows this.
      signedOut("Your account and everything in it have been deleted.");
    } catch (failure) {
      setDeleting(false);
      if (failure instanceof ApiError && failure.code === "INVALID_CREDENTIALS") {
        setError("That password is not correct.");
        passwordRef.current?.focus();
      } else {
        setError(failure instanceof ApiError ? failure.message : "Could not delete the account. Try again.");
      }
    }
  }

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">Settings</h1>

      <section aria-labelledby="account-heading" className="flex flex-col items-start gap-3 rounded-card border border-line p-6">
        <h2 id="account-heading" className="font-display text-lg font-semibold">
          Account
        </h2>
        <p className="text-sm break-all text-muted">
          Signed in as <strong className="text-ink">{session.user?.email}</strong>.
        </p>
        <Button variant="secondary" busy={loggingOut} onClick={() => void onLogout()}>
          Log out
        </Button>
        {logoutError ? <p className="text-sm text-danger">{logoutError}</p> : null}
      </section>

      <AppearancePicker />

      <section aria-labelledby="delete-heading" className="flex flex-col items-start gap-3 rounded-card border border-danger/30 p-6">
        <h2 id="delete-heading" className="font-display text-lg font-semibold text-danger">
          Delete account
        </h2>
        <p className="text-sm text-muted">
          Deletes your account and everything in it, for good: every document and version, the stored files, everything
          indexed from them, and all your chats. Nothing is kept. This cannot be undone.
        </p>
        <Button variant="danger" onClick={() => setOpen(true)}>
          Delete my account
        </Button>
      </section>

      <Dialog open={open} title="Delete your account?" onClose={close}>
        <form onSubmit={onDelete} className="flex flex-col gap-4" noValidate>
          <p className="text-sm text-muted">
            Everything will be deleted at once: documents, files, chats and the account itself. Enter your password to
            confirm.
          </p>
          <Field
            ref={passwordRef}
            id="delete-password"
            label="Password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            error={error ?? undefined}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={deleting} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" busy={deleting}>
              {deleting ? "Deleting everything" : "Delete everything"}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
