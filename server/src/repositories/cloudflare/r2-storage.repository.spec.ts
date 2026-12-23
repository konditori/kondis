import { describe, expect, it, vi } from 'vitest';

import { R2StorageRepository, type R2BucketBinding } from 'src/repositories/cloudflare/r2-storage.repository';

const makeBucket = () => {
  const values = new Map<string, Uint8Array>();
  const uploaded = new Map<string, Date>();
  const bucket: R2BucketBinding = {
    delete: vi.fn((key: string) => {
      values.delete(key);
      uploaded.delete(key);
      return Promise.resolve();
    }),
    get: vi.fn((key: string, options?: { range?: { offset: number; length: number } }) => {
      const value = values.get(key);
      if (!value) {
        return Promise.resolve(null);
      }
      const body = options?.range
        ? value.slice(options.range.offset, options.range.offset + options.range.length)
        : value;
      return Promise.resolve({
        body: new Response(body as unknown as BodyInit).body,
        size: value.length,
        uploaded: uploaded.get(key)!,
      });
    }),
    head: vi.fn((key: string) => {
      const value = values.get(key);
      return Promise.resolve(value ? { size: value.length, uploaded: uploaded.get(key)! } : null);
    }),
    list: vi.fn(() => {
      const objects: Array<{ key: string; uploaded: Date; size: number }> = [];
      values.forEach((value, key) => {
        objects.push({ key, uploaded: uploaded.get(key)!, size: value.length });
      });
      return Promise.resolve({ objects, truncated: false });
    }),
    put: vi.fn((key: string, value: Uint8Array | ArrayBuffer | ReadableStream<Uint8Array>) => {
      if (value instanceof ReadableStream) {
        return Promise.reject(new Error('stream fixtures are not supported'));
      }
      values.set(key, value instanceof Uint8Array ? value : new Uint8Array(value));
      uploaded.set(key, new Date('2026-09-06T12:00:00Z'));
      return Promise.resolve();
    }),
  };
  return { bucket, values, uploaded };
};

describe('R2StorageRepository', () => {
  it('uses stable object keys and supports reads, writes, and ranges', async () => {
    const { bucket } = makeBucket();
    const storage = new R2StorageRepository(bucket, () => 'temporary-id');
    const path = storage.buildTemporaryPath('.fit');

    expect(path).toBe('temporary/temporary-id.fit');
    await storage.write(path, Buffer.from('abcdef'));
    const contents = await storage.read(path);
    expect([...contents]).toEqual([97, 98, 99, 100, 101, 102]);

    const file = await storage.open(path);
    expect(file.size).toBe(6);
    await expect(new Response(await file.streamAsync?.({ start: 1, end: 3 })).text()).resolves.toBe('bcd');
  });

  it('serves a whole file from the object that gave its metadata', async () => {
    const { bucket } = makeBucket();
    const storage = new R2StorageRepository(bucket);
    await storage.write('images/finish.jpg', Buffer.from('abcdef'));

    const file = await storage.open('images/finish.jpg');
    await expect(new Response(await file.streamAsync?.()).text()).resolves.toBe('abcdef');
    expect(bucket.get).toHaveBeenCalledExactlyOnceWith('images/finish.jpg');

    // The object's body can be read only once, so a second reader gets a new one.
    await expect(new Response(await file.streamAsync?.()).text()).resolves.toBe('abcdef');
    expect(bucket.get).toHaveBeenCalledTimes(2);
  });

  it('reads no contents for metadata alone, and only the range asked for after that', async () => {
    const { bucket } = makeBucket();
    const storage = new R2StorageRepository(bucket);
    await storage.write('images/finish.jpg', Buffer.from('abcdef'));

    const file = await storage.open('images/finish.jpg', { metadataOnly: true });
    expect(file).toMatchObject({ size: 6, lastModified: new Date('2026-09-06T12:00:00Z') });
    expect(bucket.get).not.toHaveBeenCalled();

    await expect(new Response(await file.streamAsync?.({ start: 1, end: 3 })).text()).resolves.toBe('bcd');
    expect(bucket.get).toHaveBeenCalledExactlyOnceWith('images/finish.jpg', { range: { offset: 1, length: 3 } });
    await expect(storage.open('images/missing.jpg', { metadataOnly: true })).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(storage.open('images/missing.jpg')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('cancels contents that nothing read when the file is closed', async () => {
    const { bucket } = makeBucket();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    vi.mocked(bucket.get).mockResolvedValue({ body, size: 6, uploaded: new Date() });

    const file = await new R2StorageRepository(bucket).open('images/finish.jpg');
    await file.close();

    expect(cancel).toHaveBeenCalledOnce();
  });

  it('reads a byte range as a buffer', async () => {
    const { bucket } = makeBucket();
    const storage = new R2StorageRepository(bucket);
    await storage.write('takeouts/import/00000.part', Buffer.from('abcdef'));

    await expect(storage.readRange('takeouts/import/00000.part', 2, 3)).resolves.toEqual(Buffer.from('cde'));
    await expect(storage.readRange('takeouts/missing.part', 0, 3)).rejects.toThrow('does not exist');
  });

  it('deletes only expired unreferenced temporary objects', async () => {
    const { bucket, values, uploaded } = makeBucket();
    const storage = new R2StorageRepository(bucket, () => 'id');
    values.set('temporary/expired.fit', new Uint8Array([1]));
    values.set('temporary/keep.fit', new Uint8Array([2]));
    uploaded.set('temporary/expired.fit', new Date('2026-09-01T00:00:00Z'));
    uploaded.set('temporary/keep.fit', new Date('2026-09-01T00:00:00Z'));

    await expect(
      storage.deleteTemporaryFilesOlderThan(new Date('2026-09-05T00:00:00Z'), new Set(['temporary/keep.fit'])),
    ).resolves.toEqual(['temporary/expired.fit']);
    expect(values.has('temporary/expired.fit')).toBe(false);
    expect(values.has('temporary/keep.fit')).toBe(true);
  });
});
