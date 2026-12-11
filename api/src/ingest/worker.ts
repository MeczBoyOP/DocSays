/**
 * Runs ingestion jobs in the API process, one at a time by default (the machine's CPU is
 * shared with the web server and the local embedding model). Parsing of the file itself
 * happens in a sandboxed child process (see parser.ts). Jobs live in the database, so a
 * crash or restart loses nothing: an expired lease makes the job claimable again, and the
 * claim count stops a job that keeps crashing (see MAX_ATTEMPTS).
 */
import { ingestQueue, type ClaimedJob } from '../db/index.js';
import type { Logger } from '../logger.js';
import { processVersion, type PipelineDeps } from './pipeline.js';

const LEASE_SECONDS = 600;
const POLL_MS = 3000;

export class IngestWorker {
  #running = false;
  #active = 0;
  #wake: (() => void) | null = null;
  #loops: Promise<void>[] = [];

  constructor(
    private readonly deps: Omit<PipelineDeps, 'signal'>,
    private readonly options: { concurrency: number; logger: Logger; heartbeatMs?: number },
  ) {}

  /** Claims and processes one job. Returns false when there was nothing to do. */
  async runOnce(): Promise<boolean> {
    const job = await ingestQueue.claim(LEASE_SECONDS);
    if (!job) return false;
    this.#active += 1;
    const lost = new AbortController();
    const heartbeat = this.#heartbeat(job, lost);
    try {
      const outcome = await processVersion({ ...this.deps, signal: lost.signal }, job);
      if (outcome === 'retry') await ingestQueue.retryLater(job, 30 * job.attempts);
      else await ingestQueue.complete(job);
    } catch (err) {
      // The lease will expire and the job will be tried again (up to MAX_ATTEMPTS claims).
      this.options.logger.error({ versionId: job.versionId, err: (err as Error).name }, 'ingest job crashed');
    } finally {
      clearInterval(heartbeat);
      this.#active -= 1;
    }
    return true;
  }

  /**
   * Keeps the lease alive while the job runs. When the lease is gone (the document was
   * deleted, the version re-queued, or another worker took over after an expiry), aborts
   * the job: a model call in flight is cancelled and nothing more is written.
   */
  #heartbeat(job: ClaimedJob, lost: AbortController): NodeJS.Timeout {
    const timer = setInterval(() => {
      ingestQueue.extend(job, LEASE_SECONDS).then(
        (held) => {
          if (!held) lost.abort();
        },
        () => undefined, // a failed heartbeat is retried on the next tick
      );
    }, this.options.heartbeatMs ?? 10_000);
    timer.unref();
    return timer;
  }

  /** Processes jobs until the queue has nothing due. For tests and scripts. */
  async drain(): Promise<number> {
    let count = 0;
    while (await this.runOnce()) count += 1;
    return count;
  }

  start(): void {
    if (this.#running) return;
    this.#running = true;
    for (let i = 0; i < this.options.concurrency; i += 1) this.#loops.push(this.#loop());
  }

  /** New work was queued: look now instead of at the next poll. */
  wake(): void {
    this.#wake?.();
  }

  async stop(): Promise<void> {
    this.#running = false;
    this.#wake?.();
    await Promise.allSettled(this.#loops);
    this.#loops = [];
  }

  async #loop(): Promise<void> {
    while (this.#running) {
      let worked = false;
      try {
        worked = await this.runOnce();
      } catch (err) {
        this.options.logger.error({ err: (err as Error).name }, 'ingest poll failed');
      }
      if (worked || !this.#running) continue;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, POLL_MS);
        this.#wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.#wake = null;
    }
  }
}
