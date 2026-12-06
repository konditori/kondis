import { Effect } from 'effect';
import { IMAGE_FILE_EXTENSIONS } from 'src/config/upload-formats';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import type { CryptoRepository } from 'src/contracts/crypto.repository';
import type { StorageRepository } from 'src/contracts/storage.repository';
import type { TakeoutPhotoMetadataDto } from 'src/dtos/upload.dto';
import type { EffectRepository } from 'src/effect';
import { BadRequestError, type InfrastructureError, PayloadTooLargeError } from 'src/errors';
import type { TakeoutRepository } from 'src/repositories/takeout.repository';
import type { UploadedFileData } from 'src/types/uploads';

// Stage one bounded photo at a time. Only server-generated storage paths reach jobs.
export function stageTakeoutPhoto(
  progress: EffectRepository<TakeoutRepository>,
  storage: EffectRepository<StorageRepository, 'buildTemporaryPath'>,
  crypto: EffectRepository<CryptoRepository>,
  importId: string,
  userId: string,
  metadata: TakeoutPhotoMetadataDto,
  file: UploadedFileData | undefined,
): Effect.Effect<boolean, BadRequestError | PayloadTooLargeError | InfrastructureError> {
  return Effect.gen(function* () {
    if (!file?.buffer) {
      return yield* Effect.fail(new BadRequestError({ message: 'Missing photo upload' }));
    }
    if (file.buffer.length > UPLOAD_LIMITS.imageFileBytes) {
      return yield* Effect.fail(new PayloadTooLargeError({ message: 'Photo exceeds the image size limit' }));
    }
    const extension = /\.[^./]+$/.exec(file.originalname)?.[0].toLowerCase();
    if (!extension || !IMAGE_FILE_EXTENSIONS.has(extension)) {
      return yield* Effect.fail(new BadRequestError({ message: 'Unsupported photo format' }));
    }
    const owner = yield* progress.get(importId, userId);
    if (!owner || ['completed', 'cancelled'].includes(owner.status)) {
      return false;
    }
    const buffer = file.buffer;
    const storagePath = storage.buildTemporaryPath(extension);
    yield* storage.write(storagePath, buffer);
    const accepted = yield* Effect.gen(function* () {
      return yield* progress.stagePhoto(importId, userId, metadata.itemKey, {
        ...metadata,
        originalName: file.originalname,
        storagePath,
        checksum: yield* crypto.sha256(buffer),
      });
    }).pipe(Effect.onError(() => Effect.ignore(storage.delete(storagePath))));
    if (!accepted) {
      yield* storage.delete(storagePath);
    }
    return accepted;
  });
}
