import { type ArgsOf, type EmitEvent, RealtimeRepository } from 'src/contracts/realtime.repository';
import { MAX_PUBLISHED_EVENTS, serializeRealtimeEvent, type WebsocketEvent } from 'src/realtime/protocol';

/**
Publishes events without making the publisher wait. An event only tells a client to look again, but delivering one
from a replica takes a round trip through the primary's busy thread, longer than storing the activity it is about.

One request is under way at a time, so events arrive in the order they were emitted, and everything emitted meanwhile
goes with the next. Whoever owns the outbox must `flush` it before its invocation ends.
*/
export class RealtimeOutbox extends RealtimeRepository {
  private pending: WebsocketEvent[] = [];
  private sending: Promise<void> | undefined;

  constructor(private readonly target: { publish: (events: readonly WebsocketEvent[]) => Promise<void> }) {
    super();
  }

  emit<T extends EmitEvent>(event: T, ...args: ArgsOf<T>): Promise<void> {
    const payload = serializeRealtimeEvent(event, ...args);
    // One of these says as much as several.
    if (payload.type !== 'job.updated' || this.pending.every(({ type }) => type !== 'job.updated')) {
      this.pending.push(payload);
    }
    this.sending ??= this.send();
    return Promise.resolve();
  }

  /**
  Resolves when every event emitted so far has been sent or given up on. Never rejects.
  */
  async flush(): Promise<void> {
    await this.sending;
  }

  private async send(): Promise<void> {
    while (this.pending.length > 0) {
      const events = this.pending.splice(0, MAX_PUBLISHED_EVENTS);
      try {
        await this.target.publish(events);
      } catch (error) {
        console.warn(`${events.length} realtime event(s) were not delivered`, error);
      }
    }
    this.sending = undefined;
  }
}
