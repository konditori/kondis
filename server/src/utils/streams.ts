import { createHash } from 'node:crypto';

import { letOthersRun } from 'src/utils/misc';

// How many bytes may pass before the process gets to answer other requests.
const TURN_BYTES = 64 * 1024;

// Passes a stream through and fails it unless it holds exactly `size` bytes.
export const exactLength = (size: number): TransformStream<Uint8Array, Uint8Array> => {
  let seen = 0;
  return new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > size) {
        controller.error(new Error(`The stream holds more than ${size} bytes`));
        return;
      }
      controller.enqueue(chunk);
    },
    flush(controller) {
      if (seen !== size) {
        controller.error(new Error(`The stream ended after ${seen} of ${size} bytes`));
      }
    },
  });
};

/**
Passes a stream through while hashing it, and lets the process answer other requests on the way. `digest()` gives the
SHA-256 in hex once the stream has ended.
*/
export const sha256Stream = (): { stream: TransformStream<Uint8Array, Uint8Array>; digest: () => string } => {
  const hash = createHash('sha256');
  let ended = false;
  let sinceTurn = 0;
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      sinceTurn += chunk.byteLength;
      if (sinceTurn >= TURN_BYTES) {
        sinceTurn = 0;
        await letOthersRun();
      }
      hash.update(chunk);
      controller.enqueue(chunk);
    },
    flush() {
      ended = true;
    },
  });
  return {
    stream,
    digest: () => {
      if (!ended) {
        throw new Error('The stream has not ended');
      }
      return hash.digest('hex');
    },
  };
};

/**
The streams that `open` gives, one after the other, as one stream. Each is opened only when the one before it has
ended, so a long list holds one open stream at a time.
*/
export const concatStreams = (
  count: number,
  open: (index: number) => Promise<ReadableStream<Uint8Array>>,
): ReadableStream<Uint8Array> => {
  let index = 0;
  let reader: PieceReader | undefined;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (!reader) {
          if (index >= count) {
            controller.close();
            return;
          }
          const next = await open(index);
          reader = pieceReader(next);
          index += 1;
        }
        const piece = await reader.read();
        if (piece) {
          controller.enqueue(piece);
          return;
        }
        reader = undefined;
      }
    },
    async cancel(reason) {
      await reader?.cancel(reason);
    },
  });
};

const PIECE_BYTES = 1024 * 1024;

export type PieceReader = {
  // The next bytes, or undefined once the stream has ended.
  read: () => Promise<Uint8Array | undefined>;
  cancel: (reason?: unknown) => Promise<void>;
};

/**
Reads a stream in pieces of up to 1 MiB. workerd hands out request bodies and stored files 4 KiB at a time unless
the reader brings its own buffer, and every read costs far more than the copying. A stream that takes no buffer is
read in the chunks it comes in.
*/
export const pieceReader = (stream: ReadableStream<Uint8Array>): PieceReader => {
  let reader: ReadableStreamBYOBReader | ReadableStreamDefaultReader<Uint8Array>;
  let next: () => Promise<{ done: boolean; value?: Uint8Array }>;
  try {
    const bytes = stream.getReader({ mode: 'byob' });
    reader = bytes;
    next = () => bytes.read(new Uint8Array(PIECE_BYTES), { min: PIECE_BYTES });
  } catch {
    const chunks = stream.getReader();
    reader = chunks;
    next = () => chunks.read();
  }
  return {
    read: async () => {
      for (;;) {
        // The last bytes of a stream can come together with `done`.
        const { done, value } = await next();
        if (value?.byteLength) {
          return value;
        }
        if (done) {
          return;
        }
      }
    },
    cancel: (reason) => reader.cancel(reason),
  };
};
