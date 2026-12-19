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
in three seconds sends one wake a second and not one for each activity.
*/
export class QueueWaker {
  private readonly pending = new Map<QueueName, number>();
  private readonly unsettled = new Set<QueueName>();

  constructor(
    private readonly send: SendQueueWake,
    private readonly logger: Pick<Console, 'warn'> = console,
    private readonly delayed: DelayedWakes = delayedWakes,
    private readonly now: () => number = Date.now,
  ) {}

  note(queue: QueueName, delaySeconds = 0): void {
    const current = this.pending.get(queue);
    if (current === undefined || delaySeconds < current) {
      this.pending.set(queue, Math.max(0, delaySeconds));
    }
  }

  get idle(): boolean {
    return this.pending.size === 0 && this.unsettled.size === 0;
  }

  async flush({ settled = true }: { settled?: boolean } = {}): Promise<void> {
    if (this.idle) {
      return;
    }
    const wakes = new Map(this.pending);
    this.pending.clear();
    for (const queue of this.unsettled) {
      wakes.set(queue, 0);
    }
    this.unsettled.clear();
    if (!settled) {
      for (const [queue, delaySeconds] of wakes) {
        // A delayed wake arrives long after the transaction that queued its job has ended.
        if (delaySeconds === 0) {
          this.unsettled.add(queue);
        }
      }
    }
    await Promise.all([...wakes].map(([queue, delaySeconds]) => this.wake(queue, delaySeconds)));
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
