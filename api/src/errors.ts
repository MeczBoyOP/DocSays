import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import type { ApiErrorBody, ErrorCode, FieldIssue } from '@docsays/shared';
import { z } from 'zod';
import type { Logger } from './logger.js';

/** An error that is safe to show to the client as-is. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: FieldIssue[],
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const errors = {
  unauthorized: () => new AppError(401, 'UNAUTHORIZED', 'Sign in to continue.'),
  invalidCredentials: () => new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.'),
  forbiddenOrigin: () => new AppError(403, 'FORBIDDEN_ORIGIN', 'This request came from an origin that is not allowed.'),
  // Also used when a resource belongs to someone else: we never confirm it exists.
  notFound: () => new AppError(404, 'NOT_FOUND', 'Not found.'),
  emailTaken: () => new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists.'),
  rateLimited: () => new AppError(429, 'RATE_LIMITED', 'Too many requests. Wait a moment and try again.'),
  validation: (details: FieldIssue[]) =>
    new AppError(400, 'VALIDATION_ERROR', 'Some of the information sent is not valid.', details),
};

export function zodIssues(error: z.ZodError): FieldIssue[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}

function requestIdOf(res: Response): string {
  const id: unknown = res.locals.requestId;
  return typeof id === 'string' ? id : 'unknown';
}

function send(res: Response, error: AppError): void {
  const body: ApiErrorBody = {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
      requestId: requestIdOf(res),
    },
  };
  res.status(error.status).json(body);
}

/** body-parser failures arrive as plain errors tagged with a `type`. */
function fromBodyParser(err: unknown): AppError | null {
  if (typeof err !== 'object' || err === null || !('type' in err)) return null;
  switch ((err as { type: unknown }).type) {
    case 'entity.parse.failed':
      return new AppError(400, 'INVALID_JSON', 'The request body is not valid JSON.');
    case 'entity.too.large':
      return new AppError(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.');
    case 'charset.unsupported':
    case 'encoding.unsupported':
      return new AppError(400, 'INVALID_JSON', 'The request body encoding is not supported.');
    default:
      return null;
  }
}

/**
 * Errors that request-reading code marks as the client's fault (for example a body that
 * says gzip but is not) carry a 4xx `status` but no known `type`. They are bad requests,
 * not server failures.
 */
function fromClientStatus(err: unknown): AppError | null {
  const status = (err as { status?: unknown; statusCode?: unknown } | null)?.status ?? (err as { statusCode?: unknown } | null)?.statusCode;
  if (typeof status !== 'number' || status < 400 || status > 499) return null;
  if (status === 413) return new AppError(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.');
  return new AppError(400, 'VALIDATION_ERROR', 'The request could not be read.');
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(errors.notFound());
};

export function errorHandler(logger: Logger): ErrorRequestHandler {
  // Express identifies error handlers by their four parameters.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return (err, req, res, _next) => {
    if (res.headersSent) {
      // A response is already on the wire (e.g. a stream): nothing safe to add.
      logger.error({ requestId: requestIdOf(res), err: describe(err) }, 'error after headers sent');
      res.end();
      return;
    }

    let appError: AppError;
    if (err instanceof AppError) {
      appError = err;
    } else if (err instanceof z.ZodError) {
      appError = errors.validation(zodIssues(err));
    } else {
      appError = fromBodyParser(err) ?? fromClientStatus(err) ?? new AppError(500, 'INTERNAL', 'Something went wrong on our side.');
    }

    if (appError.status >= 500) {
      logger.error(
        { requestId: requestIdOf(res), method: req.method, path: req.path, err: describe(err) },
        'unhandled error',
      );
    }
    send(res, appError);
  };
}

/** Error details for logs only. Never sent to the client. */
function describe(err: unknown): { name: string; message: string; stack?: string } {
  if (err instanceof Error) return { name: err.name, message: err.message, stack: err.stack };
  return { name: 'NonError', message: String(err) };
}
