/**
 * A background tick that never overlaps itself (review 29.11): a call while
 * the previous run is still going is skipped and resolves to undefined. The
 * flag is cleared even when the run throws. Used by the worker's loops.
 */
export function singleFlight<T>(fn: () => Promise<T>): () => Promise<T | undefined> {
  let running = false;
  return async () => {
    if (running) return undefined;
    running = true;
    try {
      return await fn();
    } finally {
      running = false;
    }
  };
}
