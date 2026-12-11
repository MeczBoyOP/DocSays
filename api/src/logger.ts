import { pino, type DestinationStream, type Logger } from 'pino';

export type { Logger };

/**
 * Structured JSON logs. Logs carry ids, counts and timings only: never document
 * text, questions, passwords or cookies (CLAUDE.md invariant 7). The redaction
 * list is a backstop in case an object with one of these keys is ever logged.
 */
export function createLogger(level: string, destination?: DestinationStream): Logger {
  const options = {
    level,
    base: undefined,
    redact: {
      paths: [
        'password',
        'passwordHash',
        'token',
        'cookie',
        'authorization',
        '*.password',
        '*.passwordHash',
        '*.token',
        '*.cookie',
        '*.authorization',
        'headers.cookie',
        'headers.authorization',
        'headers["set-cookie"]',
      ],
      censor: '[redacted]',
    },
  };
  // A destination is only passed by tests that read the log output back.
  return destination ? pino(options, destination) : pino(options);
}
