"use client";

import {
  loginInputSchema,
  PASSWORD_MIN_LENGTH,
  signupInputSchema,
  type AuthResponse,
} from "@docsays/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ThemeToggle } from "./ThemeToggle";
import { Button, Field, FullPageStatus, Notice, Spinner } from "./ui";
import { Wordmark } from "./Wordmark";

type Mode = "login" | "signup";
type FieldErrors = { email?: string; password?: string };

const COPY = {
  login: {
    title: "Welcome back",
    lead: "Log in to ask questions of your documents.",
    submit: "Log in",
    busy: "Logging in",
    switchText: "New here?",
    switchLink: "Create an account",
    switchHref: "/signup",
    endpoint: "/auth/login",
  },
  signup: {
    title: "Create your account",
    lead: "Upload your documents and get answers you can check.",
    submit: "Create account",
    busy: "Creating account",
    switchText: "Already have an account?",
    switchLink: "Log in",
    switchHref: "/login",
    endpoint: "/auth/signup",
  },
} as const;

function fieldErrorsFrom(issues: { path: string; message: string }[]): FieldErrors {
  const result: FieldErrors = {};
  for (const issue of issues) {
    if (issue.path === "email" && !result.email) result.email = issue.message;
    if (issue.path === "password" && !result.password) result.password = issue.message;
  }
  return result;
}

function EyeIcon({ open }: { open: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path strokeLinecap="round" strokeLinejoin="round" d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
      {open ? null : <path strokeLinecap="round" d="M4 4l16 16" />}
    </svg>
  );
}

/**
 * The sign-in and sign-up screen. On wide screens `aside` (a server-rendered picture) fills
 * the left half; on phones the screen is the form alone, like an app's sign-in screen.
 */
export function AuthForm({ mode, aside }: { mode: Mode; aside?: ReactNode }) {
  const copy = COPY[mode];
  const router = useRouter();
  const { session, setUser } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const emailInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const focusFirstInvalid = useRef(false);

  // Someone already signed in has no business on this page.
  useEffect(() => {
    if (session.status === "signedIn") router.replace("/ask");
  }, [session.status, router]);

  // After a submit that found field errors, move focus to the first invalid input once the
  // errors are rendered, so the screen reader reads it with its aria-describedby error.
  // If it already has focus, blur it first: focusing it again would announce nothing.
  useEffect(() => {
    if (!focusFirstInvalid.current) return;
    focusFirstInvalid.current = false;
    const target = fieldErrors.email ? emailInput.current : fieldErrors.password ? passwordInput.current : null;
    if (!target) return;
    if (document.activeElement === target) target.blur();
    target.focus();
  }, [fieldErrors]);

  function showFieldErrors(errors: FieldErrors) {
    focusFirstInvalid.current = true;
    setFieldErrors(errors);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setFormError(null);

    const schema = mode === "signup" ? signupInputSchema : loginInputSchema;
    const parsed = schema.safeParse({ email, password });
    if (!parsed.success) {
      showFieldErrors(
        fieldErrorsFrom(parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }))),
      );
      return;
    }
    setFieldErrors({});
    setSubmitting(true);
    try {
      const { user } = await api<AuthResponse>(copy.endpoint, { method: "POST", json: parsed.data });
      setUser(user);
      // A new account has nothing to ask about yet: uploading comes first. (The chat sends
      // a returning user with no documents to the upload page too.)
      router.replace(mode === "signup" ? "/documents" : "/ask");
    } catch (error) {
      if (error instanceof ApiError && error.code === "VALIDATION_ERROR") {
        const mapped = fieldErrorsFrom(error.details);
        showFieldErrors(mapped);
        if (!mapped.email && !mapped.password) setFormError(error.message);
      } else if (error instanceof ApiError && error.code === "EMAIL_TAKEN") {
        showFieldErrors({ email: "An account with this email already exists. Log in instead." });
      } else if (error instanceof ApiError) {
        setFormError(error.message);
      } else {
        setFormError("Something went wrong. Try again.");
      }
      setSubmitting(false);
    }
  }

  if (session.status === "loading" || session.status === "signedIn") {
    return (
      <FullPageStatus>
        <Spinner />
        <span>Loading</span>
      </FullPageStatus>
    );
  }

  return (
    <main className="relative isolate mx-auto grid w-full max-w-7xl flex-1 items-stretch gap-6 px-5 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:p-6 lg:grid-cols-2 lg:gap-10 lg:p-10">
      <div aria-hidden="true" className="hero-glow pointer-events-none absolute inset-0 -z-10 lg:hidden" />
      {aside}

      <section className="flex flex-col">
        <div className="flex items-center justify-between py-4 lg:px-2 lg:pt-0">
          <Wordmark href="/" />
          <ThemeToggle />
        </div>

        <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-8 py-8">
          <div className="flex flex-col gap-2">
            <h1 className="font-display text-[clamp(1.9rem,2.6vw,2.4rem)] font-semibold leading-tight tracking-tight text-ink">
              {copy.title}
            </h1>
            <p className="text-muted">{copy.lead}</p>
          </div>

          <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
            {session.status === "signedOut" && session.notice && !formError ? (
              <Notice tone="info">{session.notice}</Notice>
            ) : null}
            {formError ? <Notice tone="error">{formError}</Notice> : null}
            <Field
              ref={emailInput}
              id="email"
              label="Email"
              type="email"
              name="email"
              autoComplete="email"
              inputMode="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              error={fieldErrors.email}
            />
            <Field
              ref={passwordInput}
              id="password"
              label="Password"
              type={showPassword ? "text" : "password"}
              name="password"
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              hint={mode === "signup" ? `At least ${PASSWORD_MIN_LENGTH} characters.` : undefined}
              error={fieldErrors.password}
              trailing={
                <button
                  type="button"
                  aria-label="Show password"
                  aria-pressed={showPassword}
                  aria-controls="password"
                  onClick={() => setShowPassword((shown) => !shown)}
                  className="inline-flex size-10 items-center justify-center rounded-full text-muted transition-colors hover:bg-cream hover:text-ink"
                >
                  <EyeIcon open={!showPassword} />
                </button>
              }
            />
            <Button type="submit" busy={submitting} className="mt-1 min-h-12 w-full">
              {submitting ? copy.busy : copy.submit}
            </Button>
          </form>

          <p className="text-sm text-muted">
            {copy.switchText}{" "}
            <Link href={copy.switchHref} className="font-semibold text-brand underline-offset-4 hover:underline">
              {copy.switchLink}
            </Link>
          </p>
        </div>

        <p className="flex items-center gap-2 py-4 text-xs text-muted lg:px-2 lg:pb-0">
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8">
            <rect x="5" y="10.5" width="14" height="10" rx="2" />
            <path strokeLinecap="round" d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3" />
          </svg>
          Free to use. Your documents are visible to your account only.
        </p>
      </section>
    </main>
  );
}
