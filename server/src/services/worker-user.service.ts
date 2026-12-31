import { Effect } from 'effect';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { JobName } from 'src/enum';
import { BadRequestError, PayloadTooLargeError } from 'src/errors';
import { UserService } from 'src/services/user.service';
import type { BufferedUploadedFileData } from 'src/types/uploads';
import { avatarUrl } from 'src/utils/avatar';

/**
Answers requests where a job processes the picture. That job is handled by UserService itself.
*/
export class WorkerUserService extends UserService {
  override uploadAvatar(userId: string, file: BufferedUploadedFileData | undefined) {
    return Effect.uninterruptible(
      Effect.gen(this, function* () {
        if (!file) {
          return yield* Effect.fail(new BadRequestError({ message: 'Missing profile picture' }));
        }
        if (file.buffer.length > UPLOAD_LIMITS.avatarFileBytes) {
          return yield* Effect.fail(
            new PayloadTooLargeError({ message: `Profile picture exceeds ${UPLOAD_LIMITS.avatarFileBytes} bytes` }),
          );
        }
        const storagePath = this.storageRepository.buildTemporaryPath('.jpg');
        const avatarPath = this.storageRepository.buildUserAvatarPath(userId, this.cryptoRepository.uuid().slice(-12));
        yield* this.storageRepository.write(storagePath, file.buffer);
        yield* this.jobRepository
          .queue({ name: JobName.UserAvatarUpload, data: { userId, storagePath, avatarPath } })
          .pipe(Effect.onError(() => Effect.ignore(this.storageRepository.delete(storagePath))));
        return { avatarUrl: avatarUrl(userId, avatarPath, this.mediaBaseUrl), queued: true };
      }),
    );
  }
}
