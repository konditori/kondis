import { type Entry, type FileEntry, Reader, Uint8ArrayWriter, ZipReader } from '@zip.js/zip.js';
import { type InflateRaw, type ZlibOptions, crc32, createInflateRaw, gunzipSync, inflateRawSync } from 'node:zlib';

import { ACTIVITY_FILE_EXTENSIONS, IMAGE_FILE_EXTENSIONS, VIDEO_FILE_EXTENSIONS } from 'src/config/upload-formats';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import type { TakeoutActivityMetadataDto, TakeoutManualItemDto } from 'src/dtos/upload.dto';
import { ActivityType } from 'src/enum';

export type TakeoutLimits = {
  activityBytes: number;
  entries: number;
  entryBytes: number;
  ratio: number;
  manifestBytes: number;
  manifestRows: number;
  imageBytes: number;
  avatarBytes: number;
  videoBytes: number;
};

export const TAKEOUT_LIMITS: TakeoutLimits = {
  activityBytes: UPLOAD_LIMITS.activityFileBytes,
  entries: UPLOAD_LIMITS.takeoutArchiveEntries,
  entryBytes: UPLOAD_LIMITS.zipEntryBytes,
  ratio: UPLOAD_LIMITS.zipCompressionRatio,
  manifestBytes: UPLOAD_LIMITS.manifestBytes,
  manifestRows: UPLOAD_LIMITS.manifestRows,
  imageBytes: UPLOAD_LIMITS.imageFileBytes,
  avatarBytes: UPLOAD_LIMITS.avatarFileBytes,
  videoBytes: UPLOAD_LIMITS.videoFileBytes,
};

// A photo or, with kind 'video', a video of an activity.
export type TakeoutPhotoItem = { entryName: string; caption: string; sortOrder: number; kind?: 'video' };
export type TakeoutActivityItem = TakeoutActivityMetadataDto & {
  kind: 'activity';
  photos: TakeoutPhotoItem[];
  entryName: string;
  gzip: boolean;
};
export type TakeoutManualItem = TakeoutManualItemDto & { photos: TakeoutPhotoItem[] };
export type TakeoutItem = TakeoutActivityItem | TakeoutManualItem;

export type TakeoutProfile = {
  firstName?: string;
  lastName?: string;
  avatar?: FileEntry;
};

export type ScannedTakeout = {
  items: TakeoutItem[];
  extractionErrors: number;
  skippedVideos: number;
  entries: Map<string, FileEntry>;
  profile: TakeoutProfile;
};

// zip.js reads an entry in several small pieces, and each piece would be a request to storage. The archive is read in
// larger windows instead, which also hold the entries that lie next to it. A few are kept, for as many entries as are
// unpacked at once.
const READ_WINDOW_BYTES = 1024 * 1024;
const READ_WINDOWS_KEPT = 8;

const DEFLATE = 8;

/**
A zip.js reader over an archive stored as fixed-size chunks: `read(index, start, length)` returns bytes of chunk
`index`. A range that spans two chunks is read from both.
*/
export class ChunkedArchiveReader extends Reader<undefined> {
  private readonly windows = new Map<number, Promise<Uint8Array>>();

  constructor(
    size: number,
    private readonly chunkSize: number,
    private readonly read: (index: number, start: number, length: number) => Promise<Uint8Array>,
  ) {
    super(undefined);
    this.size = size;
  }

  override init(): Promise<void> {
    return Promise.resolve();
  }

  override async readUint8Array(offset: number, length: number): Promise<Uint8Array> {
    const end = Math.min(offset + length, this.size);
    if (end <= offset) {
      return new Uint8Array(0);
    }
    const result = new Uint8Array(end - offset);
    let position = offset;
    while (position < end) {
      const chunkStart = Math.floor(position / this.chunkSize) * this.chunkSize;
      const windowStart = chunkStart + Math.floor((position - chunkStart) / READ_WINDOW_BYTES) * READ_WINDOW_BYTES;
      const window = await this.window(windowStart, chunkStart);
      const from = position - windowStart;
      const bytes = window.subarray(from, Math.min(window.length, from + end - position));
      result.set(bytes, position - offset);
      position += bytes.length;
    }
    return result;
  }

