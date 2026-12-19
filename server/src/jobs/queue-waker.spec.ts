import { describe, expect, it, vi } from 'vitest';

import { QueueName } from 'src/enum';
import { QueueWaker, type DelayedWakes } from 'src/jobs/queue-waker';

const setup = ({ at = 10_000 } = {}) => {
  const send = vi.fn<(queue: QueueName, delaySeconds: number) => Promise<void>>(() => Promise.resolve());
  const logger = { warn: vi.fn() };
  const delayed: DelayedWakes = new Map();
  const clock = { now: at };
  const waker = () => new QueueWaker(send, logger, delayed, () => clock.now);
  return { clock, logger, send, sut: waker(), waker };
};

describe(QueueWaker.name, () => {
  it('wakes each queue that was given jobs once, and nothing when none was', async () => {
    const { send, sut } = setup();

    await sut.flush();
    expect(send).not.toHaveBeenCalled();

    sut.note(QueueName.ActivityParsing);
    sut.note(QueueName.ActivityParsing);
    sut.note(QueueName.ActivityEnrichment);
    expect(sut.idle).toBe(false);
    await sut.flush();

    expect(send.mock.calls).toEqual([
      [QueueName.ActivityParsing, 0],
      [QueueName.ActivityEnrichment, 0],
    ]);
    expect(sut.idle).toBe(true);
    await sut.flush();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('wakes a queue again once its jobs are certain to be committed', async () => {
    const { send, sut } = setup();
    sut.note(QueueName.ActivityParsing);

    await sut.flush({ settled: false });
    expect(sut.idle).toBe(false);
    await sut.flush();

    expect(send.mock.calls).toEqual([
      [QueueName.ActivityParsing, 0],
      [QueueName.ActivityParsing, 0],
    ]);
    expect(sut.idle).toBe(true);
  });

  it('sends a wake for the jobs that may start now and one for each delay asked for', async () => {
    const { send, sut } = setup();
    sut.note(QueueName.ActivityRanking, 5);
    sut.note(QueueName.ActivityRanking, 3);
    sut.note(QueueName.ActivityRanking, 5);
    sut.note(QueueName.ActivityParsing, 4);
    sut.note(QueueName.ActivityParsing);

    await sut.flush();

    expect(send.mock.calls).toEqual([
      [QueueName.ActivityParsing, 0],
      [QueueName.ActivityRanking, 5],
      [QueueName.ActivityRanking, 3],
      [QueueName.ActivityParsing, 4],
    ]);
    expect(sut.idle).toBe(true);
  });

  it('keeps the delayed wake of a retry when the queue is also woken again as unsettled', async () => {
    const { send, sut } = setup();
    sut.note(QueueName.ActivityParsing);
    await sut.flush({ settled: false });
    // A job failed and is retried in five seconds, while the queue still has the wake above to repeat.
    sut.note(QueueName.ActivityParsing, 5);

    await sut.flush();

    expect(send.mock.calls).toEqual([
      [QueueName.ActivityParsing, 0],
      [QueueName.ActivityParsing, 0],
      [QueueName.ActivityParsing, 5],
    ]);
  });

  it('sends a delayed wake to arrive on a whole second, once for each second and queue', async () => {
    const { clock, send, sut, waker } = setup({ at: 10_400 });
    sut.note(QueueName.ActivityRanking, 3);
    await sut.flush();
    // The same arrival, asked for a little later and by another waker of the same process.
    clock.now = 10_900;
    const other = waker();
    other.note(QueueName.ActivityRanking, 3);
    other.note(QueueName.ActivityEnrichment, 3);
    await other.flush();
    // A second later the wake arrives in a second that has none yet.
    clock.now = 11_400;
    sut.note(QueueName.ActivityRanking, 3);
    await sut.flush();

    expect(send.mock.calls).toEqual([
      [QueueName.ActivityRanking, 4],
      [QueueName.ActivityEnrichment, 4],
      [QueueName.ActivityRanking, 4],
    ]);
  });

  it('is not woken again by a later flush for a delayed wake that was sent unsettled', async () => {
    const { send, sut } = setup();
    sut.note(QueueName.ActivityRanking, 3);

    await sut.flush({ settled: false });
    await sut.flush();

    expect(send).toHaveBeenCalledExactlyOnceWith(QueueName.ActivityRanking, 3);
  });

  it('forgets the seconds that have passed', async () => {
    const { clock, send, sut } = setup({ at: 10_000 });
    sut.note(QueueName.ActivityRanking, 1);
    await sut.flush();
    clock.now = 60_000;
    sut.note(QueueName.ActivityRanking, 1);
    await sut.flush();

    expect(send).toHaveBeenCalledTimes(2);
  });

  it('logs a wake that could not be sent and lets the same second be tried again', async () => {
    const { logger, send, sut } = setup();
    send.mockRejectedValueOnce(new Error('queue unavailable'));
    sut.note(QueueName.ActivityRanking, 3);

    await expect(sut.flush()).resolves.toBeUndefined();
    sut.note(QueueName.ActivityRanking, 3);
    await sut.flush();

    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      `Could not wake the ${QueueName.ActivityRanking} queue: queue unavailable`,
    );
    expect(send).toHaveBeenCalledTimes(2);
  });
});
