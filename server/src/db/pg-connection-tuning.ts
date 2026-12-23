import pgCrypto from 'pg/lib/crypto/utils';

type DeriveKey = (password: string, salt: Uint8Array, iterations: number) => Promise<ArrayBuffer>;

const SALTED_PASSWORD_CACHE_LIMIT = 16;

const copy = (buffer: ArrayBuffer): ArrayBuffer => structuredClone(buffer);

/**
 * Remembers SCRAM-SHA-256 salted passwords.
 *
 * Workers cannot reuse a PostgreSQL connection across requests, so every request authenticates
 * again. The salted password depends only on the password, the role's salt and the iteration
 * count, so deriving it once per isolate removes 4096 PBKDF2 rounds from each new connection.
 */
export const cacheSaltedPasswords = (deriveKey: DeriveKey): DeriveKey => {
  const cache = new Map<string, ArrayBuffer>();
  return async (password, salt, iterations) => {
    const key = `${iterations}:${[...salt].join(',')}:${password}`;
    const cached = cache.get(key);
    if (cached) {
      return copy(cached);
    }
    const derived = await deriveKey(password, salt, iterations);
    if (cache.size >= SALTED_PASSWORD_CACHE_LIMIT) {
      cache.delete(cache.keys().next().value as string);
    }
    cache.set(key, copy(derived));
    return derived;
  };
};

let saltedPasswordCacheInstalled = false;

// node-postgres's SASL client calls `deriveKey` through this shared module object.
export const installSaltedPasswordCache = (): void => {
  if (saltedPasswordCacheInstalled) {
    return;
  }
  pgCrypto.deriveKey = cacheSaltedPasswords(pgCrypto.deriveKey);
  saltedPasswordCacheInstalled = true;
};

type WriteCallback = (error?: Error | null) => void;
export type WritableSocket = {
  write: (data: Uint8Array | string, encoding?: BufferEncoding, callback?: WriteCallback) => boolean;
};

/**
 * Sends the writes issued in one turn of the event loop as one socket write.
 *
 * node-postgres writes each protocol message separately: Parse, Bind, Describe, Execute and Sync
 * for every query. Each write through the Workers socket shim crosses into the runtime's stream
 * machinery, which costs far more per call than a Node.js socket write.
 */
export const coalesceSocketWrites = <T extends WritableSocket>(socket: T): T => {
  const write = socket.write.bind(socket);
  let pending: { chunks: Uint8Array[]; callbacks: WriteCallback[] } | undefined;

  socket.write = (data, encoding = 'utf8', callback = () => {}) => {
    const chunk = typeof data === 'string' ? Buffer.from(data, encoding) : data;
    if (chunk.length === 0) {
      callback();
      return true;
    }
    if (!pending) {
      const batch: { chunks: Uint8Array[]; callbacks: WriteCallback[] } = { chunks: [], callbacks: [] };
      pending = batch;
      queueMicrotask(() => {
        pending = undefined;
        const merged = batch.chunks.length === 1 ? batch.chunks[0] : Buffer.concat(batch.chunks);
        write(merged, undefined, (error) => {
          for (const done of batch.callbacks) {
            done(error);
          }
        });
      });
    }
    pending.chunks.push(chunk);
    pending.callbacks.push(callback);
    return true;
  };
  return socket;
};

const FIRST_READ_BYTES = 16 * 1024;
const LARGEST_READ_BYTES = 256 * 1024;

// The parts of pg-cloudflare's CloudflareSocket that its read loop uses.
export type ReadableSocket = {
  emit: (event: 'data', data: Buffer) => boolean;
  _cfSocket: { readable: ReadableStream<Uint8Array> } | null;
  _cfReader: Pick<ReadableStreamBYOBReader, 'releaseLock'> | null;
  _listen: () => Promise<void>;
};

/**
 * Reads from the socket into buffers of our own, up to 256 KB at a time.
 *
 * pg-cloudflare reads with the stream's default reader, which gives at most 4 KB per read, so a large
 * result takes hundreds of reads. The buffer starts small, as most results are, and doubles each time a
 * read fills it. The Node.js socket has no such loop and is left as it is.
 */
export const readInLargeChunks = <T extends ReadableSocket>(socket: T): T => {
  if (!socket._listen) {
    return socket;
  }
  // Called once for a plain connection, or once TLS has started: always with a reader that is not reading yet.
  socket._listen = async () => {
    socket._cfReader!.releaseLock();
    const reader = socket._cfSocket!.readable.getReader({ mode: 'byob' });
    socket._cfReader = reader;
    let size = FIRST_READ_BYTES;
    for (;;) {
      const { done, value } = await reader.read(new Uint8Array(size));
      if (done) {
        return;
      }
      if (value.byteLength === size) {
        size = Math.min(size * 2, LARGEST_READ_BYTES);
      }
      socket.emit('data', Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  };
  return socket;
};
