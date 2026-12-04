// Internal node-postgres modules used to tune per-invocation Worker connections.
// pg exports them through its "./lib/*" subpath; they ship without type declarations.

declare module 'pg/lib/crypto/utils' {
  const utils: {
    deriveKey: (password: string, salt: Uint8Array, iterations: number) => Promise<ArrayBuffer>;
  };
  export default utils;
}

declare module 'pg/lib/stream' {
  import type { Duplex } from 'node:stream';

  export const getStream: (ssl: unknown) => Duplex;
}
