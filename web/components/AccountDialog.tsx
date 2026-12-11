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
    <div className="flex flex-col gap-2">
      <p id="appearance-label" className="text-sm font-semibold">
        Appearance
      </p>
      <div role="radiogroup" aria-labelledby="appearance-label" className="grid grid-cols-3 gap-1 rounded-pill bg-cream p-1">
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
    </div>
  );
}

/**
 * The account, opened from the avatar in the top bar or the email at the foot of the
 * sidebar: who is signed in, the theme, logging out, and deleting the account with
 * everything in it (password required).
 */
export function AccountDialog({ open, onClose, email }: { open: boolean; onClose: () => void; email: string }) {
  const { signedOut, logout } = useSession();
  const [step, setStep] = useState<"account" | "delete">("account");
  const [loggingOut, setLoggingOut] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  function close() {
    if (deleting || loggingOut) return;
    onClose();
    setStep("account");
    setPassword("");
    setError(null);
  }

  async function onLogout() {
    setLoggingOut(true);
    setError(null);
    try {
      await logout();
    } catch {
      setError("Could not log out. Try again.");
      setLoggingOut(false);
    }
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

  if (step === "delete") {
    return (
      <Dialog open={open} title="Delete your account?" onClose={close}>
        <form onSubmit={onDelete} className="flex flex-col gap-4" noValidate>
          <p className="text-sm text-muted">
            Deletes your account and everything in it, for good: every document and version, the stored files,
            everything indexed from them, and all your chats. Nothing is kept. Enter your password to confirm.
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
            <Button
              type="button"
              variant="secondary"
              disabled={deleting}
              onClick={() => {
                setStep("account");
                setPassword("");
                setError(null);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" variant="danger" busy={deleting}>
              {deleting ? "Deleting everything" : "Delete everything"}
            </Button>
          </div>
        </form>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} title="Your account" onClose={close}>
      <p className="text-sm break-all text-muted">
        Signed in as <strong className="text-ink">{email}</strong>.
      </p>
      <AppearancePicker />
      {error ? <p className="text-sm text-danger">{error}</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
        <Button variant="danger" onClick={() => setStep("delete")}>
          Delete account
        </Button>
        <div className="flex gap-2">
          <Button variant="secondary" disabled={loggingOut} onClick={close}>
            Close
          </Button>
          <Button variant="secondary" busy={loggingOut} onClick={() => void onLogout()}>
            Log out
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
