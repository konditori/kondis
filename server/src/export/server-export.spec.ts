import { describe, expect, it } from 'vitest';

import type { StorageListPage } from 'src/contracts/storage.repository';
import type { ExportPartSequence } from 'src/export/archive';
import { ServerExportWriter } from 'src/export/server-export';
import type { ExportCursor, ExportEntry } from 'src/export/types';
import type { ExportRepository } from 'src/repositories/export.repository';

const photo = (index: number): string => `images/${String(index).padStart(5, '0')}.webp`;
const photos = (count: number): string[] => Array.from({ length: count }, (_, index) => photo(index));

// Stored files that list as R2 and workerd's local store do: in order, at most 1000 a page, from after the cursor.
const memoryFiles = (paths: string[]) => {
  const stored = new Set(paths);
  const listed: { prefix: string; limit?: number }[] = [];
  return {
    stored,
    listed,
    files: {
      read: () => Promise.resolve(new Uint8Array(1)),
      list: (prefix: string, cursor = '', limit = 1000): Promise<StorageListPage> => {
        if (limit > 1000) {
          throw new Error('The store lists at most 1000 files');
        }
        listed.push({ prefix, limit });
        const rest = [...stored].filter((path) => path.startsWith(prefix) && path > cursor).toSorted();
        const page = rest.slice(0, limit);
        return Promise.resolve({
          objects: page.map((path) => ({ path, size: 1 })),
          cursor: rest.length > limit ? page.at(-1) : undefined,
        });
      },
    },
  };
};

// Runs one pass whose part holds `room` files. Returns what it wrote and where the next pass continues.
const runPass = async (files: ReturnType<typeof memoryFiles>['files'], from: ExportCursor, room = Infinity) => {
  const written: string[] = [];
  let cursor = from;
  const parts = {
    add: ([entry]: ExportEntry[]) => {
      if (written.length >= room) {
        return Promise.resolve(false);
      }
      written.push(entry.path.replace(/^files\//, ''));
      return Promise.resolve(true);
    },
    checkpoint: (position: ExportCursor) => {
      cursor = position;
    },
  } as unknown as ExportPartSequence;
  // Only the database section, which these passes are past, reads from the repository.
  await new ServerExportWriter({} as ExportRepository, files, {}).pass(from, parts);
  return { written, cursor };
};

describe('ServerExportWriter files', () => {
  it('lists as many files at a time as the store returns', async () => {
    const { files, listed } = memoryFiles(photos(2500));

    const { written, cursor } = await runPass(files, { section: 'files', prefix: 0 });

    expect(written).toEqual(photos(2500));
    expect(cursor).toEqual({ section: 'done' });
    // Two empty folders, then 2500 photos in three pages.
    expect(listed).toEqual(
      ['activities/', 'avatars/', 'images/', 'images/', 'images/'].map((prefix) => ({ prefix, limit: 1000 })),
    );
  });

  it('continues in the middle of a page while files come and go', async () => {
    const { files, stored } = memoryFiles(photos(2500));
    const first = await runPass(files, { section: 'files', prefix: 2 }, 1300);
    expect(first.written).toEqual(photos(1300));
    expect(first.cursor).toEqual({ section: 'files', prefix: 2, page: photo(999), after: photo(1299) });

    // The file the page starts after, the last one written, the next one and a later one go, and a new one comes.
    for (const index of [999, 1299, 1300, 2000]) {
      stored.delete(photo(index));
    }
    const added = `${photo(1400)}.new`;
    stored.add(added);
    const second = await runPass(files, first.cursor);

    const left = photos(2500).filter((path, index) => index > 1300 && index !== 2000);
    expect(second.written).toEqual([...left, added].toSorted());
    expect(second.cursor).toEqual({ section: 'done' });
  });

  it('continues an export whose position comes from pages of 500 files', async () => {
    const { files } = memoryFiles(photos(2500));

    // 500 files, then 200 of the next page.
    const { written } = await runPass(files, { section: 'files', prefix: 2, page: photo(499), after: photo(699) });

    expect(written).toEqual(photos(2500).slice(700));
  });
});