  // The window that starts at `start`, in the chunk that starts at `chunkStart`. Reads that need it at the same time
  // share it, and the one used longest ago makes room for a new one.
  private window(start: number, chunkStart: number): Promise<Uint8Array> {
    const known = this.windows.get(start);
    this.windows.delete(start);
    const window = known ?? this.readWindow(start, chunkStart);
    this.windows.set(start, window);
    if (this.windows.size > READ_WINDOWS_KEPT) {
      this.windows.delete(this.windows.keys().next().value!);
    }
    return window;
  }

  private async readWindow(start: number, chunkStart: number): Promise<Uint8Array> {
    const length = Math.min(READ_WINDOW_BYTES, chunkStart + this.chunkSize - start, this.size - start);
    try {
      const bytes = await this.read(chunkStart / this.chunkSize, start - chunkStart, length);
      if (bytes.length !== length) {
        throw new Error('The uploaded takeout is incomplete');
      }
      return bytes;
    } catch (error) {
      // A read that failed is tried again by whoever asks next.
      this.windows.delete(start);
      throw error;
    }
  }
}

export const openArchive = (reader: Reader<unknown>): ZipReader<unknown> =>
  // The server decompresses inline; zip.js would otherwise try to start web workers.
  new ZipReader(reader, { checkCrc32: true, strictness: 'strict', useWebWorkers: false });

/**
Read the archive's manifests and list what to import. Entry payloads stay in the archive until they are needed.
*/
export async function scanTakeout(
  zip: ZipReader<unknown>,
  limits: TakeoutLimits = TAKEOUT_LIMITS,
): Promise<ScannedTakeout> {
  const { files, entries } = await readArchiveEntries(zip, limits);
  return scanStravaTakeout(files, entries, limits);
}

/**
The archive's files, by name, once the archive as a whole is found safe.
*/
export async function readArchiveEntries(
  zip: ZipReader<unknown>,
  limits: TakeoutLimits = TAKEOUT_LIMITS,
): Promise<{ files: FileEntry[]; entries: Map<string, FileEntry> }> {
  const all = await zip.getEntries({ strictness: 'strict', filenameValidation: 'strict' });
  validateArchiveEntries(all, limits);
  const files = all.filter((entry): entry is FileEntry => !entry.directory);
  return { files, entries: new Map(files.map((entry) => [entry.filename, entry])) };
}

export async function scanStravaTakeout(
  files: readonly FileEntry[],
  entries: Map<string, FileEntry>,
  limits: TakeoutLimits = TAKEOUT_LIMITS,
): Promise<ScannedTakeout> {
  const manifestNames = files
    .map((entry) => entry.filename)
    .filter((name) => name === 'activities.csv' || name.endsWith('/activities.csv'));
  if (manifestNames.length !== 1) {
    throw new Error(
      manifestNames.length === 0
        ? 'The archive has no activities.csv. Choose the .zip Strava emailed you, without unpacking it.'
        : 'The archive contains more than one activities.csv',
    );
  }
  const manifestName = manifestNames[0];
  const root = manifestName.slice(0, -'activities.csv'.length);
  const rows = parseCsv(await readText(entries.get(manifestName)!, limits));
  const headers = rows.shift();
  if (!headers) {
    throw new Error('activities.csv is empty');
  }
  if (rows.length > limits.manifestRows) {
    throw new Error('activities.csv contains too many rows');
  }
  if (!headers.includes('Filename')) {
    throw new Error('activities.csv does not contain a Filename column');
  }
  const mediaEntry = entries.get(`${root}media.csv`);
  const mediaRows = mediaEntry ? parseCsv(await readText(mediaEntry, limits)) : [];
  if (mediaRows.length > limits.manifestRows + 1) {
    throw new Error('media.csv contains too many rows');
  }
  const { items, extractionErrors } = scanActivities(rows, headers, root, entries, mediaRows);
  const attached = new Set(items.flatMap((item) => item.photos.map((photo) => photo.entryName)));
  return {
    items,
    extractionErrors,
    // Videos that belong to no activity.
    skippedVideos: files.filter(
      (entry) => VIDEO_FILE_EXTENSIONS.has(extension(entry.filename)) && !attached.has(entry.filename),
    ).length,
    entries,
    profile: await readProfile(files, entries, root, limits),
  };
}

