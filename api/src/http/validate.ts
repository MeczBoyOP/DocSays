import type { z } from 'zod';
import { errors, zodIssues } from '../errors.js';

/**
 * Validates untrusted input against a schema. Every request body, query and param
 * goes through this; handlers only ever see the parsed result.
 */
export function parse<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const result = schema.safeParse(input);
  if (!result.success) throw errors.validation(zodIssues(result.error));
  return result.data;
}
