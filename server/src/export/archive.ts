import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { Uint8ArrayReader, ZipWriter } from '@zip.js/zip.js';

import type { ChunkedObjectWriter } from 'src/export/chunked-object';
import type { ExportCursor, ExportEntry, ExportFileRecord, ExportPart } from 'src/export/types';
import { exactLength, sha256Stream } from 'src/utils/streams';

// zip.js deflates with the platform's CompressionStream at its default level.
const DEFLATE_LEVEL = 6;
const STORE_LEVEL = 0;

/**
One zip part being written. Every entry sits under the export's root folder, so extracting every part into the
same directory merges them into one tree.
*/
export class ExportPartWriter {
  private readonly zip: ZipWriter<unknown>;
  private readonly records: ExportFileRecord[] = [];
  private readonly paths = new Set<string>();
  // Stored files that were gone when their turn came.
  readonly missing: string[] = [];

  constructor(
    readonly index: number,
    private readonly root: string,
    private readonly sink: ChunkedObjectWriter,
    private readonly now: Date = new Date(),
  ) {
    this.zip = new ZipWriter(sink.stream(), { useWebWorkers: false, keepOrder: true });
  }

  // Bytes written so far. zip.js writes each entry as it is added, so this trails the part by at most the
  // central directory.
  get size(): number {
    return this.sink.size;
  }

  get files(): readonly ExportFileRecord[] {
    return this.records;
  }

  // Returns false when a stored file was gone by the time it was read; nothing is added for it then.
  async add(entry: ExportEntry): Promise<boolean> {
    if (this.paths.has(entry.path)) {
      throw new Error(`The export already holds ${entry.path}`);
    }
    const data = typeof entry.data === 'function' ? await entry.data() : entry.data;
    if (!data) {
      this.missing.push(entry.path);
      return false;
    }
    this.paths.add(entry.path);
    const options = { level: entry.compress ? DEFLATE_LEVEL : STORE_LEVEL, lastModDate: entry.modified ?? this.now };
    if (data instanceof ReadableStream) {
      const hash = sha256Stream();
      await this.zip.add(
        `${this.root}/${entry.path}`,
        data.pipeThrough(exactLength(entry.size)).pipeThrough(hash.stream),
        options,
      );
      this.records.push({ path: entry.path, size: entry.size, sha256: hash.digest(), part: this.index });
      return true;
    }
    const digest = bytesToHex(sha256(data));
    await this.zip.add(`${this.root}/${entry.path}`, new Uint8ArrayReader(data), options);
    this.records.push({ path: entry.path, size: data.length, sha256: digest, part: this.index });
    return true;
  }

  async close(): Promise<ExportPart> {
    await this.zip.close();
    const result = await this.sink.close();
    return {
      index: this.index,
      size: result.size,
      sha256: result.sha256,
      chunkSize: this.sink.chunkSize,
      chunkCount: result.chunkCount,
      files: this.records.length,
    };
  }
}

export type FinishedPart = {
  part: ExportPart;
  files: readonly ExportFileRecord[];
  missing: readonly string[];
};

/**
What a builder needs from the job that runs it: where part bytes go, and what to do once parts are safely written.
*/
export type ExportPartStore = {
  // A fresh sink for part `index`. Chunks left over from an earlier, abandoned attempt at the same part are
  // overwritten or, when the new part is shorter, removed when the export is deleted.
  open: (index: number) => ChunkedObjectWriter;
  /**
  Records finished parts and the cursor that accounts for their contents. Called only with parts that hold
  nothing past `cursor`, so a pass that dies afterwards resumes exactly where the recorded parts end.
  */
  commit: (parts: FinishedPart[], cursor: ExportCursor) => Promise<void>;
};

export type AddOptions = {
  // Close a full part and start the next one instead of ending the pass. A section that has to be written in
  // one go, such as a database snapshot, rolls over parts this way.
  roll?: boolean;
  // Add to the current part whatever its size. The manifest goes in the last part this way.
  force?: boolean;
};

/**
The parts one job pass writes. Sections add groups of entries that belong together (an activity folder, a table's
rows); a group never spans two parts. When a group does not fit in the current part the pass ends, unless the
section asks to roll over to a new part.
*/
export class ExportPartSequence {
  private current?: ExportPartWriter;
  private pending: FinishedPart[] = [];
  private cursor?: ExportCursor;
  // Whether the current part holds entries added after the last checkpoint.
  private dirty = false;
  private nextIndex: number;
  private ended = false;

  constructor(
    firstIndex: number,
    private readonly root: string,
    private readonly limit: number,
    private readonly store: ExportPartStore,
    private readonly now: Date = new Date(),
  ) {
    this.nextIndex = firstIndex;
  }

  // Whether the pass has stopped taking groups because the part is full.
  get full(): boolean {
    return this.ended;
  }

  /**
  Adds a group. Returns false, adding nothing, when the group does not fit and the pass should end here; the
  section then stops and the next pass offers the same group again. The first group of a part is always taken,
  so something larger than a whole part gets a part of its own.
  */
  async add(entries: readonly ExportEntry[], options: AddOptions = {}): Promise<boolean> {
    if (this.ended && !options.force) {
      return false;
    }
    const size = entries.reduce((total, entry) => total + entry.size, 0);
    if (!options.force && this.current && this.current.files.length > 0 && this.current.size + size > this.limit) {
      if (!options.roll) {
        this.ended = true;
        return false;
      }
      await this.closeCurrent();
    }
    const part = this.ensurePart();
    for (const entry of entries) {
      await part.add(entry);
    }
    this.dirty = true;
    return true;
  }

  // Marks everything added so far as accounted for by `cursor`.
  checkpoint(cursor: ExportCursor): void {
    this.cursor = cursor;
    this.dirty = false;
  }

  // The file records and missing files of the part being written, for a manifest added to that same part.
  get currentFiles(): readonly ExportFileRecord[] {
    return this.current?.files ?? [];
  }

  get currentMissing(): readonly string[] {
    return this.current?.missing ?? [];
  }

  get currentIndex(): number {
    return this.current?.index ?? this.nextIndex;
  }

  // Closes the part being written and commits what the last checkpoint accounts for.
  async finish(): Promise<void> {
    if (this.current) {
      await this.closeCurrent();
    }
    if (this.pending.length > 0) {
      throw new Error('Export parts were closed with contents no checkpoint accounts for');
    }
  }

  private ensurePart(): ExportPartWriter {
    if (!this.current) {
      const index = this.nextIndex;
      this.nextIndex += 1;
      this.current = new ExportPartWriter(index, this.root, this.store.open(index), this.now);
    }
    return this.current;
  }

  private async closeCurrent(): Promise<void> {
    const writer = this.current!;
    this.current = undefined;
    const part = await writer.close();
    this.pending.push({ part, files: writer.files, missing: writer.missing });
    // A part that ends with entries no checkpoint covers stays pending; a later clean close commits it with the
    // checkpoint that finally covers it. Until then a retry rewrites it from the last committed cursor.
    if (!this.dirty && this.cursor) {
      const committed = this.pending;
      this.pending = [];
      await this.store.commit(committed, this.cursor);
    }
  }
}
