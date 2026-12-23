/**
 * Joins bursts of requests for the same work: one run at a time, a pause of at least `intervalMs` after each, and any
 * number of calls in the meantime become a single later run.
 */
export function coalesce(run: () => Promise<unknown>, intervalMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Not Date.now(): a clock that is set back would hold up the next run.
  let nextRunAt = performance.now();
  let running = false;
  let pending = false;
  let cancelled = false;

  function schedule() {
    if (cancelled || timer) return;
    if (running) {
      pending = true;
      return;
    }
    timer = setTimeout(start, Math.max(0, nextRunAt - performance.now()));
  }

  async function start() {
    timer = undefined;
    running = true;
    try {
      await run();
    } catch {
      // The next call tries again.
    } finally {
      running = false;
      nextRunAt = performance.now() + intervalMs;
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
