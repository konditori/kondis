import { createHash } from 'node:crypto';

import type { StorageFile } from 'src/contracts/storage.repository';
import { letOthersRun } from 'src/utils/misc';

const MEBIBYTE = 1024 * 1024;

// Small enough for workerd's memory and an object store's single put, large enough to keep the object count low.
export const EXPORT_CHUNK_BYTES = 16 * MEBIBYTE;

// The process that writes an export also answers requests, so they get a turn each time this much has been written.
const TURN_BYTES = 64 * 1024;

const pad = (value: number, width: number): string => String(value).padStart(width, '0');

// Every object of an export lives under this prefix, so deleting an export deletes everything listed under it.
export const exportPrefix = (exportId: string): string => `exports/${exportId}/`;

// Two attempts at one part can overlap, so each writes under a name of its own.
const partPath = (exportId: string, part: number, attempt?: string): string =>
  `${exportPrefix(exportId)}part-${pad(part, 3)}${attempt ? `-${attempt}` : ''}`;

export const exportChunkPath = (exportId: string, part: number, chunk: number, attempt?: string): string =>
  `${partPath(exportId, part, attempt)}/${pad(chunk, 6)}.chunk`;

// The file records of a finished part, kept until the last part's manifest has read them.
export const exportIndexPath = (exportId: string, part: number, attempt?: string): string =>
  `${partPath(exportId, part, attempt)}.index.jsonl`;

/**
The bytes of one zip part as they are produced: cut into fixed-size chunks, each written as its own object the
moment it is full, and hashed on the way through. Nothing larger than one chunk is held in memory.
*/
export class ChunkedObjectWriter {
  private readonly hash = createHash('sha256');
  private buffer: Uint8Array;
  private buffered = 0;
  private chunks = 0;
  private total = 0;
  private closed = false;

  constructor(
    private readonly writeChunk: (index: number, bytes: Uint8Array) => Promise<void>,
    readonly chunkSize: number = EXPORT_CHUNK_BYTES,
  ) {
    this.buffer = new Uint8Array(chunkSize);
  }

  get size(): number {
    return this.total;
  }

  get chunkCount(): number {
    return this.chunks;
  }

  // A WritableStream to hand to a zip writer.
  stream(): WritableStream<Uint8Array> {
    return new WritableStream<Uint8Array>({
      write: (chunk) => this.write(chunk),
    });
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (this.closed) {
      throw new Error('The export part is already closed');
    }
    const turns = Math.floor(this.total / TURN_BYTES);
    this.hash.update(bytes);
    this.total += bytes.length;
    let offset = 0;
    while (offset < bytes.length) {
      const take = Math.min(this.chunkSize - this.buffered, bytes.length - offset);
      this.buffer.set(bytes.subarray(offset, offset + take), this.buffered);
      this.buffered += take;
      offset += take;
      if (this.buffered === this.chunkSize) {
        await this.flush();
      }
    }
    // Copying a stored file never waits for anything by itself.
    if (Math.floor(this.total / TURN_BYTES) > turns) {
      await letOthersRun();
    }
  }

  // Writes the last, possibly short, chunk and returns the size and SHA-256 of everything written.
  async close(): Promise<{ size: number; sha256: string; chunkCount: number }> {
    if (!this.closed) {
      if (this.buffered > 0 || this.chunks === 0) {
        await this.flush();
      }
      this.closed = true;
    }
    return { size: this.total, sha256: this.hash.digest('hex'), chunkCount: this.chunks };
  }

  private async flush(): Promise<void> {
    // The store may keep a reference to what it is given, so hand it a copy and keep reusing the buffer.
    await this.writeChunk(this.chunks, this.buffer.slice(0, this.buffered));
    this.chunks += 1;
    this.buffered = 0;
  }
}

/**
A finished part read back as one file, for ranged downloads: a byte range is served from the chunks it spans,
one chunk read at a time.
*/
export const openChunkedObject = (
  part: { size: number; chunkSize: number },
  lastModified: Date,
  readChunk: (index: number, start: number, length: number) => Promise<Uint8Array>,
): StorageFile => {
  const body = (range?: { start: number; end: number }): ReadableStream<Uint8Array> => {
    const end = range ? range.end + 1 : part.size;
    let position = range ? range.start : 0;
    return new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        if (position >= end) {
          controller.close();
          return;
        }
        const index = Math.floor(position / part.chunkSize);
        const start = position - index * part.chunkSize;
        const length = Math.min(part.chunkSize - start, end - position);
        const bytes = await readChunk(index, start, length);
        if (bytes.length !== length) {
          controller.error(new Error('An export chunk is missing or shorter than expected'));
          return;
        }
        position += length;
        controller.enqueue(bytes);
      },
    });
  };
  return {
    size: part.size,
    lastModified,
    stream: (range) => body(range),
    close: () => Promise.resolve(),
  };
};
