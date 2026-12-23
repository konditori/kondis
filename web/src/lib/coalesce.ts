/**
 * Joins bursts of requests for the same work: one run at a time, at least `intervalMs` between two starts, and any
 * number of calls in the meantime become a single later run.
 */
export function coalesce(run: () => Promise<unknown>, intervalMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let startedAt = Number.NEGATIVE_INFINITY;
  let running = false;
  let pending = false;
  let cancelled = false;

  function schedule() {
    if (cancelled || timer) return;
    if (running) {
      pending = true;
      return;
    }
    timer = setTimeout(start, Math.max(0, startedAt + intervalMs - Date.now()));
  }

  async function start() {
    timer = undefined;
    running = true;
    startedAt = Date.now();
    try {
      await run();
    } catch {
      // The next call tries again.
    } finally {
      running = false;
      if (pending) {
        pending = false;
        schedule();
      }
    }
  }

  return {
    schedule,
    cancel() {
      cancelled = true;
      clearTimeout(timer);
    },
  };
}
