import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { concatStreams, exactLength, sha256Stream } from 'src/utils/streams';

const bytes = (...values: number[]) => new Uint8Array(values);

const streamOf = (...chunks: Uint8Array[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });

const collect = async (stream: ReadableStream<Uint8Array>) => new Uint8Array(await new Response(stream).arrayBuffer());

describe('exactLength', () => {
  it('passes a stream of the stated size through', async () => {
    await expect(collect(streamOf(bytes(1, 2), bytes(3)).pipeThrough(exactLength(3)))).resolves.toEqual(bytes(1, 2, 3));
  });

  it('fails a stream that ends early', async () => {
    await expect(collect(streamOf(bytes(1, 2)).pipeThrough(exactLength(3)))).rejects.toThrow(
      'The stream ended after 2 of 3 bytes',
    );
  });

  it('fails a stream that holds more', async () => {
    await expect(collect(streamOf(bytes(1, 2), bytes(3, 4)).pipeThrough(exactLength(3)))).rejects.toThrow(
      'The stream holds more than 3 bytes',
    );
  });
});

describe('sha256Stream', () => {
  it('gives the hash of everything that passed through', async () => {
    const hash = sha256Stream();

    await collect(streamOf(bytes(1, 2), bytes(3)).pipeThrough(hash.stream));

    expect(hash.digest()).toBe(
      createHash('sha256')
        .update(bytes(1, 2, 3))
        .digest('hex'),
    );
  });

  it('refuses to give a hash before the stream has ended', () => {
    expect(() => sha256Stream().digest()).toThrow('The stream has not ended');
  });
});

describe('concatStreams', () => {
  it('joins the streams in order', async () => {
    const parts = [streamOf(bytes(1), bytes(2)), streamOf(bytes(3)), streamOf(bytes(4, 5))];

    await expect(collect(concatStreams(parts.length, (index) => Promise.resolve(parts[index])))).resolves.toEqual(
      bytes(1, 2, 3, 4, 5),
    );
  });

  it('opens each stream only after the one before it has ended', async () => {
    const open = vi.fn((index: number) => Promise.resolve(streamOf(bytes(index))));
    const reader = concatStreams(3, open).getReader();

    await reader.read();
    expect(open).toHaveBeenCalledTimes(1);
    await reader.read();
    expect(open).toHaveBeenCalledTimes(2);
  });

  it('is empty when there is nothing to join', async () => {
    await expect(collect(concatStreams(0, () => Promise.reject(new Error('not called'))))).resolves.toEqual(bytes());
  });
});
