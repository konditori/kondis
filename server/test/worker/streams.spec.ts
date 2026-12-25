/// <reference types="@cloudflare/vitest-plugin/types" />

import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import { readRawUpload } from 'src/api/raw-upload';
import { readChunk } from 'src/api/routes/upload';
import { R2StorageRepository } from 'src/repositories/cloudflare/r2-storage.repository';
import { concatStreams, sha256Stream } from 'src/utils/streams';

const MEBIBYTE = 1024 * 1024;

const patterned = (size: number) => Uint8Array.from({ length: size }, (_, index) => (index * 31 + (index >> 12)) & 255);

const same = (left: Uint8Array, right: Uint8Array) => Buffer.from(left).equals(Buffer.from(right));

const request = (body: Uint8Array | ReadableStream<Uint8Array>) =>
  new Request('https://kondis.example/upload', { method: 'PUT', body: body as BodyInit });

// A stream without a known length, as a request without Content-Length has.
const streamOf = (contents: Uint8Array) => {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  void new Response(contents as BodyInit).body!.pipeTo(writable).catch(() => {});
  return readable;
};

describe('request bodies inside workerd', () => {
  const limit = 2.5 * MEBIBYTE;

  it.each([1, MEBIBYTE, limit])('reads a body of %i bytes', async (size) => {
    const contents = patterned(size);

    for (const body of [contents, streamOf(contents)]) {
      expect(same(await readChunk(request(body), limit), contents)).toBe(true);
    }
    for (const body of [contents, streamOf(contents)]) {
      const photo = await readRawUpload(request(body), limit, 'photo.jpg');
      expect(photo?.size).toBe(size);
      expect(same(photo!.buffer, contents)).toBe(true);
    }
  });

  it('refuses one byte more than the limit, with or without a length', async () => {
    const contents = patterned(limit + 1);

    for (const body of [contents, streamOf(contents)]) {
      await expect(readChunk(request(body), limit)).rejects.toThrow(`A chunk is at most ${limit} bytes`);
    }
    for (const body of [contents, streamOf(contents)]) {
      await expect(readRawUpload(request(body), limit, 'photo.jpg')).rejects.toThrow('The uploaded file is too large');
    }
  });
});

describe('R2 streams inside workerd', () => {
  const storage = new R2StorageRepository(env.TEST_BUCKET);
  const contents = patterned(2.5 * MEBIBYTE);

  it('joins stored parts into one object with the same bytes', async () => {
    const split = MEBIBYTE + 5;
    await storage.write('parts/0', Buffer.from(contents.subarray(0, split)));
    await storage.write('parts/1', Buffer.from(contents.subarray(split)));

    const joined = concatStreams(2, async (index) => {
      const { stream } = await storage.readStream(`parts/${index}`);
      return stream;
    });
    await storage.writeStream('joined', joined, contents.length);

    expect(same(await storage.read('joined'), contents)).toBe(true);
  });

  it('lets other work run while parts are joined and hashed', async () => {
    const parts = 8;
    await storage.write('part', Buffer.from(contents));
    const hash = sha256Stream();
    let turns = 0;
    let joining = true;
    const others = (async () => {
      while (joining) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        turns += 1;
      }
    })();
    const joined = concatStreams(parts, async () => {
      const { stream } = await storage.readStream('part');
      return stream;
    });

    await storage.writeStream('hashed', joined.pipeThrough(hash.stream), parts * contents.length);
    joining = false;
    await others;

    // One for every piece of up to 1 MiB.
    expect(turns).toBeGreaterThanOrEqual((parts * contents.length) / MEBIBYTE);
    const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(await storage.read('hashed')));
    expect(hash.digest()).toBe(Buffer.from(digest).toString('hex'));
  });

  it.each([
    ['shorter', 5],
    ['longer', -5],
  ])('stores nothing for a stream %s than its declared size', async (_, difference) => {
    await storage.write('source', Buffer.from(contents));
    const { stream } = await storage.readStream('source');

    await expect(storage.writeStream('refused', stream, contents.length + difference)).rejects.toThrow();

    await expect(storage.read('refused')).rejects.toThrow('does not exist');
  });
});