async function readProfile(
  files: readonly FileEntry[],
  entries: Map<string, FileEntry>,
  root: string,
  limits: TakeoutLimits,
): Promise<TakeoutProfile> {
  const profile: TakeoutProfile = {};
  const csv = entries.get(`${root}profile.csv`);
  if (csv) {
    const [headers, row] = parseCsv(await readText(csv, limits));
    const firstName = row?.[headers?.indexOf('First Name') ?? -1]?.trim();
    const lastName = row?.[headers?.indexOf('Last Name') ?? -1]?.trim();
    if (firstName && lastName) {
      profile.firstName = firstName;
      profile.lastName = lastName;
    }
  }
  profile.avatar = files.find(
    (entry) =>
      entry.filename.startsWith(root) &&
      /^profile\.[^/]+$/i.test(entry.filename.slice(root.length)) &&
      IMAGE_FILE_EXTENSIONS.has(extension(entry.filename)),
  );
  return profile;
}

/**
Reject archives that are unsafe as a whole: odd or duplicate paths, encryption, links, impossible sizes. Size and
ratio limits apply to the entries that are read, so a takeout full of large videos still imports.
*/
export function validateArchiveEntries(entries: readonly Entry[], limits: TakeoutLimits = TAKEOUT_LIMITS): void {
  if (entries.length > limits.entries) {
    throw new Error(`The archive contains too many entries (maximum ${limits.entries})`);
  }
  const names = new Set<string>();
  for (const entry of entries) {
    const name = entry.filename;
    if (!isSafePath(name) || names.has(name)) {
      throw new Error(`The archive contains an unsafe or duplicate entry path: ${name}`);
    }
    names.add(name);
    if (entry.directory) {
      continue;
    }
    if (entry.encrypted) {
      throw new Error(`ZIP entry is encrypted: ${name}`);
    }
    if (entry.symlink) {
      throw new Error(`ZIP entry is a symbolic link: ${name}`);
    }
    if (
      !Number.isSafeInteger(entry.compressedSize) ||
      !Number.isSafeInteger(entry.uncompressedSize) ||
      entry.compressedSize < 0 ||
      entry.uncompressedSize < 0
    ) {
      throw new Error(`ZIP entry has an invalid size: ${name}`);
    }
  }
}

const mebibytes = (bytes: number): number => Math.round(bytes / (1024 * 1024));

function checkEntry(entry: FileEntry, maximum: number, limits: TakeoutLimits): void {
  if (entry.uncompressedSize > Math.min(maximum, limits.entryBytes)) {
    throw new Error(`${entry.filename} exceeds the ${mebibytes(Math.min(maximum, limits.entryBytes))} MiB size limit`);
  }
  const ratio =
    entry.compressedSize === 0
      ? entry.uncompressedSize === 0
        ? 1
        : Infinity
      : entry.uncompressedSize / entry.compressedSize;
  if (ratio > limits.ratio) {
    throw new Error(`${entry.filename} exceeds the ${limits.ratio}:1 compression ratio limit`);
  }
}

// The entry's bytes, after checking its declared size and compression ratio; the CRC32 is checked as well.
export async function readEntry(entry: FileEntry, maximum: number, limits: TakeoutLimits = TAKEOUT_LIMITS) {
  checkEntry(entry, maximum, limits);
  // zip.js unpacks in small pieces, which is slow for an entry that is held in memory anyway. It still reads what is
  // not deflated, and an entry that takes more room packed than it may take unpacked.
  if (entry.compressionMethod === DEFLATE && entry.compressedSize <= Math.min(maximum, limits.entryBytes)) {
    return inflateEntry(entry, await entry.getData(new Uint8ArrayWriter(), { passThrough: true }));
  }
  const bytes = await entry.getData(new Uint8ArrayWriter(), { checkCrc32: true });
  if (bytes.length > maximum) {
    throw new Error(`${entry.filename} exceeds its size limit`);
  }
  return bytes;
}

// Accepts what zip.js accepts: one deflate stream that fills the entry and gives the declared size and CRC32.
function inflateEntry(entry: FileEntry, compressed: Uint8Array): Uint8Array {
  try {
    // The output limit has to be at least 1.
    const { bytes, consumed } = unpack(inflateRawSync, compressed, Math.max(1, entry.uncompressedSize));
    if (consumed === compressed.length && bytes.length === entry.uncompressedSize && crc32(bytes) === entry.crc32) {
      return bytes;
    }
  } catch (error) {
    throw new Error(`${entry.filename} is damaged`, { cause: error });
  }
  throw new Error(`${entry.filename} is damaged`);
}

