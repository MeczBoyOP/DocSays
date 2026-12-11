import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, Ref } from "react";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger";
  busy?: boolean;
};

const BUTTON_LOOK = {
  // A fixed deep gradient: white text reads on it in both themes.
  primary:
    "bg-brand-gradient text-white shadow-[0_0.5rem_1.25rem_-0.75rem_rgb(4_120_87/0.7)] disabled:bg-none disabled:bg-cream disabled:text-muted disabled:shadow-none",
  secondary: "border border-line bg-paper text-ink hover:border-ink",
  danger: "bg-danger text-paper hover:opacity-90",
} as const;

export function Button({ variant = "primary", busy = false, disabled, className = "", children, ...rest }: ButtonProps) {
  const look = BUTTON_LOOK[variant];
  return (
    <button
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-pill px-6 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${look} ${className}`}
    >
      {busy ? <Spinner /> : null}
      {children}
    </button>
  );
}

export function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="inline-block size-4 animate-spin rounded-full border-2 border-current border-r-transparent"
    />
  );
}

type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  id: string;
  label: string;
  /** A small icon before the label, in the brand colour. */
  icon?: ReactNode;
  hint?: string;
  error?: string;
  ref?: Ref<HTMLInputElement>;
  /** A small control inside the input's right edge, such as "show password". */
  trailing?: ReactNode;
};

/**
 * A labelled input. The hint and error are tied to it with aria-describedby and an error
 * sets aria-invalid, so a screen reader reads them when the input gets focus. The error is
 * not a live region: a form that shows new errors must move focus to the first invalid
 * input itself, or nothing is announced.
 */
export function Field({ id, label, icon, hint, error, ref, trailing, ...rest }: FieldProps) {
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="flex items-center gap-2 text-sm font-medium text-ink">
        {icon ? <span className="text-brand">{icon}</span> : null}
        {label}
      </label>
      <div className="relative">
        <input
          {...rest}
          ref={ref}
          id={id}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`min-h-12 w-full rounded-input border bg-paper px-3.5 text-base text-ink transition-[border-color,box-shadow] placeholder:text-muted/70 focus-visible:border-brand focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-brand/15 ${
            trailing ? "pr-12" : ""
          } ${error ? "border-danger" : "border-line hover:border-muted"}`}
        />
        {trailing ? <div className="absolute inset-y-0 right-1 flex items-center">{trailing}</div> : null}
      </div>
      {hint ? (
        <p id={hintId} className="text-sm text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function Notice({ tone, children }: { tone: "error" | "info"; children: ReactNode }) {
  const look = tone === "error" ? "border-danger/40 bg-danger/5 text-danger" : "border-line bg-cream text-ink";
  return (
    <div role={tone === "error" ? "alert" : "status"} className={`rounded-input border px-3.5 py-3 text-sm ${look}`}>
      {children}
    </div>
  );
}

export function FullPageStatus({ children }: { children: ReactNode }) {
  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <div role="status" className="flex items-center gap-3 text-muted">
        {children}
      </div>
    </main>
  );
}
