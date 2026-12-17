import { ACTIVITY_UPLOAD_FIELDS } from 'src/config/upload-formats';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { UploadKind } from 'src/enum';
import { BadRequestError, PayloadTooLargeError } from 'src/errors';
import type { ActivityFileUpload, ImageUpload, UploadReader } from 'src/types';
import type { UploadedFileData } from 'src/types/uploads';

const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const requestLimitFor = (kind: Parameters<UploadReader['read']>[2]): number => {
  switch (kind) {
    case UploadKind.Activity: {
      return UPLOAD_LIMITS.activityFileBytes;
    }
    case UploadKind.Avatar: {
      return UPLOAD_LIMITS.avatarFileBytes;
    }
    case UploadKind.Image: {
      return UPLOAD_LIMITS.imageFileBytes;
    }
  }
  throw new Error(`Unsupported upload kind: ${kind}`);
};

const toFile = async (value: FormDataEntryValue) => {
  if (!(value instanceof File)) {
    throw new BadRequestError({ message: 'The file form field must contain a file' });
  }
  return {
    originalname: value.name || 'upload.bin',
    size: value.size,
    buffer: Buffer.from(await value.arrayBuffer()),
  };
};

const activityFields = (form: FormData): ActivityFileUpload['fields'] => {
  const fields: ActivityFileUpload['fields'] = {};
  for (const name of ACTIVITY_UPLOAD_FIELDS) {
    const values = form.getAll(name);
    if (values.length === 0) {
      continue;
    }
    const [value] = values;
    if (values.length > 1 || typeof value !== 'string') {
      throw new BadRequestError({ message: `Send the ${name} field once, as text` });
    }
    if (value.length > UPLOAD_LIMITS.activityFieldBytes) {
      throw new BadRequestError({ message: `The ${name} field is too long` });
    }
    fields[name] = value;
  }
  return fields;
};

export const workerUploadReader: UploadReader = {
  async read(request, _platform, kind): Promise<ActivityFileUpload | UploadedFileData | ImageUpload | undefined> {
    const contentLength = Number(request.headers.get('content-length'));
    if (Number.isSafeInteger(contentLength) && contentLength > requestLimitFor(kind) + MULTIPART_OVERHEAD_BYTES) {
      throw new PayloadTooLargeError({ message: 'Multipart upload exceeds the configured Worker request limit' });
    }
    const form = await request.formData();
    const value = form.get('file');
    if (kind === UploadKind.Activity) {
      return { file: value === null ? undefined : await toFile(value), fields: activityFields(form) };
    }
    if (value === null) {
      return undefined;
    }
    const file = await toFile(value);
    if (kind === UploadKind.Image) {
      const caption = form.get('caption');
      return { file, caption: typeof caption === 'string' ? caption : undefined };
    }
    return file;
  },
};