/**
Unpacks in one go, to at most `maximum` bytes. zlib ignores bytes that follow the compressed data, so the caller
compares `consumed` with what it gave.
*/
function unpack(
  method: typeof inflateRawSync | typeof gunzipSync,
  compressed: Uint8Array,
  maximum: number,
): { bytes: Uint8Array; consumed: number } {
  const options: ZlibOptions = { info: true, maxOutputLength: maximum };
  // The types leave out what `info` changes about the result.
  const { buffer, engine } = method(compressed, options) as unknown as { buffer: Uint8Array; engine: InflateRaw };
  return { bytes: buffer, consumed: engine.bytesWritten };
}

/**
An entry too large to hold in memory, such as a video, as a stream of its expanded bytes. The CRC is checked at the
end, so a damaged entry fails the stream.
*/
export function streamEntry(
  entry: FileEntry,
  maximum: number,
  limits: TakeoutLimits = TAKEOUT_LIMITS,
): ReadableStream<Uint8Array> {
  checkEntry(entry, maximum, { ...limits, entryBytes: Math.max(limits.entryBytes, maximum) });
  // The stream calls start() as it is made, so this is set before anything can fail.
  let stream: TransformStreamDefaultController<Uint8Array> | undefined;
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({
    start(controller) {
      stream = controller;
    },
  });
  const deflated = entry.compressionMethod === DEFLATE;
  entry
    .getData(writable, deflated ? { passThrough: true } : { checkCrc32: true })
    .catch((error: unknown) => stream?.error(error));
  return deflated ? readable.pipeThrough(inflateStream(entry)) : readable;
}

/**
Unpacks a deflated entry as its bytes arrive, and fails unless they are one deflate stream that gives the declared
size and CRC32. zip.js would leave the unpacking to the runtime's DecompressionStream. That one takes in everything it
is given in workerd, however little is read from it, so a video that is stored slowly would end up in memory whole.
*/
function inflateStream(entry: FileEntry): TransformStream<Uint8Array, Uint8Array> {
  const inflate = createInflateRaw({ chunkSize: 64 * 1024 });
  let unpacked: Buffer[] = [];
  let size = 0;
  let sum = 0;
  let ended = false;
  let failure: Error | undefined;
  // Ends the wait for the bytes given last. zlib leaves a write unanswered when it fails or finds its stream ended.
  let wake: (() => void) | undefined;
  const settled = (start: () => void) =>
    new Promise<void>((resolve) => {
      wake = resolve;
      start();
    });
  const damaged = () => new Error(`${entry.filename} is damaged`, { cause: failure });
  const pass = (controller: TransformStreamDefaultController<Uint8Array>) => {
    for (const bytes of unpacked) {
      sum = crc32(bytes, sum);
      controller.enqueue(bytes);
    }
    unpacked = [];
  };
  inflate.on('data', (bytes: Buffer) => {
    size += bytes.length;
    unpacked.push(bytes);
  });
  inflate.on('end', () => {
    ended = true;
    wake?.();
  });
  inflate.on('error', (error) => {
    failure = error;
    wake?.();
  });
  return new TransformStream({
    async transform(chunk, controller) {
      await settled(() => inflate.write(chunk, () => wake?.()));
      // An end before the entry's last byte means that something follows the deflate stream.
      if (failure || ended || size > entry.uncompressedSize) {
        throw damaged();
      }
      pass(controller);
    },
    async flush(controller) {
      await settled(() => inflate.end());
      pass(controller);
      if (failure || size !== entry.uncompressedSize || sum !== entry.crc32) {
        throw damaged();
      }
    },
  });
}

async function readText(entry: FileEntry, limits: TakeoutLimits): Promise<string> {
  return decodeCsvText(await readEntry(entry, limits.manifestBytes, limits));
}

// An activity file, expanded from its .gz when Strava compressed it.
export async function readActivity(
  item: TakeoutActivityItem,
  entry: FileEntry,
  limits: TakeoutLimits = TAKEOUT_LIMITS,
): Promise<Uint8Array> {
  const bytes = await readEntry(entry, item.gzip ? limits.entryBytes : limits.activityBytes, limits);
  return item.gzip ? gunzip(bytes, limits) : bytes;
}

