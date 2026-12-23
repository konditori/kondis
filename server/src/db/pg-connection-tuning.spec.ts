import { describe, expect, it, vi } from 'vitest';

import {
  cacheSaltedPasswords,
  coalesceSocketWrites,
  readInLargeChunks,
  type ReadableSocket,
} from 'src/db/pg-connection-tuning';

describe(cacheSaltedPasswords.name, () => {
  const salt = new Uint8Array([1, 2, 3]);

  it('derives a salted password once per password, salt and iteration count', async () => {
    const derive = vi.fn((password: string) => Promise.resolve(new TextEncoder().encode(password).buffer));
    const cached = cacheSaltedPasswords(derive);

    const first = await cached('secret', salt, 4096);
    const second = await cached('secret', salt, 4096);

    expect(derive).toHaveBeenCalledTimes(1);
    expect(new Uint8Array(second)).toEqual(new Uint8Array(first));
    expect(second).not.toBe(first);
  });

  it('derives again when the salt, iteration count or password changes', async () => {
    const derive = vi.fn(() => Promise.resolve(new ArrayBuffer(32)));
    const cached = cacheSaltedPasswords(derive);

    await cached('secret', salt, 4096);
    await cached('secret', new Uint8Array([9]), 4096);
    await cached('secret', salt, 8192);
    await cached('other', salt, 4096);

    expect(derive).toHaveBeenCalledTimes(4);
  });

  it('does not remember a failed derivation', async () => {
    const derive = vi
      .fn<() => Promise<ArrayBuffer>>()
      .mockRejectedValueOnce(new Error('busy'))
      .mockResolvedValue(new ArrayBuffer(32));
    const cached = cacheSaltedPasswords(derive);

    await expect(cached('secret', salt, 4096)).rejects.toThrow('busy');
    await expect(cached('secret', salt, 4096)).resolves.toBeInstanceOf(ArrayBuffer);
    expect(derive).toHaveBeenCalledTimes(2);
  });
});

const createSocket = () => {
  const writes: Buffer[] = [];
  const socket = {
    write: vi.fn((data: Uint8Array | string, _encoding?: BufferEncoding, callback?: (error?: Error) => void) => {
      writes.push(Buffer.from(data));
      queueMicrotask(() => callback?.());
      return true;
    }),
  };
  return { socket: coalesceSocketWrites(socket), writes };
};

describe(coalesceSocketWrites.name, () => {
  it('sends the writes of one event-loop turn as a single write, in order', async () => {
    const { socket, writes } = createSocket();
    const done = vi.fn();

    socket.write(Buffer.from('parse;'), undefined, done);
    socket.write('bind;', 'utf8', done);
    socket.write(Buffer.from('sync;'), undefined, done);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(writes.map(String)).toEqual(['parse;bind;sync;']);
    expect(done).toHaveBeenCalledTimes(3);
  });

  it('starts a new write for later turns', async () => {
    const { socket, writes } = createSocket();

    socket.write('first');
    await new Promise((resolve) => setTimeout(resolve, 0));
    socket.write('second');
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(writes.map(String)).toEqual(['first', 'second']);
  });

  it('completes empty writes without touching the socket', () => {
    const { socket, writes } = createSocket();
    const done = vi.fn();

    socket.write(Buffer.alloc(0), undefined, done);

    expect(done).toHaveBeenCalledOnce();
    expect(writes).toEqual([]);
  });

  it('passes a failed write to every callback in the batch', async () => {
    const failure = new Error('closed');
    const socket = coalesceSocketWrites({
      write: (_data: Uint8Array | string, _encoding?: BufferEncoding, callback?: (error?: Error) => void) => {
        queueMicrotask(() => callback?.(failure));
        return true;
      },
    });
    const done = vi.fn();

    socket.write('a', 'utf8', done);
    socket.write('b', 'utf8', done);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(done.mock.calls).toEqual([[failure], [failure]]);
  });
});

// A socket whose stream has `sent` waiting, and that has already taken the default reader, as pg-cloudflare does.
const createReadableSocket = (sent: Uint8Array) => {
  const sizes: number[] = [];
  let offset = 0;
  const readable = new ReadableStream({
    type: 'bytes',
    pull: (controller) => {
      const request = controller.byobRequest!;
      const view = request.view as Uint8Array;
      sizes.push(view.byteLength);
      const chunk = sent.subarray(offset, offset + view.byteLength);
      offset += chunk.length;
      if (chunk.length === 0) {
        controller.close();
      } else {
        view.set(chunk);
      }
      request.respond(chunk.length);
    },
  });
  const received: Buffer[] = [];
  const socket: ReadableSocket = {
    emit: (_event, data) => {
      received.push(data);
      return true;
    },
    _cfSocket: { readable },
    _cfReader: readable.getReader(),
    _listen: () => Promise.reject(new Error('replaced')),
  };
  return { received, sizes, socket: readInLargeChunks(socket) };
};

describe(readInLargeChunks.name, () => {
  it('delivers every byte in order, with buffers that grow while they are filled', async () => {
    const sent = Uint8Array.from({ length: 1024 * 1024 }, (_, index) => (index * 31) >> 3);
    const { received, sizes, socket } = createReadableSocket(sent);

    await socket._listen();

    expect(Buffer.concat(received).equals(sent)).toBe(true);
    expect(sizes.map((size) => size / 1024)).toEqual([16, 32, 64, 128, 256, 256, 256, 256, 256]);
  });

  it('leaves chunks alone once they are delivered', async () => {
    const { received, socket } = createReadableSocket(
      Uint8Array.from({ length: 40 * 1024 }, (_, index) => index >> 12),
    );

    await socket._listen();

    expect(received.map((chunk) => [chunk.length, chunk[0]])).toEqual([
      [16 * 1024, 0],
      [24 * 1024, 4],
    ]);
  });

  it('fails when the connection breaks', async () => {
    const readable = new ReadableStream({ type: 'bytes', pull: (controller) => controller.error(new Error('reset')) });
    const socket: ReadableSocket = {
      emit: () => true,
      _cfSocket: { readable },
      _cfReader: readable.getReader(),
      _listen: () => Promise.resolve(),
    };

    await expect(readInLargeChunks(socket)._listen()).rejects.toThrow('reset');
  });

  it('leaves a Node.js socket as it is', () => {
    const socket = { emit: () => true } as unknown as ReadableSocket;

    expect(readInLargeChunks(socket)).toBe(socket);
    expect(socket._listen).toBeUndefined();
  });
});
