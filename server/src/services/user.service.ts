import { Effect } from 'effect';
import type { ImageProcessor } from 'src/contracts/image-processor';
import { fromPromise } from 'src/effect';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import type { ProfileChanges } from 'src/dtos/user.dto';
import { JobName, JobStatus } from 'src/enum';
import { BadRequestError, NotFoundError, PayloadTooLargeError, type AppError } from 'src/errors';
import { BaseService, type BaseServiceDeps } from 'src/services/base.service';
import type { JobOf } from 'src/types/jobs';
import type { BufferedUploadedFileData } from 'src/types/uploads';
import { smallAvatarPath } from 'src/utils/avatar';
import { asErrorMessage } from 'src/utils/misc';

const AVATAR_MIME_TYPE = 'image/webp';

export class UserService extends BaseService {
  constructor(
    deps: BaseServiceDeps,
    private readonly images: ImageProcessor,
  ) {
    super(deps);
  }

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
        avatarUrl: updated.avatar_path ? `/api/v1/users/${updated.id}/avatar` : null,
        unitSystem: updated.unit_system,
      };
    });
  }

  uploadAvatar(userId: string, file: BufferedUploadedFileData | undefined) {
    return Effect.gen(this, function* () {
      if (!file) {
        return yield* Effect.fail(new BadRequestError({ message: 'Missing profile picture' }));
      }
      if (file.buffer.length > UPLOAD_LIMITS.avatarFileBytes) {
        return yield* Effect.fail(
          new PayloadTooLargeError({ message: `Profile picture exceeds ${UPLOAD_LIMITS.avatarFileBytes} bytes` }),
        );
      }
      const { data: image } = yield* fromPromise(() => this.images.transform(file.buffer, 'avatar')).pipe(
        Effect.mapError(() => new BadRequestError({ message: 'Profile picture is not a supported image' })),
      );
      const path = this.storageRepository.buildUserAvatarPath(userId);
      const previous = yield* this.userRepository.getAvatar(userId);
      const previousPath = previous?.avatar_path;
      yield* this.storageRepository.write(path, image);
      const smallPath = smallAvatarPath({ avatar_path: path, avatar_size: image.length })!;
      yield* this.storeSmallAvatar(smallPath, image);
      yield* this.userRepository.setAvatar(userId, path, AVATAR_MIME_TYPE, image.length);
      if (previousPath && previousPath !== path) {
        yield* this.storageRepository.delete(previousPath);
      }
      const previousSmallPath = smallAvatarPath(previous);
      if (previousSmallPath && previousSmallPath !== smallPath) {
        yield* this.storageRepository.delete(previousSmallPath);
      }
      return { avatarUrl: `/api/v1/users/${userId}/avatar` };
    });
  }

  handleAvatarUpload({ userId, storagePath }: JobOf<JobName.UserAvatarUpload>): Effect.Effect<JobStatus, AppError> {
    return Effect.uninterruptible(
      Effect.gen(this, function* () {
        if (!(yield* this.userRepository.findById(userId))) {
          return JobStatus.Skipped;
        }
        if (!storagePath) {
          return yield* this.addSmallAvatar(userId);
        }
        const buffer = yield* this.storageRepository.read(storagePath);
        yield* this.uploadAvatar(userId, { originalname: 'profile.jpg', buffer, size: buffer.length });
        yield* this.storageRepository.delete(storagePath);
        return JobStatus.Success;
      }),
    );
  }

  // The small copy of a picture that was stored without one.
  private addSmallAvatar(userId: string): Effect.Effect<JobStatus, AppError> {
    return Effect.gen(this, function* () {
      const avatar = yield* this.userRepository.getAvatar(userId);
      const smallPath = smallAvatarPath(avatar);
      if (!avatar?.avatar_path || !smallPath) {
        return JobStatus.Skipped;
      }
      const image = yield* this.storageRepository.read(avatar.avatar_path);
      const stored = yield* this.storeSmallAvatar(smallPath, image);
      // The user may have removed or replaced the picture meanwhile. Then nothing else would delete this copy.
      if (smallAvatarPath(yield* this.userRepository.getAvatar(userId)) !== smallPath) {
        yield* this.storageRepository.delete(smallPath);
        return JobStatus.Skipped;
      }
      return stored ? JobStatus.Success : JobStatus.Failed;
    });
  }

  // Without a small copy people get the picture itself, so failing to make one is not an error.
  private storeSmallAvatar(smallPath: string, image: Buffer): Effect.Effect<boolean> {
    return Effect.gen(this, function* () {
      const { data } = yield* fromPromise(() => this.images.transform(image, 'avatar-small'));
      yield* this.storageRepository.write(smallPath, data);
      return true;
    }).pipe(
      Effect.catchAll((error) =>
        Effect.gen(this, function* () {
          this.logger.warn(`Could not store ${smallPath}: ${asErrorMessage(error)}`);
          yield* Effect.ignore(this.storageRepository.delete(smallPath));
          return false;
        }),
      ),
    );
  }

  clearAvatar(userId: string): Effect.Effect<void, AppError> {
    return Effect.gen(this, function* () {
      const previous = yield* this.userRepository.getAvatar(userId);
      const avatarPath = previous?.avatar_path;
      if (!avatarPath) {
        return;
      }
      yield* this.userRepository.clearAvatar(userId);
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
