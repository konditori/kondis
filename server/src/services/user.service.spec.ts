import { describe, expect, it, vi } from 'vitest';

import { JobStatus } from 'src/enum';
import { NotFoundError } from 'src/errors';
import type { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { sharpImageProcessor } from 'src/repositories/node/sharp-image-processor';
import type { SocialRepository } from 'src/repositories/social.repository';
import type { UserRepository } from 'src/repositories/user.repository';
import { UserService } from 'src/services/user.service';
import { newServiceDeps, newTestService } from 'test/utils';

const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const setup = () => {
  const mocks = {
    users: {
      findById: vi.fn(),
      getAvatar: vi.fn(),
      setAvatar: vi.fn(),
      clearAvatar: vi.fn(),
    } as unknown as UserRepository,
    social: { canSeeProfile: vi.fn() } as unknown as SocialRepository,
    storage: {
      buildUserAvatarPath: vi.fn(() => 'avatars/user-1.webp'),
      write: vi.fn(),
      read: vi.fn(),
      delete: vi.fn(),
      absolutePath: vi.fn((path: string) => `/storage/${path}`),
    } as unknown as FileSystemStorageRepository,
  };
  return newTestService(
    UserService,
    [
      newServiceDeps({
        userRepository: mocks.users,
        socialRepository: mocks.social,
        storageRepository: mocks.storage,
      }),
      sharpImageProcessor,
    ],
    mocks,
  );
};

describe(UserService.name, () => {
  it('converts and stores a profile picture', async () => {
    const { sut, mocks } = setup();
    vi.mocked(mocks.users.getAvatar).mockResolvedValue({ avatar_path: null } as never);

    await expect(
      sut.uploadAvatar('user-1', { originalname: 'profile.jpg', buffer: image, size: image.length }),
    ).resolves.toEqual({
      avatarUrl: '/api/v1/users/user-1/avatar',
    });

    const storedImage = vi.mocked(mocks.storage.write).mock.calls[0]?.[1];
    expect(storedImage).toBeInstanceOf(Buffer);
    expect(storedImage?.equals(image)).toBe(false);
    expect(mocks.users.setAvatar).toHaveBeenCalledWith(
      'user-1',
      'avatars/user-1.webp',
      'image/webp',
      storedImage!.length,
    );
  });

  it('takes a picture whose small copy cannot be stored', async () => {
    const { sut, mocks } = setup();
    vi.mocked(mocks.users.getAvatar).mockResolvedValue({ avatar_path: null } as never);
    vi.mocked(mocks.storage.write)
      .mockResolvedValueOnce()
      .mockRejectedValueOnce(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));

    await sut.uploadAvatar('user-1', { originalname: 'profile.jpg', buffer: image, size: image.length });

    expect(mocks.users.setAvatar).toHaveBeenCalledOnce();
    const [, [smallPath]] = vi.mocked(mocks.storage.write).mock.calls;
    expect(smallPath).toMatch(/^avatars\/user-1-256-\d+\.webp$/);
    expect(mocks.storage.delete).toHaveBeenCalledExactlyOnceWith(smallPath);
  });

  it('keeps no small copy of a picture that was removed while the copy was made', async () => {
    const { sut, mocks } = setup();
    vi.mocked(mocks.users.findById).mockResolvedValue({ id: 'user-1' } as never);
    vi.mocked(mocks.users.getAvatar)
      .mockResolvedValueOnce({ avatar_path: 'avatars/user-1.webp', avatar_size: 70 } as never)
      .mockResolvedValueOnce({ avatar_path: null, avatar_size: null } as never);
    vi.mocked(mocks.storage.read).mockResolvedValue(image);

    await expect(sut.handleAvatarUpload({ userId: 'user-1' })).resolves.toBe(JobStatus.Skipped);

    expect(vi.mocked(mocks.storage.write).mock.calls.map(([path]) => path)).toEqual(['avatars/user-1-256-70.webp']);
    expect(mocks.storage.delete).toHaveBeenCalledExactlyOnceWith('avatars/user-1-256-70.webp');
  });

  it('processes a staged avatar through the queue handler and removes the temporary file', async () => {
    const { sut, mocks } = setup();
    vi.mocked(mocks.users.findById).mockResolvedValue({ id: 'user-1' } as never);
    vi.mocked(mocks.users.getAvatar).mockResolvedValue({ avatar_path: null } as never);
    vi.mocked(mocks.storage.read).mockResolvedValue(image);

    await expect(sut.handleAvatarUpload({ userId: 'user-1', storagePath: 'temporary/profile.jpg' })).resolves.toBe(
      JobStatus.Success,
    );

    expect(mocks.storage.delete).toHaveBeenCalledWith('temporary/profile.jpg');
  });

  it('skips a queued avatar when its user no longer exists', async () => {
    const { sut, mocks } = setup();
    vi.mocked(mocks.users.findById).mockResolvedValue(undefined);

    await expect(sut.handleAvatarUpload({ userId: 'missing', storagePath: 'temporary/profile.jpg' })).resolves.toBe(
      JobStatus.Skipped,
    );
    expect(mocks.storage.read).not.toHaveBeenCalled();
  });

  it('removes an avatar and enforces profile visibility', async () => {
    const { sut, mocks } = setup();
    vi.mocked(mocks.users.getAvatar).mockResolvedValue({ avatar_path: 'avatars/user-1.webp' } as never);
    vi.mocked(mocks.social.canSeeProfile).mockResolvedValue(false);

    await sut.clearAvatar('user-1');
    expect(mocks.users.clearAvatar).toHaveBeenCalledWith('user-1');
    expect(mocks.storage.delete).toHaveBeenCalledWith('avatars/user-1.webp');
    await expect(sut.avatarFile('user-1', 'viewer-1')).rejects.toBeInstanceOf(NotFoundError);
  });
});
