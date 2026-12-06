import { Effect } from 'effect';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { fromPromise } from 'src/effect';
import { JobName } from 'src/enum';
import { BadRequestError, NotFoundError, PayloadTooLargeError } from 'src/errors';
import { BaseService } from 'src/services/base.service';
import type { BufferedUploadedFileData } from 'src/types/uploads';

export class WorkerUserService extends BaseService {
  updateProfile(userId: string, firstName: string, lastName: string) {
    return Effect.gen(this, function* () {
      yield* fromPromise(() => this.userRepository.setNameParts(userId, firstName, lastName));
      const updated = yield* fromPromise(() => this.userRepository.findById(userId));
      if (!updated) {
        return yield* Effect.fail(new NotFoundError({ message: 'User does not exist' }));
      }
      return {
        id: updated.id,
        email: updated.email,
        firstName: updated.first_name,
        lastName: updated.last_name,
        role: updated.role,
        avatarUrl: updated.avatar_path ? `/api/v1/users/${updated.id}/avatar` : null,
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
        yield* fromPromise(() => this.storageRepository.write(storagePath, file.buffer));
        yield* Effect.gen(this, function* () {
          yield* fromPromise(() =>
            this.jobRepository.queue({ name: JobName.UserAvatarUpload, data: { userId, storagePath } }),
          );
        }).pipe(
          Effect.catchAllCause((cause) =>
            Effect.gen(this, function* () {
              yield* Effect.ignore(fromPromise(() => this.storageRepository.delete(storagePath)));
              return yield* Effect.failCause(cause);
            }),
          ),
        );
        return { avatarUrl: `/api/v1/users/${userId}/avatar`, queued: true };
      }),
    );
  }

  clearAvatar(userId: string): Effect.Effect<void, Error> {
    return Effect.gen(this, function* () {
      const previous = yield* fromPromise(() => this.userRepository.getAvatar(userId));
      const avatarPath = previous?.avatar_path;
      if (!avatarPath) {
        return;
      }
      yield* fromPromise(() => this.userRepository.clearAvatar(userId));
      yield* fromPromise(() => this.storageRepository.delete(avatarPath));
    });
  }

  avatarFile(userId: string, viewerId: string) {
    return Effect.gen(this, function* () {
      if (!(yield* fromPromise(() => this.socialRepository.canSeeProfile(viewerId, userId)))) {
        return yield* Effect.fail(new NotFoundError({ message: 'Profile picture does not exist' }));
      }
      const avatar = yield* fromPromise(() => this.userRepository.getAvatar(userId));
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
