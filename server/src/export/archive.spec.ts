import { createHash } from 'node:crypto';

import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { describe, expect, it } from 'vitest';

import { ExportPartSequence, type FinishedPart } from 'src/export/archive';
import { ChunkedObjectWriter, openChunkedObject } from 'src/export/chunked-object';
import { textEntry } from 'src/export/format';
import type { ExportCursor, ExportEntry } from 'src/export/types';

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

const concat = (chunks: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

// An in-memory part store, keeping each part's chunks and every commit.
const memoryStore = (chunkSize = 64) => {
  const chunks = new Map<number, Uint8Array[]>();
  const commits: { parts: FinishedPart[]; cursor: ExportCursor }[] = [];
  return {
    chunks,
    commits,
    bytes: (index: number) => concat(chunks.get(index) ?? []),
    store: {
      open: (index: number) => {
        chunks.set(index, []);
        return new ChunkedObjectWriter((chunk, bytes) => {
          chunks.get(index)![chunk] = bytes;
          return Promise.resolve();
        }, chunkSize);
      },
      commit: (parts: FinishedPart[], cursor: ExportCursor) => {
        commits.push({ parts, cursor });
        return Promise.resolve();
      },
    },
  };
};

const readZip = async (bytes: Uint8Array): Promise<Map<string, Uint8Array>> => {
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers: false, checkCrc32: true });
  const files = new Map<string, Uint8Array>();
  for (const entry of await reader.getEntries()) {
    if (!entry.directory) {
      files.set(entry.filename, await entry.getData(new Uint8ArrayWriter()));
    }
  }
  await reader.close();
  return files;
};

// The names in a zip, in order.
const zipNames = async (bytes: Uint8Array): Promise<string[]> => {
  const files = await readZip(bytes);
  // eslint-disable-next-line unicorn/prefer-iterator-to-array
  return [...files.keys()];
};

// Random bytes stored as they are, so a part grows by what is added.
const blob = (path: string, size: number): ExportEntry => {
  const data = crypto.getRandomValues(new Uint8Array(size));
  return { path, size, data, compress: false };
};

describe('ChunkedObjectWriter', () => {
  it('cuts bytes into fixed chunks, hashes them and reads back any range', async () => {
    const written: Uint8Array[] = [];
    const writer = new ChunkedObjectWriter((index, bytes) => {
      written[index] = bytes;
      return Promise.resolve();
    }, 10);
    const data = Uint8Array.from({ length: 35 }, (_, index) => index);
    await writer.write(data.subarray(0, 7));
    await writer.write(data.subarray(7));
    const result = await writer.close();

    expect(written.map((chunk) => chunk.length)).toEqual([10, 10, 10, 5]);
    expect(result).toEqual({ size: 35, sha256: sha256(data), chunkCount: 4 });

    const file = openChunkedObject({ size: 35, chunkSize: 10 }, new Date(), (index, start, length) =>
      Promise.resolve(written[index].subarray(start, start + length)),
    );
    const read = async (range?: { start: number; end: number }) =>
      new Uint8Array(await new Response(file.stream(range) as ReadableStream).arrayBuffer());
    await expect(read()).resolves.toEqual(data);
    await expect(read({ start: 8, end: 23 })).resolves.toEqual(data.subarray(8, 24));
  });

  it('writes one empty chunk for an empty object', async () => {
    const written: Uint8Array[] = [];
    const writer = new ChunkedObjectWriter((index, bytes) => {
      written[index] = bytes;
      return Promise.resolve();
    }, 10);
    await expect(writer.close()).resolves.toMatchObject({ size: 0, chunkCount: 1 });
    expect(written).toHaveLength(1);
  });

  it.each([
    { name: 'many small writes', size: 4096 },
    { name: 'one large write', size: 1024 * 1024 },
  ])('lets other work run during $name', async ({ size }) => {
    const bytes = Buffer.concat(Array.from({ length: 16 }, () => crypto.getRandomValues(new Uint8Array(65_536))));
    const written: Uint8Array[] = [];
    const writer = new ChunkedObjectWriter((index, chunk) => {
      written[index] = chunk;
      return Promise.resolve();
    }, 300_000);
    let finished = false;
    const ranBeforeTheEnd = new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(!finished), 0);
    });

    for (let offset = 0; offset < bytes.length; offset += size) {
      await writer.write(bytes.subarray(offset, offset + size));
    }
    finished = true;

    await expect(ranBeforeTheEnd).resolves.toBe(true);
    await expect(writer.close()).resolves.toEqual({ size: bytes.length, sha256: sha256(bytes), chunkCount: 4 });
    expect(written.map((chunk) => chunk.length)).toEqual([300_000, 300_000, 300_000, 148_576]);
    expect(Buffer.concat(written).equals(bytes)).toBe(true);
  });

  it('fails a write whose chunk cannot be stored', async () => {
    const writer = new ChunkedObjectWriter(() => Promise.reject(new Error('The disk is full')), 100_000);
    await expect(writer.write(new Uint8Array(200_000))).rejects.toThrow('The disk is full');
  });

  it('takes no more bytes once it is closed', async () => {
    const writer = new ChunkedObjectWriter(() => Promise.resolve(), 100_000);
    await writer.write(new Uint8Array(70_000));
    const result = await writer.close();
    await expect(writer.write(new Uint8Array(70_000))).rejects.toThrow('The export part is already closed');
    expect(writer.size).toBe(result.size);
  });
});

