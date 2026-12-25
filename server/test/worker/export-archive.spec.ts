import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { describe, expect, it } from 'vitest';

import { ExportPartSequence } from 'src/export/archive';
import { ChunkedObjectWriter } from 'src/export/chunked-object';
import { textEntry } from 'src/export/format';

describe('Worker export archive', () => {
  it('writes a zip part that reads back, with its SHA-256', async () => {
    const chunks: Uint8Array[] = [];
    const digests: string[] = [];
    const parts = new ExportPartSequence(1, 'root', 1024 * 1024 * 1024, {
      open: () =>
        new ChunkedObjectWriter((index, bytes) => {
          chunks[index] = bytes;
          return Promise.resolve();
        }),
      commit: (finished) => {
        digests.push(...finished.map(({ part }) => part.sha256));
        return Promise.resolve();
      },
    });
    const text = Array.from({ length: 20_000 }, (_, index) => Math.sin(index)).join('\n');
    await parts.add([textEntry('streams.csv', text)]);
    parts.checkpoint({ section: 'done' });
    await parts.finish();

    const zip = Buffer.concat(chunks);
    const digest = await crypto.subtle.digest('SHA-256', zip);
    expect(digests).toEqual([Buffer.from(digest).toString('hex')]);
    const reader = new ZipReader(new Uint8ArrayReader(zip), { useWebWorkers: false, checkCrc32: true });
    const [entry] = await reader.getEntries();
    if (!entry || entry.directory) {
      throw new Error('The part holds no file');
    }
    const contents = await entry.getData(new Uint8ArrayWriter());
    expect(entry.filename).toBe('root/streams.csv');
    expect(new TextDecoder().decode(contents) === text).toBe(true);
    await reader.close();
  });

  it('answers others while a stored file is copied', async () => {
    const size = 4 * 1024 * 1024;
    const pieceSize = 4096;
    let left = size;
    const file = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (left === 0) {
          controller.close();
          return;
        }
        left -= pieceSize;
        controller.enqueue(new Uint8Array(pieceSize).fill(7));
      },
    });
    const parts = new ExportPartSequence(1, 'root', 1024 * 1024 * 1024, {
      open: () => new ChunkedObjectWriter(() => Promise.resolve()),
      commit: () => Promise.resolve(),
    });
    let turns = 0;
    const others = setInterval(() => {
      turns += 1;
    }, 0);
    await parts.add([{ path: 'video.mp4', size, compress: false, data: () => Promise.resolve(file) }]);
    clearInterval(others);
    expect(turns).toBeGreaterThan(10);
  });
});