export function gunzip(compressed: Uint8Array, limits: TakeoutLimits = TAKEOUT_LIMITS): Uint8Array {
  let bytes: Uint8Array;
  try {
    const unpacked = unpack(gunzipSync, compressed, limits.activityBytes);
    bytes = unpacked.bytes;
    // zlib joins the members of a file that has several. The last four bytes hold the size of the last one alone, so
    // they give that away. Only empty members before the last one pass, and those add nothing.
    const { buffer, byteOffset, byteLength } = compressed;
    const size = new DataView(buffer, byteOffset, byteLength).getUint32(byteLength - 4, true);
    if (unpacked.consumed !== compressed.length || size !== bytes.length) {
      throw new Error('Bytes follow the compressed data');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new Error(`GZIP activity exceeds the ${mebibytes(limits.activityBytes)} MiB expanded size limit`, {
        cause: error,
      });
    }
    throw new Error('The activity file is not valid GZIP', { cause: error });
  }
  if (bytes.length / compressed.length > limits.ratio) {
    throw new Error(`GZIP activity exceeds the ${limits.ratio}:1 compression ratio limit`);
  }
  return bytes;
}

export const isSafePath = (value: string): boolean => {
  const path = value.endsWith('/') ? value.slice(0, -1) : value;
  return (
    Boolean(path) &&
    !path.includes('\\') &&
    !path.includes('\0') &&
    !path.startsWith('/') &&
    !/^[a-zA-Z]:/.test(path) &&
    path.split('/').every((part) => !['', '.', '..'].includes(part))
  );
};

export function decodeCsvText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/**
 * Strava writes "Activity Date" in UTC without saying so ("Jan 3, 2030, 12:00:00 PM").
 * Parsing it as written would read it in the server's own time zone.
 */
export function activityDate(text: string): Date {
  const trimmed = text.trim();
  if (!trimmed || /(?:z|utc|gmt|[+-]\d{2}:?\d{2})$/i.test(trimmed)) {
    return new Date(trimmed);
  }
  const written = new Date(`${trimmed} UTC`);
  return Number.isNaN(written.valueOf()) ? new Date(`${trimmed}Z`) : written;
}