describe('ExportPartSequence', () => {
  it('ends the pass at a group that does not fit, keeping every part a valid zip', async () => {
    const memory = memoryStore();
    const parts = new ExportPartSequence(1, 'root', 300, memory.store);

    await expect(parts.add([blob('a/one.txt', 200)])).resolves.toBe(true);
    parts.checkpoint({ section: 'files', prefix: 0, after: 'a' });
    await expect(parts.add([blob('b/one.txt', 150), blob('b/two.txt', 10)])).resolves.toBe(false);
    expect(parts.full).toBe(true);
    await parts.finish();

    expect(memory.commits).toHaveLength(1);
    expect(memory.commits[0].cursor).toEqual({ section: 'files', prefix: 0, after: 'a' });
    expect(memory.commits[0].parts.map((item) => item.part.index)).toEqual([1]);
    await expect(zipNames(memory.bytes(1))).resolves.toEqual(['root/a/one.txt']);
  });

  it('gives a group larger than a part a part of its own', async () => {
    const memory = memoryStore();
    const parts = new ExportPartSequence(4, 'root', 100, memory.store);

    await expect(parts.add([blob('huge.txt', 500)])).resolves.toBe(true);
    parts.checkpoint({ section: 'done' });
    await parts.finish();

    expect(memory.commits[0].parts[0].part).toMatchObject({ index: 4, files: 1 });
    const files = await readZip(memory.bytes(4));
    expect(files.get('root/huge.txt')).toHaveLength(500);
  });

  it('ends the pass at the deadline, once the part holds something', async () => {
    const memory = memoryStore();
    const parts = new ExportPartSequence(1, 'root', 300, memory.store, new Date(), Date.now() - 1);

    // The first group is always taken, so a pass that starts late still makes progress.
    await expect(parts.add([blob('a.txt', 10)])).resolves.toBe(true);
    parts.checkpoint({ section: 'files', prefix: 0, after: 'a' });
    // A section written in one go is not cut short.
    await expect(parts.add([blob('b.txt', 10)], { roll: true })).resolves.toBe(true);
    parts.checkpoint({ section: 'files', prefix: 0, after: 'b' });
    await expect(parts.add([blob('c.txt', 10)])).resolves.toBe(false);
    expect(parts.full).toBe(true);
    await parts.finish();

    expect(memory.commits).toHaveLength(1);
    expect(memory.commits[0].cursor).toEqual({ section: 'files', prefix: 0, after: 'b' });
    await expect(zipNames(memory.bytes(1))).resolves.toEqual(['root/a.txt', 'root/b.txt']);
  });

  it('rolls over parts for a section written in one go and commits them only once it is accounted for', async () => {
    const memory = memoryStore();
    const parts = new ExportPartSequence(1, 'root', 300, memory.store);

    for (let index = 0; index < 4; index += 1) {
      await expect(parts.add([blob(`database/t/${index}.jsonl`, 200)], { roll: true })).resolves.toBe(true);
    }
    // Three parts were closed while rolling, but no checkpoint covers them yet.
    expect(memory.commits).toHaveLength(0);
    parts.checkpoint({ section: 'files', prefix: 0 });
    await parts.finish();

    expect(memory.commits).toHaveLength(1);
    expect(memory.commits[0].parts.map((item) => item.part.index)).toEqual([1, 2, 3, 4]);
    for (let index = 1; index <= 4; index += 1) {
      await expect(zipNames(memory.bytes(index))).resolves.toEqual([`root/database/t/${index - 1}.jsonl`]);
    }
  });

  it('refuses to finish with contents no checkpoint covers', async () => {
    const memory = memoryStore();
    const parts = new ExportPartSequence(1, 'root', 300, memory.store);
    await parts.add([blob('a.txt', 10)]);

    await expect(parts.finish()).rejects.toThrow('no checkpoint accounts for');
  });

  it('records stored files that are gone instead of failing', async () => {
    const memory = memoryStore();
    const parts = new ExportPartSequence(1, 'root', 300, memory.store);
    await parts.add([
      textEntry('activity.json', '{}'),
      { path: 'photos/01.jpg', size: 10, compress: false, data: () => Promise.resolve(undefined) },
    ]);
    parts.checkpoint({ section: 'done' });
    await parts.finish();

    const [finished] = memory.commits[0].parts;
    expect(finished.missing).toEqual(['photos/01.jpg']);
    expect(finished.files.map((file) => file.path)).toEqual(['activity.json']);
    expect(finished.files[0].sha256).toBe(sha256(new TextEncoder().encode('{}')));
  });

  it('compresses text of any size and reads it back', async () => {
    const memory = memoryStore(1024 * 1024);
    const parts = new ExportPartSequence(1, 'root', 64 * 1024 * 1024, memory.store);
    // Random digits come out larger than several deflate chunks.
    const digits = Array.from({ length: 200_000 }, () => Math.floor(Math.random() * 1e9)).join(',');
    const entries = [textEntry('large.csv', digits), textEntry('empty.jsonl', ''), blob('photo.jpg', 100)];
    await parts.add(entries);
    parts.checkpoint({ section: 'done' });
    await parts.finish();

    const bytes = memory.bytes(1);
    expect(bytes.length).toBeLessThan(digits.length * 0.6);
    const files = await readZip(bytes);
    for (const { path, data } of entries) {
      expect(Buffer.from(files.get(`root/${path}`)!).equals(data as Uint8Array), path).toBe(true);
    }
  });

  it('adds forced entries to a full part', async () => {
    const memory = memoryStore();
    const parts = new ExportPartSequence(1, 'root', 100, memory.store);
    await parts.add([blob('a.txt', 90)]);
    parts.checkpoint({ section: 'files', prefix: 1 });
    await expect(parts.add([blob('b.txt', 90)])).resolves.toBe(false);
    await expect(parts.add([textEntry('manifest.json', '{}')], { force: true })).resolves.toBe(true);
    parts.checkpoint({ section: 'done' });
    await parts.finish();

    await expect(zipNames(memory.bytes(1))).resolves.toEqual(['root/a.txt', 'root/manifest.json']);
  });
});
