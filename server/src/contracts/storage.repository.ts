export class FileSizeLimitError extends Error {}

export type StorageFile = {
  size: number;
  lastModified: Date;
  stream: (range?: { start: number; end: number }, signal?: AbortSignal) => BodyInit;
  streamAsync?: (range?: { start: number; end: number }, signal?: AbortSignal) => Promise<BodyInit>;
  close: () => Promise<void>;
};

export type StorageOpenOptions = {
  // Set when the caller may not need the whole contents, so an object store reads only the file's metadata first.
  metadataOnly?: boolean;
};

export type StorageListPage = {
  objects: { path: string; size: number }[];
  cursor?: string;
};

const withDot = (extension: string): string => (extension.startsWith('.') ? extension : `.${extension}`);

const shard = (id: string): string => `${id.slice(0, 2)}/${id.slice(2, 4)}`;

export abstract class StorageRepository {
  protected abstract readonly uuid: () => string;

  buildPath(userId: string, checksum: string, extension: string): string {
    return `activities/${userId}/${checksum.slice(0, 2)}/${checksum.slice(2, 4)}/${checksum}${withDot(extension)}`;
  }

  buildTemporaryPath(extension: string): string {
    return `temporary/${this.uuid()}${withDot(extension)}`;
  }

  buildUserAvatarPath(userId: string, version: string): string {
    return `avatars/${shard(userId)}/${userId}.${version}.webp`;
  }

  buildImagePath(imageId: string, variant: 'original' | 'thumbnail' | 'preview' | 'video', extension: string): string {
    return `images/${shard(imageId)}/${imageId}/${variant}${withDot(extension)}`;
  }

  abstract copy(sourcePath: string, targetPath: string): Promise<void>;
  abstract delete(relativePath: string): Promise<void>;
  abstract deleteTemporaryFilesOlderThan(cutoff: Date, protectedPaths?: ReadonlySet<string>): Promise<string[]>;
  /**
  One page of the stored objects whose paths start with `prefix`, in byte order of their paths. Pass the returned
  cursor back to read the next page; there are no more pages when it is undefined.
  */
  abstract list(prefix: string, cursor?: string, limit?: number): Promise<StorageListPage>;
  abstract open(relativePath: string, options?: StorageOpenOptions): Promise<StorageFile>;
  abstract read(relativePath: string): Promise<Buffer>;
  abstract readLimited(relativePath: string, maximumBytes: number): Promise<Buffer>;
  // Up to `length` bytes from `start`; fewer only at the end of the file.
  abstract readRange(relativePath: string, start: number, length: number): Promise<Buffer>;
  abstract reference(relativePath: string): string;
  abstract write(relativePath: string, contents: Buffer): Promise<void>;
  /**
  A stored file as a stream, for one too large to hold in memory. Fails with code ENOENT for a missing file.
  */
  abstract readStream(relativePath: string): Promise<{ stream: ReadableStream<Uint8Array>; size: number }>;
  /**
  Stores a stream of exactly `size` bytes. A stream that ends early or runs over fails, and nothing is stored.
  */
  abstract writeStream(relativePath: string, contents: ReadableStream<Uint8Array>, size: number): Promise<void>;

  // Only filesystem-backed implementations support external paths.
  importFile?: (sourcePath: string, relativePath: string) => Promise<void>;
}

/**
Storage members that only compute paths and stay synchronous in the Effect view of the repository.
*/
export const STORAGE_PATH_METHODS = [
  'buildPath',
  'buildTemporaryPath',
  'buildUserAvatarPath',
  'buildImagePath',
  'reference',
] as const satisfies readonly (keyof StorageRepository)[];
export type StoragePathMethod = (typeof STORAGE_PATH_METHODS)[number];
