import { PayloadTooLargeError } from 'src/errors';
import type { BufferedUploadedFileData } from 'src/types/uploads';
import { pieceReader } from 'src/utils/streams';

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'image/avif': '.avif',
  'image/tiff': '.tiff',
};

const mediaType = (request: Request): string =>
  (request.headers.get('content-type') ?? '').split(';', 1)[0]!.trim().toLowerCase();

/**
A photo sent as the request body itself, with its details in the query string. Web application firewalls score
multipart file parts as form values and block some ordinary JPEGs; a raw image body is not read that way. Anything
but multipart form data counts, so a client that sends no Content-Type still gets its bytes read.
*/
export const isRawImageUpload = (request: Request): boolean => mediaType(request) !== 'multipart/form-data';

/**
A file name for a raw upload: the client's own name when it sent one, else one that matches the media type.
*/
export const rawUploadName = (request: Request, name: string | undefined): string => {
  const base = name?.split(/[/\\]/).pop()?.trim();
  if (base) {
    return base;
  }
  return `upload${EXTENSIONS[mediaType(request)] ?? '.bin'}`;
};

const tooLarge = () => new PayloadTooLargeError({ message: 'The uploaded file is too large' });

/**
Reads a raw request body into memory, refusing one larger than `maxBytes` whether or not it declared a length.
*/
export const readRawUpload = async (
  request: Request,
  maxBytes: number,
  originalname: string,
): Promise<BufferedUploadedFileData | undefined> => {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isSafeInteger(declared) && declared > maxBytes) {
    throw tooLarge();
  }
  if (!request.body) {
    return undefined;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = pieceReader(request.body);
  for (;;) {
    const piece = await reader.read();
    if (!piece) {
      break;
    }
    size += piece.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => null);
      throw tooLarge();
    }
    chunks.push(piece);
  }
  if (size === 0) {
    return undefined;
  }
  return { originalname, size, buffer: Buffer.concat(chunks) };
};
