import type { ApiErrorBody, ErrorCode, FieldIssue, NameConflictDetails } from "@docsays/shared";

/** A failed API call, carrying the server's standard error shape. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | "NETWORK",
    message: string,
    readonly details: FieldIssue[] = [],
    readonly requestId?: string,
    /** Present on NAME_CONFLICT: the existing document with the same name. */
    readonly conflict?: NameConflictDetails,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const sessionExpiredListeners = new Set<() => void>();

/**
 * Subscribes to "the server no longer accepts this session" (401 UNAUTHORIZED from any
 * call). Returns the unsubscribe function. The session provider uses it to switch to
 * signed out, which sends the user back to the login page.
 */
export function onSessionExpired(listener: () => void): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

/**
 * Tells the listeners when an error means the session is gone. Only UNAUTHORIZED counts:
 * a 401 INVALID_CREDENTIALS is a wrong password on the login form, not an expiry.
 */
export function reportIfSessionExpired(error: ApiError): void {
  if (error.status !== 401 || error.code !== "UNAUTHORIZED") return;
  for (const listener of sessionExpiredListeners) listener();
}

function isErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== "object" || value === null || !("error" in value)) return false;
  const error = (value as { error: unknown }).error;
  return typeof error === "object" && error !== null && "code" in error && "message" in error;
}

/** Turns a failed response into an ApiError (and reports an expired session). */
export async function errorFromResponse(response: Response): Promise<ApiError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  if (isErrorBody(body)) {
    const { code, message, details, requestId } = body.error;
    const issues = Array.isArray(details) ? details : [];
    const conflict = details && !Array.isArray(details) ? details : undefined;
    const error = new ApiError(response.status, code, message, issues, requestId, conflict);
    reportIfSessionExpired(error);
    return error;
  }
  // No standard error body: the backend itself was unreachable behind the proxy.
  return new ApiError(response.status, "NETWORK", "The server is not responding. Try again in a moment.");
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  json?: unknown;
  /** Multipart body (file uploads). The browser sets the Content-Type boundary itself. */
  form?: FormData;
  signal?: AbortSignal;
}

/**
 * Calls the API through the same origin (/api is proxied to the backend), so the
 * httpOnly session cookie is sent automatically and never touched by script.
 */
export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method: options.method ?? "GET",
      credentials: "same-origin",
      headers: options.json === undefined ? undefined : { "Content-Type": "application/json" },
      body: options.form ?? (options.json === undefined ? undefined : JSON.stringify(options.json)),
      signal: options.signal,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError(0, "NETWORK", "Could not reach the server. Check your connection and try again.");
  }

  if (!response.ok) throw await errorFromResponse(response);
  if (response.status === 204) return undefined as T;
  try {
    return (await response.json()) as T;
  } catch {
    return undefined as T;
  }
}
