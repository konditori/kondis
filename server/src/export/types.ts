/**
One finished zip part of an export. Its bytes are `chunkCount` objects of `chunkSize` bytes (the last may be
shorter) at exportChunkPath(exportId, index, n, attempt).
*/
export type ExportPart = {
  // 1-based, as in the file name kondis-…-001.zip.
  index: number;
  size: number;
  sha256: string;
  chunkSize: number;
  chunkCount: number;
  // Entries in the zip, the manifest and checksums included.
  files: number;
  // The attempt that wrote it, which names where its chunks are. Parts from before attempts had names have none.
  attempt?: string;
};

/**
Where an export's next pass resumes. Each section is written in a fixed order; a cursor names the section and the
last thing in it that is already in a finished part.
*/
export type ExportCursor =
  | { section: 'meta' }
  | { section: 'activities'; after?: { startedAt: string; id: string } }
  | { section: 'database' }
  // `prefix` indexes SERVER_EXPORT_FILE_PREFIXES; `page` is the storage cursor of the page holding the next file
  // and `after` the last path of that page already written.
  | { section: 'files'; prefix: number; page?: string; after?: string }
  | { section: 'done' };

export type ExportProgress = {
  // What the export has written so far, for the progress shown while it runs.
  activities?: number;
  photos?: number;
  files?: number;
  tables?: number;
  rows?: number;
  bytes?: number;
  // Files the database refers to that storage no longer holds.
  missing?: number;
};

/**
One file to put in an export. `path` is relative to the export's root folder and always uses forward slashes.
Stored files are read only when their turn comes, so a folder of photos holds one photo in memory at a time;
`size` is what deciding the part needs before that. A file that turns out to be gone reads as undefined.
*/
export type ExportEntry = {
  path: string;
  size: number;
  /*
  The bytes, or a stream of them for a file too large to hold in memory, such as a video. A stream must hold
  exactly `size` bytes.
  */
  data: Uint8Array | (() => Promise<Uint8Array | ReadableStream<Uint8Array> | undefined>);
  // Text compresses well; photos and activity files are stored as they are.
  compress: boolean;
  modified?: Date;
};

/**
A file as it is listed in the manifest and checksums.sha256.
*/
export type ExportFileRecord = {
  path: string;
  size: number;
  sha256: string;
  part: number;
};
