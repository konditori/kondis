import { Effect } from 'effect';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import type { ProfileChanges } from 'src/dtos/user.dto';
import { JobName } from 'src/enum';
import { BadRequestError, NotFoundError, PayloadTooLargeError, type AppError } from 'src/errors';
import { BaseService } from 'src/services/base.service';
import type { BufferedUploadedFileData } from 'src/types/uploads';
import { avatarUrl, smallAvatarPath } from 'src/utils/avatar';

export class WorkerUserService extends BaseService {
  updateProfile(userId: string, changes: ProfileChanges) {
    return Effect.gen(this, function* () {
      yield* this.userRepository.updateProfile(userId, changes);
      const updated = yield* this.userRepository.findById(userId);
      if (!updated) {
        return yield* Effect.fail(new NotFoundError({ message: 'User does not exist' }));
      }
      return {
        id: updated.id,
        email: updated.email,
        firstName: updated.first_name,
        lastName: updated.last_name,
        role: updated.role,
        avatarUrl: avatarUrl(updated.id, updated.avatar_path, this.mediaBaseUrl),
        unitSystem: updated.unit_system,
      };
    });
  }

  uploadAvatar(userId: string, file: BufferedUploadedFileData | undefined) {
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
        yield* Effect.gen(this, function* () {
          yield* this.jobRepository.queue({
            name: JobName.UserAvatarUpload,
            data: { userId, storagePath, avatarPath },
          });
        }).pipe(
          Effect.catchAllCause((cause) =>
            Effect.gen(this, function* () {
              yield* Effect.ignore(this.storageRepository.delete(storagePath));
              return yield* Effect.failCause(cause);
            }),
          ),
        );
        return { avatarUrl: avatarUrl(userId, avatarPath, this.mediaBaseUrl), queued: true };
      }),
    );
  }

  clearAvatar(userId: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const previous = yield* this.userRepository.clearAvatar(userId);
      const avatarPath = previous?.avatar_path;
      if (!avatarPath) {
        return;
      }
      yield* this.storageRepository.delete(avatarPath);
      const smallPath = smallAvatarPath(previous);
      if (smallPath) {
        yield* this.storageRepository.delete(smallPath);
      }
    });
  }

  avatarFile(userId: string, viewerId: string) {
    return Effect.gen(this, function* () {
      if (!(yield* this.socialRepository.canSeeProfile(viewerId, userId))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Profile picture does not exist' }));
      }
      const avatar = yield* this.userRepository.getAvatar(userId);
      if (!avatar?.avatar_path || !avatar.avatar_mime_type || !avatar.avatar_size) {
        return yield* Effect.fail(new NotFoundError({ message: 'Profile picture does not exist' }));
      }
      return avatar;
    });
  }

  avatarAbsolutePath(path: string): string {
    return this.storageRepository.reference(path);
  }
}
