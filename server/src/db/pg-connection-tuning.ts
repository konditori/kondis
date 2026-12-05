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
