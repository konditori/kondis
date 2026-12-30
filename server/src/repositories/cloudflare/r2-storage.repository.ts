import type { FileReader } from 'src/api/file-response';
import {
  FileSizeLimitError,
  type StorageFile,
  type StorageListPage,
  type StorageOpenOptions,
  StorageRepository,
} from 'src/contracts/storage.repository';
import { exactLength } from 'src/utils/streams';

export type R2ObjectRange = { offset: number; length: number };
type R2ObjectMetadata = { size: number; uploaded: Date };
export type R2ObjectLike = R2ObjectMetadata & { body: ReadableStream<Uint8Array> | null };
export type R2BucketBinding = {
  delete: (key: string) => Promise<void>;
  get: (key: string, options?: { range?: R2ObjectRange }) => Promise<R2ObjectLike | null>;
  head: (key: string) => Promise<R2ObjectMetadata | null>;
  list: (options?: { prefix?: string; cursor?: string; limit?: number }) => Promise<{
    objects: Array<{ key: string; uploaded: Date; size: number }>;
    truncated: boolean;
    cursor?: string;
  }>;
  put: (key: string, value: Uint8Array | ArrayBuffer | ReadableStream<Uint8Array>) => Promise<unknown>;
};

const joinPath = (...parts: string[]): string => parts.join('/').split('/').filter(Boolean).join('/');

const toBuffer = async (object: R2ObjectLike): Promise<Buffer> =>
  // A view of the bytes. Buffer.from a typed array would copy them once more.
  object.body ? Buffer.from(await new Response(object.body).arrayBuffer()) : Buffer.alloc(0);

export class R2StorageRepository extends StorageRepository {
  constructor(
    private readonly bucket: R2BucketBinding,
    private readonly uuid: () => string = () => crypto.randomUUID(),
  ) {
    super();
  }

  buildPath(userId: string, checksum: string, extension: string): string {
    return joinPath(
      'activities',
      userId,
      checksum.slice(0, 2),
      checksum.slice(2, 4),
      `${checksum}${this.suffix(extension)}`,
    );
  }

  buildTemporaryPath(extension: string): string {
    return joinPath('temporary', `${this.uuid()}${this.suffix(extension)}`);
  }

  buildUserAvatarPath(userId: string, version: string): string {
    const shard = userId.replaceAll('-', '');
    return joinPath('avatars', shard.slice(0, 2), shard.slice(2, 4), `${userId}.${version}.webp`);
  }

  buildImagePath(imageId: string, variant: 'original' | 'thumbnail' | 'preview' | 'video', extension: string): string {
    const shard = imageId.replaceAll('-', '');
    return joinPath('images', shard.slice(0, 2), shard.slice(2, 4), imageId, `${variant}${this.suffix(extension)}`);
  }

  reference(relativePath: string): string {
    return relativePath;
  }

  async copy(sourcePath: string, targetPath: string): Promise<void> {
    const object = await this.required(sourcePath);
    await this.bucket.put(targetPath, await toBuffer(object));
  }

  delete(relativePath: string): Promise<void> {
    return this.bucket.delete(relativePath);
  }

  async deleteTemporaryFilesOlderThan(
    cutoff: Date,
    protectedPaths: ReadonlySet<string> = new Set(),
  ): Promise<string[]> {
    const deleted: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({ prefix: 'temporary/', cursor, limit: 1000 });
      for (const object of page.objects) {
        if (protectedPaths.has(object.key) || object.uploaded > cutoff) {
          continue;
        }
        await this.bucket.delete(object.key);
        deleted.push(object.key);
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    return deleted;
  }

  async list(prefix: string, cursor?: string, limit = 1000): Promise<StorageListPage> {
    const page = await this.bucket.list({ prefix, cursor, limit });
    return {
      objects: page.objects.map((object) => ({ path: object.key, size: object.size })),
      cursor: page.truncated ? page.cursor : undefined,
    };
  }

  async open(relativePath: string, { metadataOnly = false }: StorageOpenOptions = {}): Promise<StorageFile> {
    let object: R2ObjectMetadata;
    // The contents that came with the metadata, until something reads them.
    let body: R2ObjectLike['body'] = null;
    if (metadataOnly) {
      object = this.present(relativePath, await this.bucket.head(relativePath));
    } else {
      const opened = await this.required(relativePath);
      object = opened;
      body = opened.body;
    }
    const takeBody = () => {
      const taken = body;
      body = null;
      return taken;
    };
    return {
      size: object.size,
      lastModified: object.uploaded,
      stream: () => takeBody() ?? new Uint8Array(),
      streamAsync: async (range) => {
        const whole = range ? null : takeBody();
        if (whole) {
          return whole;
        }
        const response = await this.bucket.get(relativePath, {
          ...(range && { range: { offset: range.start, length: range.end - range.start + 1 } }),
        });
        return response?.body ?? new Uint8Array();
      },
      close: async () => {
        await takeBody()
          ?.cancel()
          .catch(() => {});
      },
    };
  }

  async read(relativePath: string): Promise<Buffer> {
    return toBuffer(await this.required(relativePath));
  }

  async readLimited(relativePath: string, maximumBytes: number): Promise<Buffer> {
    const object = await this.required(relativePath);
    if (object.size > maximumBytes) {
      throw new FileSizeLimitError(`File exceeds ${maximumBytes} bytes`);
    }
    return toBuffer(object);
  }

  async readRange(relativePath: string, start: number, length: number): Promise<Buffer> {
    if (length <= 0) {
      return Buffer.alloc(0);
    }
    return toBuffer(
      this.present(relativePath, await this.bucket.get(relativePath, { range: { offset: start, length } })),
    );
  }

  async write(relativePath: string, contents: Buffer): Promise<void> {
    await this.bucket.put(relativePath, contents);
  }

  async readStream(relativePath: string): Promise<{ stream: ReadableStream<Uint8Array>; size: number }> {
    const object = await this.required(relativePath);
    return { stream: object.body ?? new Blob([]).stream(), size: object.size };
  }

  async writeStream(relativePath: string, contents: ReadableStream<Uint8Array>, size: number): Promise<void> {
    // R2 stores a stream only when it knows its length, which a FixedLengthStream gives and also enforces.
    const FixedLength = (globalThis as { FixedLengthStream?: new (length: number) => TransformStream<Uint8Array> })
      .FixedLengthStream;
    if (!FixedLength) {
      await this.bucket.put(relativePath, contents.pipeThrough(exactLength(size)));
      return;
    }
    const fixed = new FixedLength(size);
    await Promise.all([contents.pipeTo(fixed.writable), this.bucket.put(relativePath, fixed.readable)]);
  }

  private suffix(extension: string): string {
    return extension.startsWith('.') ? extension : `.${extension}`;
  }

  private async required(key: string): Promise<R2ObjectLike> {
    return this.present(key, await this.bucket.get(key));
  }

  private present<T>(key: string, object: T | null): T {
    if (!object) {
      const error = new Error(`Object ${key} does not exist`);
      Object.assign(error, { code: 'ENOENT' });
      throw error;
    }
    return object;
  }
}

export const createWorkerFileReader = (storage: Pick<StorageRepository, 'open'>): FileReader => ({
  open: (path, options) => storage.open(path, options),
});
