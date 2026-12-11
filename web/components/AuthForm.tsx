"use client";

import {
  loginInputSchema,
  PASSWORD_MIN_LENGTH,
  signupInputSchema,
  type AuthResponse,
  type LoginInput,
} from "@docsays/shared";
import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { api, ApiError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ThemeToggle } from "./ThemeToggle";
import { Button, Field, FullPageStatus, Notice, Spinner } from "./ui";
import { Wordmark } from "./Wordmark";

type Mode = "login" | "signup";
/** Both forms have the same two fields; only the password rule differs (see the schemas). */
type AuthFields = LoginInput;
const FIELDS = ["email", "password"] as const;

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

/** The same shared Zod schemas the API validates with, so browser and server agree. */
const RESOLVERS = {
  login: zodResolver(loginInputSchema),
  signup: zodResolver(signupInputSchema),
} as const;

/** Label icons: 24px grid, drawn with the current text colour. */
const MailIcon = (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <path d="m3.5 6.5 8.5 6.5 8.5-6.5" />
  </svg>
);
const LockIcon = (
  <svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
    <rect x="5" y="10.5" width="14" height="10" rx="2" />
    <path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3M12 14.5v2" />
  </svg>
);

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
 *
 * The form is react-hook-form with the shared Zod schemas as its resolver. It validates on
 * submit, then again as each field changes, so an error clears as soon as it is fixed.
 * Errors the server finds (a taken email, its own validation) land on the same fields.
 */
export function AuthForm({ mode, aside }: { mode: Mode; aside?: ReactNode }) {
  const copy = COPY[mode];
  const router = useRouter();
  const { session, setUser } = useSession();
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // Stays true after a successful submit, while the next page loads.
  const [leaving, setLeaving] = useState(false);
  const focusFirstInvalid = useRef(false);

  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting, submitCount },
  } = useForm<AuthFields>({
    resolver: RESOLVERS[mode],
    defaultValues: { email: "", password: "" },
    mode: "onSubmit",
    reValidateMode: "onChange",
    // Focus is moved below, once the error is rendered, so it is read out with the field.
    shouldFocusError: false,
  });

  // Someone already signed in has no business on this page.
  useEffect(() => {
    if (session.status === "signedIn") router.replace("/ask");
  }, [session.status, router]);

  // After a submit that found field errors, move focus to the first invalid input once the
  // errors are rendered, so the screen reader reads it with its aria-describedby error.
  // If it already has focus, blur it first: focusing it again would announce nothing.
  const emailError = errors.email?.message;
  const passwordError = errors.password?.message;
  useEffect(() => {
    if (!focusFirstInvalid.current) return;
    focusFirstInvalid.current = false;
    const id = emailError ? "email" : passwordError ? "password" : null;
    const target = id ? document.getElementById(id) : null;
    if (!target) return;
    if (document.activeElement === target) target.blur();
    target.focus();
  }, [emailError, passwordError, submitCount]);

  function showServerErrors(fieldErrors: Partial<Record<(typeof FIELDS)[number], string>>) {
    focusFirstInvalid.current = true;
    for (const field of FIELDS) {
      const message = fieldErrors[field];
      if (message) setError(field, { type: "server", message });
    }
  }

  const onValid = async (input: AuthFields) => {
    setFormError(null);
    try {
      const { user } = await api<AuthResponse>(copy.endpoint, { method: "POST", json: input });
      setLeaving(true);
      setUser(user);
      // A new account has nothing to ask about yet: uploading comes first. (The chat sends
      // a returning user with no documents to the upload page too.)
      router.replace(mode === "signup" ? "/documents" : "/ask");
    } catch (error) {
      if (error instanceof ApiError && error.code === "VALIDATION_ERROR") {
        const mapped: Partial<Record<(typeof FIELDS)[number], string>> = {};
        for (const issue of error.details) {
          const field = FIELDS.find((name) => name === issue.path);
          if (field && !mapped[field]) mapped[field] = issue.message;
        }
        showServerErrors(mapped);
        if (!mapped.email && !mapped.password) setFormError(error.message);
      } else if (error instanceof ApiError && error.code === "EMAIL_TAKEN") {
        showServerErrors({ email: "An account with this email already exists. Log in instead." });
      } else if (error instanceof ApiError) {
        setFormError(error.message);
      } else {
        setFormError("Something went wrong. Try again.");
      }
    }
  };

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    void handleSubmit(onValid, () => {
      setFormError(null);
      focusFirstInvalid.current = true;
    })(event);
  }
  const submitting = isSubmitting || leaving;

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

      {/* One column for everything on this side, so the logo, the heading, the fields and the
          note below all share the same left and right edges. */}
      <section className="mx-auto flex w-full max-w-sm flex-col">
        <div className="flex items-center justify-between py-4 lg:pt-0">
          <Wordmark href="/" />
          {/* Pulled out by its own padding, so the icon lines up with the fields' right edge. */}
          <ThemeToggle className="-mr-3" />
        </div>

        <div className="flex w-full flex-1 flex-col justify-center gap-8 py-8">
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
              {...register("email")}
              id="email"
              label="Email"
              icon={MailIcon}
              type="email"
              autoComplete="email"
              inputMode="email"
              required
              error={emailError}
            />
            <Field
              {...register("password")}
              id="password"
              label="Password"
              icon={LockIcon}
              type={showPassword ? "text" : "password"}
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              required
              hint={mode === "signup" ? `At least ${PASSWORD_MIN_LENGTH} characters.` : undefined}
              error={passwordError}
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

        <p className="flex items-center gap-2 py-4 text-xs text-muted lg:pb-0">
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
