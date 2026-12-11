"use client";

import {
  loginInputSchema,
  PASSWORD_MIN_LENGTH,
  signupInputSchema,
  type AuthResponse,
} from "@docsays/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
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

const PROMISES = [
  { title: "Every answer shows its source", body: "Each sentence links to the page and the exact words it came from." },
  { title: "No source, no answer", body: "If your documents do not say it, you are told so instead of given a guess." },
  { title: "Private to you", body: "Your documents and anything taken from them are visible to your account only." },
];

function fieldErrorsFrom(issues: { path: string; message: string }[]): FieldErrors {
  const result: FieldErrors = {};
  for (const issue of issues) {
    if (issue.path === "email" && !result.email) result.email = issue.message;
    if (issue.path === "password" && !result.password) result.password = issue.message;
  }
  return result;
}

export function AuthForm({ mode }: { mode: Mode }) {
  const copy = COPY[mode];
  const router = useRouter();
  const { session, setUser } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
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
      router.replace("/ask");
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
    <main className="mx-auto grid w-full max-w-7xl flex-1 items-stretch gap-6 px-5 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:p-6 lg:grid-cols-2 lg:gap-10 lg:p-10">
      {/* On phones the screen is the form alone, like an app's sign-in screen. */}
      <section className="bg-desk flex flex-col justify-between gap-10 rounded-panel p-8 ring-1 ring-brand/10 max-lg:hidden lg:p-12">
        <p className="font-display text-3xl font-semibold leading-tight tracking-tight text-ink sm:text-4xl">
          Answers from your documents, with the proof attached.
        </p>
        <ul className="flex flex-col gap-5">
          {PROMISES.map((promise) => (
            <li key={promise.title} className="relative pt-4">
              <span aria-hidden="true" className="bg-brand-gradient absolute inset-x-0 top-0 h-0.5 rounded-pill" />
              <p className="font-display text-base font-semibold text-ink">{promise.title}</p>
              <p className="mt-1 text-sm leading-relaxed text-muted">{promise.body}</p>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col justify-center">
        <div className="mx-auto flex w-full max-w-sm flex-col gap-8 py-6">
          <div className="flex items-center justify-between">
            <Wordmark href="/" />
            <ThemeToggle />
          </div>
          <div className="flex flex-col gap-2">
            <h1 className="font-display text-3xl font-semibold tracking-tight text-ink">{copy.title}</h1>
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
              type="password"
              name="password"
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              hint={mode === "signup" ? `At least ${PASSWORD_MIN_LENGTH} characters.` : undefined}
              error={fieldErrors.password}
            />
            <Button type="submit" busy={submitting} className="mt-1 w-full">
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
      </section>
    </main>
  );
}
