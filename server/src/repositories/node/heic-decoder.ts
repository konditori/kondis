import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Metadata } from 'sharp';

/*
Phones save photos as HEIC, a HEIF file with an HEVC picture in it. Sharp reads the size of such a file, but its
libheif is built without HEVC. heif-dec, from Debian's libheif-examples, does have it. It runs as a program of its own,
so that a hostile file cannot reach this process, and what it may use is limited.
*/
const DECODE_TIMEOUT_MS = 120_000;
// Address space, in KiB. The largest photo that is allowed, 100 megapixels with transparency, takes about 1.1 GB.
const MAXIMUM_MEMORY_KIB = 1_500_000;

type HeifMetadata = Pick<Metadata, 'format' | 'compression' | 'pages' | 'pagePrimary'>;

// Whether a file may be a HEIC photo, from its first bytes. AVIF is stored the same way, but sharp reads all of it.
export const mayBeHeic = (input: Buffer): boolean =>
  input.toString('latin1', 4, 8) === 'ftyp' && input.toString('latin1', 8, 12) !== 'avif';

export const isHeic = ({ format, compression }: HeifMetadata): boolean => format === 'heif' && compression === 'hevc';

let last: Promise<unknown> = Promise.resolve();

/**
The main picture of a HEIC photo as a JPEG: upright, with its colour profile, and on white where it is transparent. Check
the size in `metadata` against the limits first. One photo is decoded at a time, since each can take much memory.
*/
export const decodeHeic = (input: Buffer, metadata: HeifMetadata): Promise<Buffer> => {
  const decoded = last.then(() => decode(input, metadata));
  last = decoded.catch(() => {});
  return decoded;
};

const decode = async (input: Buffer, { pages = 1, pagePrimary = 0 }: HeifMetadata): Promise<Buffer> => {
  const folder = await mkdtemp(join(tmpdir(), 'kondis-heic-'));
  try {
    const source = join(folder, 'photo.heic');
    await writeFile(source, input);
    // heif-dec writes every picture of a file with several, numbered from 1. Only the main one is kept.
    const output = (page: number) => join(folder, pages > 1 ? `photo-${page + 1}.jpg` : 'photo.jpg');
    for (let page = 0; page < pages; page++) {
      if (page !== pagePrimary) {
        await symlink('/dev/null', output(page));
      }
    }
    const warning = await run([
      '--strict',
      '--quiet',
      '--quality',
      '95',
      '--transparency-composition-mode',
      'white',
      source,
      '--output',
      join(folder, 'photo.jpg'),
    ]);
    const photo = await readFile(output(pagePrimary));
    // heif-dec also exits normally when it could not write the JPEG.
    if (photo.length === 0) {
      throw new Error(`The HEIC photo could not be decoded: ${warning || 'heif-dec wrote nothing'}`);
    }
    return photo;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
};

// Runs heif-dec and gives the last line it wrote to stderr.
const run = (args: string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    execFile(
      'sh',
      ['-c', `ulimit -v ${MAXIMUM_MEMORY_KIB}; exec heif-dec "$@"`, 'sh', ...args],
      { timeout: DECODE_TIMEOUT_MS, killSignal: 'SIGKILL' },
      (error, _stdout, stderr) => {
        const line = stderr.trim().split('\n').at(-1) ?? '';
        if (!error) {
          resolve(line);
          return;
        }
        const reason = error.killed ? 'it took too long' : line || error.message;
        reject(new Error(`The HEIC photo could not be decoded: ${reason}`));
      },
    );
  });
