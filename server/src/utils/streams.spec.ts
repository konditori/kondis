import { createHash, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { concatStreams, exactLength, pieceReader, sha256Stream } from 'src/utils/streams';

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

const readPieces = async (stream: ReadableStream<Uint8Array>) => {
  const reader = pieceReader(stream);
  const pieces: Uint8Array[] = [];
  for (let piece = await reader.read(); piece; piece = await reader.read()) {
    pieces.push(piece);
  }
  return pieces;
};

// A byte stream that gives 4 KiB at a time, as workerd does.
const byteStreamOf = (contents: Uint8Array) => {
  let offset = 0;
  return new ReadableStream({
    type: 'bytes',
    pull(controller) {
      if (offset < contents.length) {
        controller.enqueue(contents.slice(offset, offset + 4096));
        offset += 4096;
        return;
      }
      controller.close();
      controller.byobRequest?.respond(0);
    },
  }) as ReadableStream<Uint8Array>;
};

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

  it('lets other work run on the way, for small chunks as well as large ones', async () => {
    const TURN = 64 * 1024;
    for (const [size, count, turns] of [
      [TURN / 4, 40, 10],
      [16 * TURN, 5, 5],
    ]) {
      const chunks = Array.from({ length: count }, (_, index) => new Uint8Array(size).fill(index));
      const hash = sha256Stream();
      let ticks = 0;
      let running = true;
      const tick = () => {
        if (!running) {
          return;
        }
        ticks += 1;
        setTimeout(tick, 0);
      };
      setTimeout(tick, 0);

      const passed = await collect(streamOf(...chunks).pipeThrough(hash.stream));
      running = false;

      expect(ticks).toBeGreaterThanOrEqual(turns - 1);
      expect(Buffer.concat(chunks).equals(passed)).toBe(true);
      expect(hash.digest()).toBe(createHash('sha256').update(passed).digest('hex'));
    }
  });

  it('fails with its source and gives no hash then', async () => {
    let sent = false;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) {
          controller.error(new Error('The part is missing'));
          return;
        }
        sent = true;
        controller.enqueue(new Uint8Array(100_000));
      },
    });
    const hash = sha256Stream();

    await expect(collect(source.pipeThrough(hash.stream))).rejects.toThrow('The part is missing');

    expect(() => hash.digest()).toThrow('The stream has not ended');
  });

  it('stops reading its source when it is cancelled, also while it lets other work run', async () => {
    let read = 0;
    const cancelled = Promise.withResolvers<unknown>();
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        read += 1;
        controller.enqueue(new Uint8Array(100_000));
      },
      cancel: (reason) => cancelled.resolve(reason),
    });
    const hash = sha256Stream();
    const reader = source.pipeThrough(hash.stream).getReader();
    await reader.read();

    const pending = reader.read();
    await reader.cancel('enough');

    await expect(cancelled.promise).resolves.toBe('enough');
    await expect(pending).resolves.toEqual({ done: true, value: undefined });
    const before = read;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(read).toBe(before);
    expect(() => hash.digest()).toThrow('The stream has not ended');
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

describe('pieceReader', () => {
  it.each([0, 1, 1024 * 1024, 2.5 * 1024 * 1024])(
    'reads a byte stream of %i bytes in pieces of 1 MiB',
    async (size) => {
      const contents = new Uint8Array(randomBytes(size));

      const pieces = await readPieces(byteStreamOf(contents));

      expect(pieces).toHaveLength(Math.ceil(size / (1024 * 1024)));
      expect(Buffer.concat(pieces).equals(contents)).toBe(true);
    },
  );

  it('reads any other stream in its own chunks, without the empty ones', async () => {
    await expect(readPieces(streamOf(bytes(1, 2), bytes(), bytes(3)))).resolves.toEqual([bytes(1, 2), bytes(3)]);
  });

  it('passes on a failure and a cancellation', async () => {
    const failing = new ReadableStream<Uint8Array>({
      pull: () => Promise.reject(new Error('lost')),
    });
    await expect(pieceReader(failing).read()).rejects.toThrow('lost');

    const cancel = vi.fn();
    await pieceReader(new ReadableStream<Uint8Array>({ cancel })).cancel('enough');
    expect(cancel).toHaveBeenCalledWith('enough');
  });
});
