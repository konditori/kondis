import { createReadStream, createWriteStream } from 'node:fs';
import { copyFile, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';

import { exactLength } from 'src/utils/streams';

import {
  FileSizeLimitError,
  type StorageFile,
  type StorageListPage,
  StorageRepository,
} from 'src/contracts/storage.repository';
import { EnvConfigRepository } from 'src/repositories/env-config.repository';
import { NodeCryptoRepository } from 'src/repositories/node/node-crypto.repository';

export class FileSystemStorageRepository extends StorageRepository {
  constructor(
    private readonly config: EnvConfigRepository,
    private readonly crypto: NodeCryptoRepository,
  ) {
    super();
  }

  buildPath(userId: string, checksum: string, extension: string): string {
    const suffix = extension.startsWith('.') ? extension : `.${extension}`;
    return join('activities', userId, checksum.slice(0, 2), checksum.slice(2, 4), `${checksum}${suffix}`);
  }

  buildTemporaryPath(extension: string): string {
    const suffix = extension.startsWith('.') ? extension : `.${extension}`;
    return join('temporary', `${this.crypto.uuid()}${suffix}`);
  }

  buildImagePath(imageId: string, variant: 'original' | 'thumbnail' | 'preview' | 'video', extension: string): string {
    const suffix = extension.startsWith('.') ? extension : `.${extension}`;
    const shard = imageId.replaceAll('-', '');
    return join('images', shard.slice(0, 2), shard.slice(2, 4), imageId, `${variant}${suffix}`);
  }

  buildUserAvatarPath(userId: string, version: string): string {
    const shard = userId.replaceAll('-', '');
    return join('avatars', shard.slice(0, 2), shard.slice(2, 4), `${userId}.${version}.webp`);
  }

  absolutePath(relativePath: string): string {
    return resolve(this.config.storageDir, relativePath);
  }

  reference(relativePath: string): string {
    return this.absolutePath(relativePath);
  }

  async write(relativePath: string, contents: Buffer): Promise<void> {
    const target = this.absolutePath(relativePath);
    await mkdir(dirname(target), { recursive: true });

    const temporary = `${target}.${this.crypto.uuid()}.tmp`;
    try {
      await writeFile(temporary, contents);
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  async readStream(relativePath: string): Promise<{ stream: ReadableStream<Uint8Array>; size: number }> {
    const absolutePath = this.absolutePath(relativePath);
    const metadata = await stat(absolutePath);
    return {
      stream: Readable.toWeb(createReadStream(absolutePath)) as ReadableStream<Uint8Array>,
      size: metadata.size,
    };
  }

  async writeStream(relativePath: string, contents: ReadableStream<Uint8Array>, size: number): Promise<void> {
    const target = this.absolutePath(relativePath);
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${this.crypto.uuid()}.tmp`;
    try {
      await contents.pipeThrough(exactLength(size)).pipeTo(Writable.toWeb(createWriteStream(temporary)));
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  importFile = async (sourcePath: string, relativePath: string): Promise<void> => {
    const target = this.absolutePath(relativePath);
    await mkdir(dirname(target), { recursive: true });
    try {
      await rename(sourcePath, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') {
        throw error;
      }
      await copyFile(sourcePath, target);
      await rm(sourcePath, { force: true });
    }
  };

  async copy(sourcePath: string, targetPath: string): Promise<void> {
    const target = this.absolutePath(targetPath);
    await mkdir(dirname(target), { recursive: true });
    const temporary = `${target}.${this.crypto.uuid()}.tmp`;
    try {
      await copyFile(this.absolutePath(sourcePath), temporary);
      await rename(temporary, target);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  }

  read(relativePath: string): Promise<Buffer> {
    return readFile(this.absolutePath(relativePath));
  }

  // The cursor is the last path of the previous page. Paths use forward slashes, as object keys do.
  async list(prefix: string, cursor?: string, limit = 1000): Promise<StorageListPage> {
    const slash = prefix.lastIndexOf('/');
    const base = slash === -1 ? '' : prefix.slice(0, slash + 1);
    const paths: string[] = [];
    const walk = async (directory: string): Promise<void> => {
      let entries;
      try {
        entries = await readdir(this.absolutePath(directory), { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') {
          return;
        }
        throw error;
      }
      for (const entry of entries) {
        const path = `${directory}${entry.name}`;
        if (entry.isDirectory()) {
          if (`${path}/`.startsWith(prefix) || prefix.startsWith(`${path}/`)) {
            await walk(`${path}/`);
          }
        } else if (entry.isFile() && path.startsWith(prefix) && !path.endsWith('.tmp')) {
          paths.push(path);
        }
      }
    };
    await walk(base);
    // Code unit order, which is byte order for the ASCII paths storage builds.
    paths.sort();
    const start = cursor === undefined ? 0 : paths.findIndex((path) => path > cursor);
    const page = start === -1 ? [] : paths.slice(start, start + limit);
    const objects = await Promise.all(
      page.map(async (path) => {
        const metadata = await stat(this.absolutePath(path));
        return { path, size: metadata.size };
      }),
    );
    const last = page.at(-1);
    return { objects, cursor: last !== undefined && start + limit < paths.length ? last : undefined };
  }

  async open(relativePath: string): Promise<StorageFile> {
    const absolutePath = this.absolutePath(relativePath);
    const metadata = await stat(absolutePath);
    return {
      size: metadata.size,
      lastModified: metadata.mtime,
      stream: (range, signal) =>
        createReadStream(absolutePath, {
          signal,
          ...(range && { start: range.start, end: range.end }),
        }) as unknown as BodyInit,
      close: async () => {},
    };
  }

  async readLimited(relativePath: string, maximumBytes: number): Promise<Buffer> {
    const file = await open(this.absolutePath(relativePath), 'r');
    try {
      const metadata = await file.stat();
      if (metadata.size > maximumBytes) {
        throw new FileSizeLimitError(`File exceeds ${maximumBytes} bytes`);
      }

      const contents = Buffer.allocUnsafe(metadata.size + 1);
      let offset = 0;
      while (offset < contents.length) {
        const { bytesRead } = await file.read(contents, offset, contents.length - offset, offset);
        if (bytesRead === 0) {
          break;
        }
        offset += bytesRead;
      }
      if (offset > maximumBytes) {
        throw new FileSizeLimitError(`File exceeds ${maximumBytes} bytes`);
      }
      return contents.subarray(0, offset);
    } finally {
      await file.close();
    }
  }

  async readRange(relativePath: string, start: number, length: number): Promise<Buffer> {
    const file = await open(this.absolutePath(relativePath), 'r');
    try {
      const contents = Buffer.allocUnsafe(length);
      let offset = 0;
      while (offset < length) {
        const { bytesRead } = await file.read(contents, offset, length - offset, start + offset);
        if (bytesRead === 0) {
          break;
        }
        offset += bytesRead;
      }
      return contents.subarray(0, offset);
    } finally {
      await file.close();
    }
  }

  async delete(relativePath: string): Promise<void> {
    await rm(this.absolutePath(relativePath), { force: true });
  }

  deleteExternal = async (path: string): Promise<void> => {
    await rm(path, { force: true });
  };

  async deleteTemporaryFilesOlderThan(
    cutoff: Date,
    protectedPaths: ReadonlySet<string> = new Set(),
  ): Promise<string[]> {
    const directory = this.absolutePath('temporary');
    let entries;

    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      throw error;
    }

    const deleted: string[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) {
        continue;
      }

      const relativePath = join('temporary', entry.name);
      if (protectedPaths.has(relativePath)) {
        continue;
      }
      const metadata = await stat(this.absolutePath(relativePath));
      if (metadata.mtime > cutoff) {
        continue;
      }

      await this.delete(relativePath);
      deleted.push(relativePath);
    }

    return deleted;
  }
}
