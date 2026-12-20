import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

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
Passes a stream through while hashing it. `digest()` gives the SHA-256 in hex once the stream has ended.
*/
export const sha256Stream = (): { stream: TransformStream<Uint8Array, Uint8Array>; digest: () => string } => {
  const hash = sha256.create();
  let ended = false;
  const stream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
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
      return bytesToHex(hash.digest());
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
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        if (!reader) {
          if (index >= count) {
            controller.close();
            return;
          }
          const next = await open(index);
          reader = next.getReader();
          index += 1;
        }
        const { done, value } = await reader.read();
        if (!done) {
          controller.enqueue(value);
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
