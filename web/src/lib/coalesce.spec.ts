import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coalesce } from "./coalesce.ts";

describe("coalesce", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs at once and joins a burst into one later run", async () => {
    const run = vi.fn(async () => {});
    const refresh = coalesce(run, 3000);

    refresh.schedule();
    await vi.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);

    for (let index = 0; index < 100; index++) refresh.schedule();
    await vi.advanceTimersByTimeAsync(2999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("pauses after a slow run before the next one, also when it fails", async () => {
    let fail = () => {};
    const run = vi.fn(
      () =>
        new Promise<void>((_, reject) => (fail = () => reject(new Error()))),
    );
    const refresh = coalesce(run, 3000);

    refresh.schedule();
    await vi.advanceTimersByTimeAsync(0);
    refresh.schedule();
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);

    fail();
    await vi.advanceTimersByTimeAsync(2999);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not wait longer when the clock is set back", async () => {
    const run = vi.fn(async () => {});
    const refresh = coalesce(run, 3000);

    refresh.schedule();
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(Date.now() - 600_000);
    refresh.schedule();
    await vi.advanceTimersByTimeAsync(3000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not run after it is cancelled", async () => {
    const run = vi.fn(async () => {});
    const refresh = coalesce(run, 3000);

    refresh.schedule();
    refresh.cancel();
    refresh.schedule();
    await vi.advanceTimersByTimeAsync(5000);

    expect(run).not.toHaveBeenCalled();
  });
});
