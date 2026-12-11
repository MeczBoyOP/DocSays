import type { ApiErrorBody, ErrorCode, FieldIssue } from "@docsays/shared";

/** A failed API call, carrying the server's standard error shape. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | "NETWORK",
    message: string,
    readonly details: FieldIssue[] = [],
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

function isErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== "object" || value === null || !("error" in value)) return false;
  const error = (value as { error: unknown }).error;
  return typeof error === "object" && error !== null && "code" in error && "message" in error;
}

interface RequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  json?: unknown;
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
      body: options.json === undefined ? undefined : JSON.stringify(options.json),
      signal: options.signal,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError") throw cause;
    throw new ApiError(0, "NETWORK", "Could not reach the server. Check your connection and try again.");
  }

  if (response.status === 204) return undefined as T;

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }

  if (!response.ok) {
    if (isErrorBody(body)) {
      const { code, message, details, requestId } = body.error;
      throw new ApiError(response.status, code, message, details ?? [], requestId);
    }
    // No standard error body: the backend itself was unreachable behind the proxy.
    throw new ApiError(response.status, "NETWORK", "The server is not responding. Try again in a moment.");
  }
  return body as T;
}
