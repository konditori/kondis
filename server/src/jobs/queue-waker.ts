import type { QueueName } from 'src/enum';

export type SendQueueWake = (queue: QueueName, delaySeconds: number) => Promise<void>;

// The delayed wakes this process has already sent, by queue: the second each arrives in.
export type DelayedWakes = Map<QueueName, Set<number>>;
const delayedWakes: DelayedWakes = new Map();

/**
Collects the queues that were given jobs and wakes their consumers once the jobs can be seen.

A job is announced where it is inserted, which may be inside a transaction that has not committed. A wake sent
then can arrive before the job exists, so a caller that flushes while other work is still running passes
`settled: false`, and the queues woken then are woken again by the next flush.

A delayed wake is for a job that may not start yet. It is sent to arrive on a whole second, and only once for each
second: a wake that arrives then finds every job due by then, so an import whose every activity asks for a ranking
in three seconds sends one wake a second and not one for each activity. It is sent beside any wake for jobs that
may start now, whose run can be over before the delayed job is due.
*/
export class QueueWaker {
  // The queues with a job that may start now, and for each queue the delays of its jobs that may not start yet.
  private readonly ready = new Set<QueueName>();
  private readonly later = new Map<QueueName, Set<number>>();
  private readonly unsettled = new Set<QueueName>();

  constructor(
    private readonly send: SendQueueWake,
    private readonly logger: Pick<Console, 'warn'> = console,
    private readonly delayed: DelayedWakes = delayedWakes,
    private readonly now: () => number = Date.now,
  ) {}

  note(queue: QueueName, delaySeconds = 0): void {
    if (delaySeconds > 0) {
      const delays = this.later.get(queue) ?? new Set<number>();
      this.later.set(queue, delays.add(delaySeconds));
    } else {
      this.ready.add(queue);
    }
  }

  get idle(): boolean {
    return this.ready.size === 0 && this.later.size === 0 && this.unsettled.size === 0;
  }

  async flush({ settled = true }: { settled?: boolean } = {}): Promise<void> {
    if (this.idle) {
      return;
    }
    const now = new Set([...this.ready, ...this.unsettled]);
    const wakes = Array.from(now, (queue): [QueueName, number] => [queue, 0]);
    for (const [queue, delays] of this.later) {
      for (const delaySeconds of delays) {
        wakes.push([queue, delaySeconds]);
      }
    }
    // A delayed wake arrives long after the transaction that queued its job has ended, so only the queues woken
    // now are woken again.
    const again = settled ? [] : wakes.filter(([, delaySeconds]) => delaySeconds === 0).map(([queue]) => queue);
    this.ready.clear();
    this.later.clear();
    this.unsettled.clear();
    for (const queue of again) {
      this.unsettled.add(queue);
    }
    await Promise.all(wakes.map(([queue, delaySeconds]) => this.wake(queue, delaySeconds)));
  }

  private async wake(queue: QueueName, delaySeconds: number): Promise<void> {
    const seconds = this.now() / 1000;
    const arrival = delaySeconds > 0 ? Math.ceil(seconds + delaySeconds) : undefined;
    const sent = this.delayed.get(queue) ?? new Set<number>();
    if (arrival !== undefined) {
      for (const second of sent) {
        if (second < seconds) {
          sent.delete(second);
        }
      }
      if (sent.has(arrival)) {
        return;
      }
      this.delayed.set(queue, sent.add(arrival));
    }
    try {
      await this.send(queue, arrival === undefined ? 0 : Math.ceil(arrival - seconds));
    } catch (error) {
      if (arrival !== undefined) {
        sent.delete(arrival);
      }
      // A lost wake only delays the job: the scheduled sweep wakes every queue that has work.
      this.logger.warn(`Could not wake the ${queue} queue: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
