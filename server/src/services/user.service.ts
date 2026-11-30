import { Effect } from 'effect';
import sharp from 'sharp';
import { fromPromise, runEffect } from 'src/effect';

import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { JobName, JobStatus } from 'src/enum';
import { BadRequestException, NotFoundException, PayloadTooLargeException } from 'src/errors';
import { BaseService } from 'src/services/base.service';
import type { JobOf } from 'src/types/jobs';
import type { BufferedUploadedFileData } from 'src/types/uploads';

const AVATAR_SIZE = 512;
const AVATAR_MIME_TYPE = 'image/webp';

export class UserService extends BaseService {
  updateProfile(userId: string, firstName: string, lastName: string) {
    return Effect.gen(this, function* () {
      yield* fromPromise(() => this.userRepository.setNameParts(userId, firstName, lastName));
      const updated = yield* fromPromise(() => this.userRepository.findById(userId));
      if (!updated) {
        return yield* Effect.fail(new NotFoundException('User does not exist'));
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
    return fromPromise(async () => {
      if (!file) {
        throw new BadRequestException('Missing profile picture');
      }
      if (file.buffer.length > UPLOAD_LIMITS.avatarFileBytes) {
        throw new PayloadTooLargeException(`Profile picture exceeds ${UPLOAD_LIMITS.avatarFileBytes} bytes`);
      }

      let image: Buffer;
      try {
        image = await sharp(file.buffer, { limitInputPixels: UPLOAD_LIMITS.imagePixels })
          .rotate()
          .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover' })
          .webp({ quality: 86 })
          .toBuffer();
      } catch {
        throw new BadRequestException('Profile picture is not a supported image');
      }

      const path = this.storageRepository.buildUserAvatarPath(userId);
      const previous = await this.userRepository.getAvatar(userId);
      await this.storageRepository.write(path, image);
      await this.userRepository.setAvatar(userId, path, AVATAR_MIME_TYPE, image.length);
      if (previous?.avatar_path && previous.avatar_path !== path) {
        await this.storageRepository.delete(previous.avatar_path);
      }
      return { avatarUrl: `/api/v1/users/${userId}/avatar` };
    });
  }

  handleAvatarUpload({ userId, storagePath }: JobOf<JobName.UserAvatarUpload>): Effect.Effect<JobStatus, Error> {
    return fromPromise(async () => {
      if (!(await this.userRepository.findById(userId))) {
        return JobStatus.Skipped;
      }
      try {
        const buffer = await this.storageRepository.read(storagePath);
        await runEffect(this.uploadAvatar(userId, { originalname: 'profile.jpg', buffer, size: buffer.length }));
        return JobStatus.Success;
      } finally {
        await this.storageRepository.delete(storagePath);
      }
    });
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
        return yield* Effect.fail(new NotFoundException('Profile picture does not exist'));
      }
      const avatar = yield* fromPromise(() => this.userRepository.getAvatar(userId));
      if (!avatar?.avatar_path || !avatar.avatar_mime_type || !avatar.avatar_size) {
        return yield* Effect.fail(new NotFoundException('Profile picture does not exist'));
      }
      return avatar;
    });
  }

  avatarAbsolutePath(path: string): string {
    return this.storageRepository.reference(path);
  }
}
