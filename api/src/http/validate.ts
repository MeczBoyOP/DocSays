import type { Request } from 'express';
import { z } from 'zod';
import { errors, zodIssues } from '../errors.js';

/** A malformed id is simply not found: we never say whether an id exists. */
export function idParam(req: Request, name: string): string {
  const result = z.uuid().safeParse(req.params[name]);
  if (!result.success) throw errors.notFound();
  return result.data.toLowerCase();
}

/**
 * Validates untrusted input against a schema. Every request body, query and param
 * goes through this; handlers only ever see the parsed result.
 */
export function parse<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const result = schema.safeParse(input);
  if (!result.success) throw errors.validation(zodIssues(result.error));
  return result.data;
}