export function scanActivities(
  rows: string[][],
  headers: string[],
  root: string,
  entries: ReadonlyMap<string, unknown>,
  mediaRows: string[][],
): { items: TakeoutItem[]; extractionErrors: number } {
  const column = (name: string, occurrence = 0): number => {
    let found = 0;
    for (const [index, header] of headers.entries()) {
      if (header === name && found++ === occurrence) {
        return index;
      }
    }
    return -1;
  };
  const value = (row: string[], name: string, occurrence = 0): string => row[column(name, occurrence)]?.trim() ?? '';
  const number = (row: string[], name: string, occurrence = 0): number | null => {
    const raw = value(row, name, occurrence);
    if (!raw) {
      return null;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const captionHeaders = mediaRows[0] ?? [];
  const captions = new Map(
    mediaRows
      .slice(1)
      .map((row) => [
        row[captionHeaders.indexOf('Media Filename')],
        row[captionHeaders.indexOf('Media Caption')] ?? '',
      ]),
  );
  const items: TakeoutItem[] = [];
  const referenced = new Set<string>();
  let extractionErrors = 0;
  for (const [index, row] of rows.entries()) {
    if (row.every((field) => !field.trim())) {
      continue;
    }
    const rowNumber = index + 2;
    const filename = value(row, 'Filename');
    const name = clip(value(row, 'Activity Name'), 200) || null;
    const description = clip(value(row, 'Activity Description'), 10_000) || null;
    const sport = activityType(value(row, 'Activity Type'));
    const tags = ['true', '1', 'yes'].includes(value(row, 'Commute').toLowerCase()) ? ['commute'] : [];
    const photos: TakeoutPhotoItem[] = [];
    for (const path of new Set(
      value(row, 'Media')
        .split('|')
        .map((path) => path.trim())
        .filter(Boolean),
    )) {
      const video = VIDEO_FILE_EXTENSIONS.has(extension(path));
      if (!video && !IMAGE_FILE_EXTENSIONS.has(extension(path))) {
        continue;
      }
      if (!isSafePath(path) || !entries.has(root + path) || photos.length >= 100) {
        extractionErrors += 1;
        continue;
      }
      photos.push({
        entryName: root + path,
        caption: clip(captions.get(path) ?? '', 10_000),
        sortOrder: photos.length,
        ...(video && { kind: 'video' as const }),
      });
    }
    if (!filename) {
      const startedAt = activityDate(value(row, 'Activity Date'));
      const elapsedTime = number(row, 'Elapsed Time');
      if (Number.isNaN(startedAt.valueOf()) || elapsedTime === null || elapsedTime < 0) {
        extractionErrors += 1;
        continue;
      }
      const movingTime = number(row, 'Moving Time');
      const sourceId = clip(value(row, 'Activity ID') || `row:${rowNumber}`, 512);
      items.push({
        photos,
        itemKey: `manual:${sourceId}`,
        kind: 'manual',
        sourceId,
        name,
        description,
        sport: (sport ?? 'other') as TakeoutManualItem['sport'],
        tags: tags as TakeoutManualItem['tags'],
        startedAt: startedAt.toISOString(),
        elapsedTime: Math.round(elapsedTime),
        movingTime: movingTime === null || movingTime < 0 ? null : Math.round(movingTime),
        distance: number(row, 'Distance', 1),
        elevationGain: number(row, 'Elevation Gain'),
        elevationLoss: number(row, 'Elevation Loss'),
        avgSpeed: number(row, 'Average Speed'),
        maxSpeed: number(row, 'Max Speed'),
        avgHr: number(row, 'Average Heart Rate'),
        maxHr: number(row, 'Max Heart Rate'),
        calories: number(row, 'Calories'),
      });
      continue;
    }
    if (!isSafePath(filename)) {
      extractionErrors += 1;
      continue;
    }
    const gzip = filename.toLowerCase().endsWith('.gz');
    const originalName = filename.split('/').at(-1)!.replace(/\.gz$/i, '');
    if (!ACTIVITY_FILE_EXTENSIONS.has(extension(originalName))) {
      continue;
    }
    const entryName = `${root}${filename}`;
    if (!entries.has(entryName) || referenced.has(entryName)) {
      extractionErrors += 1;
      continue;
    }
    referenced.add(entryName);
    items.push({
      photos,
      itemKey: `activity:${entryName}`,
      kind: 'activity',
      originalName,
      name,
      description,
      sport: sport as TakeoutActivityItem['sport'],
      tags: tags as TakeoutActivityItem['tags'],
      entryName,
      gzip,
    });
  }
  return { items, extractionErrors };
}

export function parseCsv(input: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];
    if (quoted) {
      if (character === '"' && input[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
      continue;
    }
    if (character === '"' && field.length === 0) {
      quoted = true;
    } else if (character === ',') {
      row.push(field);
      field = '';
    } else if (character === '\n') {
      row.push(field.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += character;
    }
  }
  if (quoted) {
    throw new Error('CSV contains an unterminated quoted field');
  }
  if (field.length > 0 || row.length > 0) {
    rows.push([...row, field.replace(/\r$/, '')]);
  }
  if (rows[0]?.[0]?.codePointAt(0) === 0xfe_ff) {
    rows[0][0] = rows[0][0].slice(1);
  }
  return rows;
}

const clip = (value: string, length: number): string => (value.length > length ? value.slice(0, length) : value);

export const extension = (name: string): string => `.${name.split('.').at(-1)?.toLowerCase() ?? ''}`;

export const IMAGE_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.avif': 'image/avif',
};

export function activityType(value: string): string | undefined {
  const normalized = value
    .replaceAll(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '');
  const aliases: Record<string, string> = {
    running: 'run',
    cycling: 'ride',
    biking: 'ride',
    hiking: 'hike',
    walking: 'walk',
    swimming: 'swim',
    roller_skiing: 'roller_ski',
    nordic_skiing: 'cross_country_ski',
    alpine_skiing: 'alpine_ski',
    mountain_biking: 'mountain_bike_ride',
    e_biking: 'e_bike_ride',
    trail_running: 'trail_run',
  };
  return aliases[normalized] ?? (KNOWN_ACTIVITY_TYPES.has(normalized) ? normalized : 'other');
}

const KNOWN_ACTIVITY_TYPES: ReadonlySet<string> = new Set(Object.values(ActivityType));
