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

/**
Reads a request body into memory, giving up as soon as it passes `maximum` bytes. The web gateway drops
Content-Length, so the header cannot be relied on to refuse an oversized body.
*/
export const readBody = async (request: Request, maximum: number, tooLarge?: string): Promise<Buffer> => {
  if (Number(request.headers.get('content-length')) > maximum) {
    throw new PayloadTooLargeError({ message: tooLarge });
  }
  if (!request.body) {
    return Buffer.alloc(0);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = pieceReader(request.body);
  for (;;) {
    const piece = await reader.read();
    if (!piece) {
      return Buffer.concat(chunks);
    }
    size += piece.byteLength;
    if (size > maximum) {
      await reader.cancel().catch(() => null);
      throw new PayloadTooLargeError({ message: tooLarge });
    }
    chunks.push(piece);
  }
};

/**
Reads a raw request body into memory, refusing one larger than `maxBytes` whether or not it declared a length.
*/
export const readRawUpload = async (
  request: Request,
  maxBytes: number,
  originalname: string,
): Promise<BufferedUploadedFileData | undefined> => {
  const buffer = await readBody(request, maxBytes, 'The uploaded file is too large');
  return buffer.length > 0 ? { originalname, size: buffer.length, buffer } : undefined;
};
