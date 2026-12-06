import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { UploadKind } from 'src/enum';
import { BadRequestError, PayloadTooLargeError } from 'src/errors';
import type { ImageUpload, TakeoutActivityUpload, UploadReader } from 'src/types';
import type { UploadedFileData } from 'src/types/uploads';

const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const requestLimitFor = (kind: Parameters<UploadReader['read']>[2]): number => {
  switch (kind) {
    case UploadKind.Activity:
    case UploadKind.TakeoutActivity: {
      return UPLOAD_LIMITS.activityFileBytes;
    }
    case UploadKind.Avatar: {
      return UPLOAD_LIMITS.avatarFileBytes;
    }
    case UploadKind.TakeoutPhoto:
    case UploadKind.Image: {
      return UPLOAD_LIMITS.imageFileBytes;
    }
  }
  throw new Error(`Unsupported upload kind: ${kind}`);
};

export const workerUploadReader: UploadReader = {
  async read(request, _platform, kind): Promise<UploadedFileData | TakeoutActivityUpload | ImageUpload | undefined> {
    const contentLength = Number(request.headers.get('content-length'));
    if (Number.isSafeInteger(contentLength) && contentLength > requestLimitFor(kind) + MULTIPART_OVERHEAD_BYTES) {
      throw new PayloadTooLargeError({ message: 'Multipart upload exceeds the configured Worker request limit' });
    }
    const form = await request.formData();
    const value = form.get('file');
    const metadata = form.get('metadata');
    if (value === null) {
      return kind === UploadKind.TakeoutActivity || kind === UploadKind.TakeoutPhoto
        ? ({ file: undefined, metadata: metadata?.toString() } satisfies TakeoutActivityUpload)
        : undefined;
    }
    if (!(value instanceof File)) {
      throw new BadRequestError({ message: 'The file form field must contain a file' });
    }
    const file = {
      originalname: value.name || 'upload.bin',
      size: value.size,
      buffer: Buffer.from(await value.arrayBuffer()),
    };
    if (kind === UploadKind.Image) {
      const caption = form.get('caption');
      return { file, caption: typeof caption === 'string' ? caption : undefined };
    }
    return kind === UploadKind.TakeoutActivity || kind === UploadKind.TakeoutPhoto
      ? { file, metadata: metadata?.toString() }
      : file;
  },
};
