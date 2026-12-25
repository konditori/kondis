import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { gunzip, readEntry } from 'src/takeout/strava-archive';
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

  it('stops at the declared size', async () => {
    const entry = await zipEntry(deflateRawSync(Buffer.alloc(1_000_000, 'fit bytes')), Buffer.from('fit bytes'));
    await expect(readEntry(entry, 1_000_000)).rejects.toMatchObject({ cause: { code: 'ERR_BUFFER_TOO_LARGE' } });
  });

  it.each(DAMAGED_GZIPS)('refuses a .gz file with %s', (_, bytes) => {
    expect(() => gunzip(bytes)).toThrow('not valid GZIP');
  });
});
