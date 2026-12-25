import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { ChunkedArchiveReader, gunzip, openArchive, readEntry, streamEntry } from 'src/takeout/strava-archive';
import { DAMAGED_ENTRIES, DAMAGED_GZIPS, SOUND_ENTRIES, zipEntry } from 'test/utils/takeout-entries';

describe('takeout entries inside workerd', () => {
  it.each(SOUND_ENTRIES)('reads %s', async (_, make) => {
    const { entry, contents } = await make();
    const bytes = await readEntry(entry, 1_000_000);
    expect(Buffer.from(bytes).equals(contents)).toBe(true);
  });

  it.each(DAMAGED_ENTRIES)('refuses %s', async (_, make) => {
    const { entry } = await make();
    await expect(readEntry(entry, 1_000_000)).rejects.toThrow();
  });

  it.each(SOUND_ENTRIES)('streams %s', async (_, make) => {
    const { entry, contents } = await make();
    const bytes = Buffer.from(await new Response(streamEntry(entry, 1_000_000)).arrayBuffer());
    expect(bytes.equals(contents)).toBe(true);
  });

  it.each(DAMAGED_ENTRIES)('refuses to stream %s', async (_, make) => {
    const { entry } = await make();
    await expect(new Response(streamEntry(entry, 1_000_000)).arrayBuffer()).rejects.toThrow();
  });

  it.each([
    ['stored', 0],
    ['deflated', 1],
  ])(
    'unpacks a %s video no faster than it is stored',
    async (_, level) => {
      const mebibyte = 1024 * 1024;
      const video = new Uint8Array(8 * mebibyte);
      for (let offset = 0; offset < video.length; offset += 65_536) {
        crypto.getRandomValues(video.subarray(offset, offset + 65_536));
      }
      const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level });
      await writer.add('clip.mp4', new Uint8ArrayReader(video));
      const archive = await writer.close();
      let unpacked = 0;
      let stored = 0;
      let ahead = 0;
      const reader = new ChunkedArchiveReader(archive.length, archive.length, (_index, start, length) => {
        unpacked += length;
        ahead = Math.max(ahead, unpacked - stored);
        return Promise.resolve(archive.slice(start, start + length));
      });
      const [entry] = await openArchive(reader).getEntries();

      for await (const bytes of streamEntry(entry as never, video.length)) {
        // Storage that takes its time.
        await new Promise((resolve) => setTimeout(resolve, 1));
        stored += bytes.length;
      }

      expect(stored).toBe(video.length);
      expect(ahead).toBeLessThan(4 * mebibyte);
    },
    20_000,
  );

  it('stops at the declared size', async () => {
    const entry = await zipEntry(deflateRawSync(Buffer.alloc(1_000_000, 'fit bytes')), Buffer.from('fit bytes'));
    await expect(readEntry(entry, 1_000_000)).rejects.toMatchObject({ cause: { code: 'ERR_BUFFER_TOO_LARGE' } });
  });

  it.each(DAMAGED_GZIPS)('refuses a .gz file with %s', (_, bytes) => {
    expect(() => gunzip(bytes)).toThrow('not valid GZIP');
  });
});
