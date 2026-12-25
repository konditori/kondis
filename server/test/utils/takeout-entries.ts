import {
  type FileEntry,
  Uint8ArrayReader,
  Uint8ArrayWriter,
  ZipWriter,
  type ZipWriterAddDataOptions,
} from '@zip.js/zip.js';
import { crc32, deflateRawSync, gzipSync } from 'node:zlib';

import { openArchive, readArchiveEntries } from 'src/takeout/strava-archive';

const CONTENTS = Buffer.from(Array.from({ length: 5000 }, (_, index) => `<trkpt lat="${index * 7919}"/>`).join('\n'));
const DEFLATED = deflateRawSync(CONTENTS);
const GZIPPED = gzipSync(CONTENTS);

// A deflate block that gives no bytes and is not the last one.
export const EMPTY_STORED_BLOCK = Buffer.from([0, 0, 0, 0xff, 0xff]);

// `bytes` with the byte at `index` changed. A negative index counts from the end.
const altered = (bytes: Buffer, index: number): Buffer => {
  const copy = Buffer.from(bytes);
  copy[index < 0 ? copy.length + index : index] ^= 0xff;
  return copy;
};

/**
An entry holding `raw` as it is, whose headers say it is `contents` deflated unless `options` say otherwise.
*/
export async function zipEntry(
  raw: Uint8Array,
  contents: Uint8Array,
  options: ZipWriterAddDataOptions = {},
): Promise<FileEntry> {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false });
  await writer.add('activities/1.gpx', new Uint8ArrayReader(raw), {
    passThrough: true,
    compressionMethod: 8,
    uncompressedSize: contents.length,
    crc32: crc32(contents),
    ...options,
  });
  const archive = openArchive(new Uint8ArrayReader(await writer.close()));
  const { files } = await readArchiveEntries(archive);
  return files[0];
}

type EntryCase = [name: string, make: () => Promise<{ entry: FileEntry; contents: Buffer }>];

const entryCase = (name: string, raw: Buffer, contents = CONTENTS, options?: ZipWriterAddDataOptions): EntryCase => [
  name,
  async () => ({ entry: await zipEntry(raw, contents, options), contents }),
];

export const SOUND_ENTRIES: EntryCase[] = [
  entryCase('a deflated entry', DEFLATED),
  entryCase('an empty deflated entry', deflateRawSync(Buffer.alloc(0)), Buffer.alloc(0)),
  entryCase('a stored entry', CONTENTS, CONTENTS, { compressionMethod: 0 }),
];

export const DAMAGED_ENTRIES: EntryCase[] = [
  entryCase('an entry with a wrong CRC32', DEFLATED, CONTENTS, { crc32: 1 }),
  entryCase('an entry that expands to more than it declares', DEFLATED, CONTENTS.subarray(0, -1)),
  entryCase('an entry that expands to less than it declares', DEFLATED, CONTENTS, {
    uncompressedSize: CONTENTS.length + 1,
  }),
  entryCase('an entry that declares no contents but has some', DEFLATED, Buffer.alloc(0)),
  entryCase('a truncated entry', DEFLATED.subarray(0, -10)),
  entryCase('an entry without compressed data', Buffer.alloc(0), Buffer.alloc(0)),
  entryCase('an entry damaged halfway', altered(DEFLATED, DEFLATED.length >> 1)),
  entryCase('an entry with zeros after its data', Buffer.concat([DEFLATED, Buffer.alloc(16)])),
  entryCase('an entry with a second stream after its data', Buffer.concat([DEFLATED, DEFLATED])),
  entryCase('an entry packed with an unsupported method', DEFLATED, CONTENTS, { compressionMethod: 12 }),
];

export const DAMAGED_GZIPS: Array<[name: string, bytes: Buffer]> = [
  ['no contents', Buffer.alloc(0)],
  ['a wrong CRC32', altered(GZIPPED, -8)],
  ['a wrong size', altered(GZIPPED, -1)],
  ['a truncated end', GZIPPED.subarray(0, -4)],
  ['damage halfway', altered(GZIPPED, GZIPPED.length >> 1)],
  ['zeros after its data', Buffer.concat([GZIPPED, Buffer.alloc(512)])],
  ['zeros after an empty member', Buffer.concat([gzipSync(Buffer.alloc(0)), Buffer.alloc(512)])],
  ['a second member', Buffer.concat([GZIPPED, gzipSync(Buffer.from('more'))])],
];
