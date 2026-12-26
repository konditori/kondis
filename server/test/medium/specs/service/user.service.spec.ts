import { dirname } from 'node:path';
import sharp from 'sharp';
import { promiseService, type PromiseService } from 'src/effect';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { JobRepository } from 'src/contracts/job.repository';
import { JobName, JobStatus } from 'src/enum';
import { MediaRepository } from 'src/repositories/media.repository';
import { FileSystemStorageRepository } from 'src/repositories/node/filesystem-storage.repository';
import { TakeoutRepository } from 'src/repositories/takeout.repository';
import { UserRepository } from 'src/repositories/user.repository';
import { StorageService } from 'src/services/storage.service';
import { UserService } from 'src/services/user.service';
import type { JobItem } from 'src/types/jobs';
import { smallAvatarPath } from 'src/utils/avatar';

import { createMediumFactory } from 'test/medium.factory';
import { createTestApp, type TestApp } from 'test/medium/test-app';
import { createMediumTestDatabase, resetMediumTestDatabase } from 'test/medium/test-db';
import { newServiceDeps } from 'test/utils';

const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const picture = (background: string) =>
  sharp({ create: { width: 600, height: 600, channels: 3, background } })
    .png()
    .toBuffer();

describe(UserService.name, () => {
  let db: ReturnType<typeof createMediumTestDatabase>;
  let testApp: TestApp;
  let users: UserRepository;
  let storage: FileSystemStorageRepository;
  let sut: PromiseService<UserService>;

  beforeAll(async () => {
    db = createMediumTestDatabase();
    testApp = await createTestApp();
    users = testApp.get(UserRepository);
    storage = testApp.get(FileSystemStorageRepository);
    sut = testApp.get(UserService);
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db);
  });

  afterAll(async () => {
    await testApp?.destroy();
    await db?.destroy();
  });

  it('processes a staged profile picture for a user', async () => {
    const user = await createMediumFactory(db).newUser();
    const storagePath = storage.buildTemporaryPath('.jpg');
    await storage.write(storagePath, image);

    await expect(sut.handleAvatarUpload({ userId: user.id, storagePath })).resolves.toBe(JobStatus.Success);

    const storedUser = await users.findById(user.id);
    expect(storedUser).toMatchObject({
      avatar_mime_type: 'image/webp',
      avatar_size: expect.any(Number),
      avatar_path: expect.stringMatching(/^avatars\/.*\.webp$/),
    });
    await expect(storage.read(storagePath)).rejects.toThrow();
    await expect(storage.read(storedUser!.avatar_path!)).resolves.toHaveLength(storedUser!.avatar_size!);
  });

  const files = async (userId: string) => {
    const { objects } = await storage.list(dirname(storage.buildUserAvatarPath(userId)));
    return objects.map(({ path }) => path);
  };
  const upload = async (userId: string, background: string) => {
    const buffer = await picture(background);
    await sut.uploadAvatar(userId, { originalname: 'profile.png', buffer, size: buffer.length });
    return (await users.getAvatar(userId))!;
  };

  it('keeps a small copy next to a picture until it is replaced or removed', async () => {
    const { id } = await createMediumFactory(db).newUser();

    const first = await upload(id, '#d02020');
    const firstSmall = smallAvatarPath(first)!;
    expect(await files(id)).toEqual([firstSmall, first.avatar_path]);
    await expect(sharp(await storage.read(firstSmall)).metadata()).resolves.toMatchObject({ width: 256, height: 256 });
    await expect(sharp(await storage.read(first.avatar_path!)).metadata()).resolves.toMatchObject({ width: 512 });

    const second = await upload(id, '#123456');
    expect(second.avatar_size).not.toBe(first.avatar_size);
    expect(await files(id)).toEqual([smallAvatarPath(second), second.avatar_path]);

    await sut.clearAvatar(id);
    expect(await files(id)).toEqual([]);
  });

  it('gives an older picture its small copy in the nightly cleanup and leaves the picture as it was', async () => {
    const { id } = await createMediumFactory(db).newUser();
    const avatar = await upload(id, '#d02020');
    const smallPath = smallAvatarPath(avatar)!;
    await storage.delete(smallPath);
    const before = await storage.read(avatar.avatar_path!);

    const queued: JobItem[] = [];
    const cleanup = promiseService(
      new StorageService(
        newServiceDeps({
          storageRepository: storage,
          jobRepository: {
            getReferencedTemporaryPaths: () => Promise.resolve(new Set<string>()),
            queueAll: (items: JobItem[]) => {
              // Users of other tests stay in the database.
              queued.push(...items.filter(({ data }) => 'userId' in data && data.userId === id));
              return Promise.resolve();
            },
          } as unknown as JobRepository,
          mediaRepository: new MediaRepository(db),
          takeoutRepository: new TakeoutRepository(db),
          userRepository: users,
        }),
      ),
    );
    await cleanup.handleTemporaryFileCleanup();
    expect(queued).toEqual([{ name: JobName.UserAvatarUpload, data: { userId: id } }]);

    await expect(sut.handleAvatarUpload({ userId: id })).resolves.toBe(JobStatus.Success);
    await expect(sharp(await storage.read(smallPath)).metadata()).resolves.toMatchObject({ width: 256, height: 256 });
    await expect(storage.read(avatar.avatar_path!)).resolves.toEqual(before);
    expect(await users.getAvatar(id)).toEqual(avatar);

    queued.length = 0;
    await cleanup.handleTemporaryFileCleanup();
    expect(queued).toEqual([]);
  });
});
