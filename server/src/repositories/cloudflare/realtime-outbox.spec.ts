import { afterEach, describe, expect, it, vi } from 'vitest';

import type { WebsocketEvent } from 'src/realtime/protocol';
import { RealtimeOutbox } from 'src/repositories/cloudflare/realtime-outbox';

const setup = () => {
  const sent: string[][] = [];
  const gates: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const publish = vi.fn((events: readonly WebsocketEvent[]) => {
    sent.push(events.map((event) => ('activity' in event ? event.activity.id : event.type)));
    return new Promise<void>((resolve, reject) => {
      gates.push({ resolve, reject });
    });
  });
  const outbox = new RealtimeOutbox({ publish });
  const like = (id: string) => outbox.emit('ActivityLikeUpdated', { id, likeCount: 1 });
  return { gates, like, outbox, sent };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe(RealtimeOutbox.name, () => {
  afterEach(() => vi.restoreAllMocks());

  it('does not make the publisher wait, and sends what was emitted meanwhile together, in order', async () => {
    const { gates, like, outbox, sent } = setup();

    await like('a');
    await like('b');
    await like('c');
    expect(sent).toEqual([['a']]);

    let flushed = false;
    const flush = outbox.flush().then(() => (flushed = true));
    gates[0].resolve();
    await settle();
    expect(sent).toEqual([['a'], ['b', 'c']]);
    expect(flushed).toBe(false);
    gates[1].resolve();
    await flush;
  });

  it('sends a job update once for all that wait', async () => {
    const { gates, like, outbox, sent } = setup();
    await like('a');
    await outbox.emit('JobUpdated');
    await like('b');
    await outbox.emit('JobUpdated');

    gates[0].resolve();
    await settle();

    expect(sent[1]).toEqual(['job.updated', 'b']);
  });

  it('gives up on events that cannot be delivered and goes on with the next', async () => {
    const { gates, like, outbox, sent } = setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await like('a');
    await like('b');

    gates[0].reject(new Error('the primary is away'));
    await settle();
    gates[1].resolve();
    await expect(outbox.flush()).resolves.toBeUndefined();

    expect(sent).toEqual([['a'], ['b']]);
    expect(warn).toHaveBeenCalledOnce();
    await like('c');
    expect(sent[2]).toEqual(['c']);
  });
});
