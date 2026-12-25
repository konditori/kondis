import { BlobWriter, TextReader, Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';
import { randomBytes } from 'node:crypto';
import { deflateRawSync, gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';

import {
  ChunkedArchiveReader,
  TAKEOUT_LIMITS,
  type TakeoutActivityItem,
  activityDate,
  decodeCsvText,
  gunzip,
  openArchive,
  parseCsv,
  readActivity,
  readEntry,
  scanActivities,
  scanTakeout,
  streamEntry,
  validateArchiveEntries,
} from 'src/takeout/strava-archive';
import {
  DAMAGED_ENTRIES,
  DAMAGED_GZIPS,
  EMPTY_STORED_BLOCK,
  SOUND_ENTRIES,
  zipEntry,
} from 'test/utils/takeout-entries';

type Contents = Record<string, string | Uint8Array>;

const makeZip = async (files: Contents, options: { zip64?: boolean; level?: number } = {}): Promise<Uint8Array> => {
  const writer = new ZipWriter(new BlobWriter('application/zip'), { useWebWorkers: false, zip64: options.zip64 });
  for (const [name, contents] of Object.entries(files)) {
    await writer.add(name, typeof contents === 'string' ? new TextReader(contents) : new Uint8ArrayReader(contents), {
      level: options.level,
    });
  }
  const archive = await writer.close();
  return new Uint8Array(await archive.arrayBuffer());
};

// An archive split into chunks the way the server stores an upload, read back through the chunked reader.
const chunked = (bytes: Uint8Array, chunkSize: number) => {
  const reads: Array<[number, number, number]> = [];
  const reader = new ChunkedArchiveReader(bytes.length, chunkSize, (index, start, length) => {
    reads.push([index, start, length]);
    const chunk = bytes.subarray(index * chunkSize, (index + 1) * chunkSize);
    return Promise.resolve(chunk.slice(start, start + length));
  });
  return { zip: openArchive(reader), reads, reader };
};

const TAKEOUT: Contents = {
  'export/activities.csv': [
    'Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Distance,Filename,Media,Commute,Distance',
    '1,"Jan 1, 2030, 7:00:00 AM",Morning run,Run,1800,5.0,activities/1.fit.gz,media/a.jpg,false,5000',
    '2,2030-01-02T12:00:00Z,"Lunch walk, Å",Walk,600,1.0,,,true,1000',
  ].join('\n'),
  'export/media.csv': 'Media Filename,Media Caption\nmedia/a.jpg,Sunrise\n',
  'export/profile.csv': 'First Name,Last Name\nAnna,Andersson\n',
  'export/activities/1.fit.gz': gzipSync(Buffer.from('fit bytes')),
  'export/media/a.jpg': 'jpeg bytes',
  'export/media/clip.mp4': 'video bytes',
};

describe('ChunkedArchiveReader', () => {
  it('reads a range that spans chunk boundaries', async () => {
    const bytes = Uint8Array.from({ length: 50 }, (_, index) => index);
    const { reader, reads } = chunked(bytes, 16);

    await expect(reader.readUint8Array(10, 30)).resolves.toEqual(bytes.slice(10, 40));
    // Each chunk is smaller than the window the reader keeps, so it is read whole.
    expect(reads).toEqual([
      [0, 0, 16],
      [1, 0, 16],
      [2, 0, 16],
    ]);
  });

  it('serves neighbouring reads, also at the same time, from one request', async () => {
    const bytes = Uint8Array.from({ length: 50 }, (_, index) => index);
    const { reader, reads } = chunked(bytes, 64);

    const [first, second] = await Promise.all([reader.readUint8Array(0, 4), reader.readUint8Array(4, 20)]);
    const third = await reader.readUint8Array(40, 10);

    expect([first, second, third]).toEqual([bytes.slice(0, 4), bytes.slice(4, 24), bytes.slice(40)]);
    expect(reads).toEqual([[0, 0, 50]]);
  });

  it('reads a window again after it is dropped for newer ones', async () => {
    const bytes = Uint8Array.from({ length: 160 }, (_, index) => index);
    const { reader, reads } = chunked(bytes, 16);

    for (let chunk = 0; chunk < 10; chunk++) {
      await expect(reader.readUint8Array(chunk * 16, 1)).resolves.toEqual(bytes.slice(chunk * 16, chunk * 16 + 1));
    }
    await expect(reader.readUint8Array(144, 16)).resolves.toEqual(bytes.slice(144));
    expect(reads).toHaveLength(10);
    await expect(reader.readUint8Array(0, 16)).resolves.toEqual(bytes.slice(0, 16));
    expect(reads).toHaveLength(11);
  });

  it('tries a window again after a read that failed', async () => {
    const read = vi
      .fn<(index: number, start: number, length: number) => Promise<Uint8Array>>()
      .mockRejectedValueOnce(new Error('storage is away'))
      .mockImplementation((_index, _start, length) => Promise.resolve(new Uint8Array(length)));
    const reader = new ChunkedArchiveReader(20, 16, read);

    await expect(reader.readUint8Array(0, 4)).rejects.toThrow('storage is away');
    await expect(reader.readUint8Array(0, 4)).resolves.toHaveLength(4);
  });

  it('truncates a read past the end and fails on a missing chunk', async () => {
    const bytes = Uint8Array.from({ length: 20 }, (_, index) => index);
    const { reader } = chunked(bytes, 16);
    await expect(reader.readUint8Array(18, 10)).resolves.toEqual(bytes.slice(18));

    const short = new ChunkedArchiveReader(20, 16, () => Promise.resolve(new Uint8Array(0)));
    await expect(short.readUint8Array(0, 4)).rejects.toThrow('incomplete');
  });

  it('scans a whole takeout stored in small chunks', async () => {
    const { zip } = chunked(await makeZip(TAKEOUT), 64);

    const takeout = await scanTakeout(zip);

    expect(takeout.extractionErrors).toBe(0);
    expect(takeout.skippedVideos).toBe(1);
    expect(takeout.profile).toMatchObject({ firstName: 'Anna', lastName: 'Andersson' });
    expect(takeout.items).toEqual([
      expect.objectContaining({
        kind: 'activity',
        itemKey: 'activity:export/activities/1.fit.gz',
        originalName: '1.fit',
        name: 'Morning run',
        sport: 'run',
        tags: [],
        gzip: true,
        photos: [{ entryName: 'export/media/a.jpg', caption: 'Sunrise', sortOrder: 0 }],
      }),
      expect.objectContaining({
        kind: 'manual',
        itemKey: 'manual:2',
        name: 'Lunch walk, Å',
        sport: 'walk',
        tags: ['commute'],
        elapsedTime: 600,
        distance: 1000,
      }),
    ]);
    const activity = takeout.items[0] as TakeoutActivityItem;
    const fit = await readActivity(activity, takeout.entries.get(activity.entryName)!);
    expect(new TextDecoder().decode(fit)).toBe('fit bytes');
    await zip.close();
  });

  it('accepts a ZIP64 archive', async () => {
    const { zip } = chunked(await makeZip({ 'activities.csv': 'Filename\n' }, { zip64: true }), 32);
    await expect(scanTakeout(zip)).resolves.toMatchObject({ items: [] });
  });
});

describe('scanTakeout', () => {
  it('explains an archive without activities.csv', async () => {
    const { zip } = chunked(await makeZip({ 'notes.txt': 'hello' }), 1024);
    await expect(scanTakeout(zip)).rejects.toThrow('no activities.csv');
  });

  it('rejects a truncated archive', async () => {
    const bytes = await makeZip(TAKEOUT);
    const { zip } = chunked(bytes.slice(0, -8), 1024);
    await expect(scanTakeout(zip)).rejects.toThrow();
  });

  it('rejects an entry whose payload fails its CRC32 check', async () => {
    const bytes = await makeZip({ 'activities/run.gpx': '0123456789abcdef' }, { level: 0 });
    // The payload follows the 30-byte local header, the name and the extra field.
    const filenameLength = bytes[26] | (bytes[27] << 8);
    const extraLength = bytes[28] | (bytes[29] << 8);
    bytes[30 + filenameLength + extraLength] ^= 0xff;
    const { zip } = chunked(bytes, 1024);
    const [entry] = await zip.getEntries();

    await expect(readEntry(entry as never, 1024)).rejects.toThrow();
  });

  it('streams a large entry and fails the stream when its CRC32 check fails', async () => {
    const good = await makeZip({ 'media/clip.mp4': 'video bytes' }, { level: 0 });
    const [entry] = await chunked(good, 1024).zip.getEntries();
    await expect(new Response(streamEntry(entry as never, 1024)).text()).resolves.toBe('video bytes');

    const bad = await makeZip({ 'media/clip.mp4': 'video bytes' }, { level: 0 });
    const filenameLength = bad[26] | (bad[27] << 8);
    const extraLength = bad[28] | (bad[29] << 8);
    bad[30 + filenameLength + extraLength] ^= 0xff;
    const [damaged] = await chunked(bad, 1024).zip.getEntries();
    await expect(new Response(streamEntry(damaged as never, 1024)).text()).rejects.toThrow();
  });
});

describe('streamEntry', () => {
  it.each(SOUND_ENTRIES)('streams %s', async (_, make) => {
    const { entry, contents } = await make();
    const bytes = Buffer.from(await new Response(streamEntry(entry, 1_000_000)).arrayBuffer());
    expect(bytes.equals(contents)).toBe(true);
  });

  it.each(DAMAGED_ENTRIES)('refuses %s', async (_, make) => {
    const { entry } = await make();
    await expect(new Response(streamEntry(entry, 1_000_000)).arrayBuffer()).rejects.toThrow();
  });

  it.each([0, 1])('stops when what it is stored in fails halfway (level %i)', async (level) => {
    const { zip } = chunked(await makeZip({ 'clip.mp4': randomBytes(1_000_000) }, { level }), 65_536);
    const [entry] = await zip.getEntries();
    let stored = 0;
    const storage = new WritableStream<Uint8Array>({
      write(bytes) {
        stored += bytes.length;
        if (stored > 300_000) {
          throw new Error('The disk is full');
        }
      },
    });

    await expect(streamEntry(entry as never, 1_000_000).pipeTo(storage)).rejects.toThrow('The disk is full');
    // Anything thrown outside the stream would fail the test run.
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
});

describe('takeout videos', () => {
  it("imports a video an activity lists among its media and counts the ones it doesn't", async () => {
    const { zip } = chunked(
      await makeZip({
        ...TAKEOUT,
        'export/activities.csv': [
          'Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Distance,Filename,Media,Commute,Distance',
          '1,"Jan 1, 2030, 7:00:00 AM",Morning run,Run,1800,5.0,activities/1.fit.gz,media/a.jpg|media/clip.mp4,false,5000',
        ].join('\n'),
        'export/media/stray.mov': 'another video',
      }),
      1024,
    );

    const takeout = await scanTakeout(zip);

    expect(takeout.skippedVideos).toBe(1);
    expect(takeout.items[0]).toMatchObject({
      photos: [
        { entryName: 'export/media/a.jpg', sortOrder: 0 },
        { entryName: 'export/media/clip.mp4', sortOrder: 1, kind: 'video' },
      ],
    });
  });
});

describe('archive limits', () => {
  it.each(['../escape.fit', '/absolute.fit', 'C:/drive.fit', String.raw`a\b.fit`, 'a//b.fit'])(
    'rejects the unsafe path %s',
    (filename) => {
      expect(() =>
        validateArchiveEntries([{ filename, directory: false, compressedSize: 1, uncompressedSize: 1 } as never]),
      ).toThrow('unsafe');
    },
  );

  it('rejects encrypted entries and too many entries', () => {
    const entry = { filename: 'a.fit', directory: false, compressedSize: 1, uncompressedSize: 1, encrypted: true };
    expect(() => validateArchiveEntries([entry as never])).toThrow('encrypted');
    expect(() =>
      validateArchiveEntries(
        [
          { ...entry, encrypted: false },
          { ...entry, filename: 'b.fit', encrypted: false },
        ] as never,
        { ...TAKEOUT_LIMITS, entries: 1 },
      ),
    ).toThrow('too many entries');
  });

  it('refuses to expand a compression bomb it reads, but not one it never opens', async () => {
    const { zip } = chunked(
      await makeZip({ 'activities.csv': 'Filename\n', 'media/huge.mp4': '0'.repeat(1_000_000) }),
      4096,
    );
    await expect(scanTakeout(zip)).resolves.toMatchObject({ items: [], skippedVideos: 1 });

    const entries = await zip.getEntries();
    const bomb = entries.find((entry) => entry.filename === 'media/huge.mp4');
    await expect(readEntry(bomb as never, 2_000_000)).rejects.toThrow('compression ratio');
  });

  it('rejects gzip activities that expand beyond the ratio limit, and corrupt gzip data', () => {
    expect(() => gunzip(gzipSync(Buffer.alloc(1_000_000)))).toThrow('compression ratio');
    expect(() => gunzip(Uint8Array.from([0x1f, 0x8b, 0x08, 0x00, 0xde, 0xad, 0xbe, 0xef, 0x02, 0x03, 0x63]))).toThrow();
    expect(() => gunzip(Uint8Array.of(31, 139, 8, 0))).toThrow('not valid GZIP');
  });
});

// The same cases run inside workerd in test/worker/takeout-archive.spec.ts, as its zlib is not Node's.
describe('unpacking entries', () => {
  it.each(SOUND_ENTRIES)('reads %s', async (_, make) => {
    const { entry, contents } = await make();
    const bytes = await readEntry(entry, 1_000_000);
    expect(Buffer.from(bytes).equals(contents)).toBe(true);
  });

  it.each(DAMAGED_ENTRIES)('refuses %s', async (_, make) => {
    const { entry } = await make();
    await expect(readEntry(entry, 1_000_000)).rejects.toThrow();
  });

  it('stops at the size an entry declares', async () => {
    const entry = await zipEntry(deflateRawSync(Buffer.alloc(1_000_000, 'fit bytes')), Buffer.from('fit bytes'));
    await expect(readEntry(entry, 1_000_000)).rejects.toMatchObject({ cause: { code: 'ERR_BUFFER_TOO_LARGE' } });
  });

  it.each(DAMAGED_GZIPS)('refuses a .gz file with %s', (_, bytes) => {
    expect(() => gunzip(bytes)).toThrow('not valid GZIP');
  });

  it('stops a .gz file at the size limit', () => {
    const contents = Buffer.from(Array.from({ length: 1000 }, (_, index) => index).join(','));
    const limits = { ...TAKEOUT_LIMITS, activityBytes: contents.length };
    expect(gunzip(gzipSync(contents), limits)).toHaveLength(contents.length);
    expect(() => gunzip(gzipSync(contents), { ...limits, activityBytes: contents.length - 1 })).toThrow(
      'expanded size limit',
    );
  });

  it('holds only deflated entries within the size limit in memory while packed', async () => {
    const contents = Buffer.from('fit bytes');
    const packed = deflateRawSync(contents);
    const padding = Buffer.concat(Array.from({ length: 300 }, () => EMPTY_STORED_BLOCK));
    for (const [options, raw, passThrough] of [
      [{}, packed, true],
      [{ compressionMethod: 0 }, contents, undefined],
      // Empty blocks make an entry far larger packed than unpacked, which no size or ratio limit catches.
      [{}, Buffer.concat([padding, packed]), undefined],
    ] as const) {
      const entry = await zipEntry(raw, contents, options);
      const getData = vi.spyOn(entry, 'getData');
      expect(Buffer.from(await readEntry(entry, 1024))).toEqual(contents);
      expect(getData.mock.calls.map(([, given]) => given?.passThrough)).toEqual([passThrough]);
    }
  });
});

describe('Strava CSV and activity metadata', () => {
  it('reads Strava activity dates as UTC whatever the server time zone', () => {
    expect(activityDate('Jan 3, 2030, 12:00:00 PM').toISOString()).toBe('2030-01-03T12:00:00.000Z');
    expect(activityDate('2030-01-03T12:00:00').toISOString()).toBe('2030-01-03T12:00:00.000Z');
    expect(activityDate('2030-01-03T12:00:00+02:00').toISOString()).toBe('2030-01-03T10:00:00.000Z');
    expect(Number.isNaN(activityDate('').valueOf())).toBe(true);
    expect(Number.isNaN(activityDate('not a date').valueOf())).toBe(true);
  });

  it('decodes UTF-8 and rejects other encodings', () => {
    expect(decodeCsvText(new TextEncoder().encode('Hem från cupen'))).toBe('Hem från cupen');
    expect(() => decodeCsvText(Uint8Array.from([0x48, 0xe5, 0x6d]))).toThrow();
  });

  it('preserves quoted Unicode, commas, escaped quotes and line breaks', () => {
    expect(parseCsv('\u{FEFF}Name,Description\r\n"Å, 走る","First\n""second"""\r\n')).toEqual([
      ['Name', 'Description'],
      ['Å, 走る', 'First\n"second"'],
    ]);
    expect(() => parseCsv('Name\n"unfinished')).toThrow('unterminated');
  });

  it('uses the second Distance and keeps missing metrics apart from zero', () => {
    const headers = [
      'Filename',
      'Activity ID',
      'Activity Date',
      'Activity Type',
      'Elapsed Time',
      'Distance',
      'Distance',
      'Moving Time',
      'Calories',
    ];
    const { items, extractionErrors } = scanActivities(
      [
        ['', '100', '2030-01-03T12:00:00Z', 'Walk', '1800', '2.5', '2500', '0', ''],
        ['', '101', 'invalid date', 'Walk', '100', '', '', '', ''],
        ['', '102', '2030-01-03T12:00:00Z', 'Walk', '', '', '', '', ''],
        [''],
      ],
      headers,
      '',
      new Map(),
      [],
    );
    expect(extractionErrors).toBe(2);
    expect(items).toEqual([
      expect.objectContaining({
        kind: 'manual',
        sourceId: '100',
        sport: 'walk',
        elapsedTime: 1800,
        distance: 2500,
        movingTime: 0,
        calories: null,
      }),
    ]);
  });

  it('counts missing and repeated references and ignores unsupported files', () => {
    const scan = scanActivities(
      [
        ['activities/run.fit', 'media/missing.jpg'],
        ['activities/run.fit', ''],
        ['activities/missing.fit', ''],
        ['../unsafe.fit', ''],
        ['activities/unsupported.txt', ''],
      ],
      ['Filename', 'Media'],
      '',
      new Map([['activities/run.fit', {}]]),
      [],
    );
    expect(scan.items).toHaveLength(1);
    expect(scan.extractionErrors).toBe(4);
  });
});
