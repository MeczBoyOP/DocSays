/**
 * Parsing in a child process (see parser.ts for why).
 *
 * Each PDF session or Word parse gets its own child. The child has a V8 heap limit and
 * every request must be answered within the time limit, or the child is killed. A child
 * that dies or is killed turns into an IngestError with a plain reason, so the version
 * fails cleanly and the API keeps serving everyone else.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Parser, PdfSession } from './parser.js';
import type { PdfPageResult } from './pdf.js';
import { IngestError, type Block } from './types.js';

export type ChildRequest =
  | { id: number; op: 'pdfPageCount' | 'openPdf' | 'parseDocx'; bytes: Uint8Array }
  | { id: number; op: 'readPage' | 'renderPage'; page: number };

export type ChildReply =
  | { id: number; ok: true; value: unknown }
  | { id: number; ok: false; ingest: boolean; message: string };

type RequestBody = ChildRequest extends infer R ? (R extends ChildRequest ? Omit<R, 'id'> : never) : never;

const TOO_HEAVY = 'This file could not be read safely: it needs too much memory or time to process.';

/** Where the child's code is, and how Node must be started to run it. */
function childEntry(): { path: string; execArgv: string[] } {
  const here = import.meta.url;
  if (here.endsWith('.ts')) {
    // Running from TypeScript source (development, tests): load it through tsx.
    const tsx = createRequire(here).resolve('tsx');
    return { path: fileURLToPath(new URL('./parse-child.ts', here)), execArgv: ['--import', pathToFileURL(tsx).href] };
  }
  // Built: tsup emits dist/parse-child.js next to the server bundle.
  return { path: fileURLToPath(new URL('./parse-child.js', here)), execArgv: [] };
}

class Child {
  readonly #process: ChildProcess;
  #nextId = 1;
  #pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }>();
  #dead: Error | null = null;

  constructor(private readonly options: { timeoutMs: number; memoryMb: number }) {
    const entry = childEntry();
    this.#process = fork(entry.path, [], {
      execArgv: [...entry.execArgv, `--max-old-space-size=${options.memoryMb}`],
      // Buffers cross as bytes, not JSON. No stdout/stderr: nothing from a document is printed.
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      // No inherited environment: the child never sees database URLs or API keys.
      env: { NODE_ENV: process.env.NODE_ENV ?? 'production', SystemRoot: process.env.SystemRoot ?? '' },
    });
    this.#process.on('message', (reply: ChildReply) => {
      const waiting = this.#pending.get(reply.id);
      if (!waiting) return;
      this.#pending.delete(reply.id);
      clearTimeout(waiting.timer);
      if (reply.ok) waiting.resolve(reply.value);
      // A non-IngestError inside the child is a bug or an odd file: report the type only.
      else waiting.reject(reply.ingest ? new IngestError(reply.message) : new Error(`Parser failed (${reply.message}).`));
    });
    this.#process.on('error', (err) => this.#fail(new Error(`Parser process error (${err.name}).`)));
    this.#process.on('exit', () => this.#fail(new IngestError(TOO_HEAVY)));
  }

  call<T>(body: RequestBody): Promise<T> {
    if (this.#dead) return Promise.reject(this.#dead);
    const id = this.#nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#fail(new IngestError(TOO_HEAVY));
        this.kill();
      }, this.options.timeoutMs);
      this.#pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
      this.#process.send({ ...body, id } as ChildRequest, (err) => {
        if (err) this.#fail(new Error('Could not reach the parser process.'));
      });
    });
  }

  kill(): void {
    if (this.#process.exitCode === null && this.#process.signalCode === null) this.#process.kill();
  }

  #fail(err: Error): void {
    this.#dead ??= err;
    for (const [id, waiting] of this.#pending) {
      clearTimeout(waiting.timer);
      waiting.reject(this.#dead);
      this.#pending.delete(id);
    }
  }
}

const toBuffer = (value: unknown): Buffer => {
  const bytes = value as Uint8Array;
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
};

export class ProcessParser implements Parser {
  constructor(private readonly options: { timeoutMs: number; memoryMb: number }) {}

  async #once<T>(body: RequestBody): Promise<T> {
    const child = new Child(this.options);
    try {
      return await child.call<T>(body);
    } finally {
      child.kill();
    }
  }

  pdfPageCount(bytes: Buffer): Promise<number> {
    return this.#once<number>({ op: 'pdfPageCount', bytes });
  }

  parseDocx(bytes: Buffer): Promise<Block[]> {
    return this.#once<Block[]>({ op: 'parseDocx', bytes });
  }

  async openPdf(bytes: Buffer): Promise<PdfSession> {
    const child = new Child(this.options);
    let pageCount: number;
    try {
      pageCount = await child.call<number>({ op: 'openPdf', bytes });
    } catch (err) {
      child.kill();
      throw err;
    }
    return {
      pageCount,
      readPage: (page) => child.call<PdfPageResult>({ op: 'readPage', page }),
      renderPage: async (page) => toBuffer(await child.call<Uint8Array>({ op: 'renderPage', page })),
      close: async () => child.kill(),
    };
  }
}
