import type { QueueName } from 'src/enum';

export type SendQueueWake = (queue: QueueName, delaySeconds: number) => Promise<void>;

/**
Collects the queues that were given jobs and wakes their consumers once the jobs can be seen.

A job is announced where it is inserted, which may be inside a transaction that has not committed. A wake sent
then can arrive before the job exists, so a caller that flushes while other work is still running passes
`settled: false`, and the queues woken then are woken again by the next flush.
*/
export class QueueWaker {
  private readonly pending = new Map<QueueName, number>();
  private readonly unsettled = new Set<QueueName>();

  constructor(
    private readonly send: SendQueueWake,
    private readonly logger: Pick<Console, 'warn'> = console,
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
    await Promise.all(
      [...wakes].map(([queue, delaySeconds]) =>
        // A lost wake only delays the job: the scheduled sweep wakes every queue that has work.
        this.send(queue, delaySeconds).catch((error: unknown) =>
          this.logger.warn(
            `Could not wake the ${queue} queue: ${error instanceof Error ? error.message : String(error)}`,
          ),
        ),
      ),
    );
  }
}
