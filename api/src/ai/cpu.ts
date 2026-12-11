/**
 * Local models (embedder, reranker) share one CPU with the web server. Their work runs
 * through this single queue, one model call at a time, so neither starves the other.
 */
let tail: Promise<unknown> = Promise.resolve();

export function onCpu<T>(work: () => Promise<T>): Promise<T> {
  const run = tail.then(work);
  tail = run.catch(() => undefined);
  return run;
}
