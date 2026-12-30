import { expect, it, vi } from 'vitest';

import type { JobRepository } from 'src/contracts/job.repository';
import type { StorageRepository } from 'src/contracts/storage.repository';
import { WorkerUserService } from 'src/services/worker-user.service';
import type { JobItem } from 'src/types/jobs';
import { avatarUrl } from 'src/utils/avatar';
import { newServiceDeps, newTestService } from 'test/utils';

it('answers a new picture with the address it gets once the job has stored it', async () => {
  const queued: JobItem[] = [];
  const { sut } = newTestService(
    WorkerUserService,
    [
      newServiceDeps({
        cryptoRepository: { uuid: () => '00000000-0000-4000-8000-0123456789ab' } as never,
        jobRepository: {
          queue: (item: JobItem) => {
            queued.push(item);
            return Promise.resolve();
          },
        } as unknown as JobRepository,
        storageRepository: {
          buildTemporaryPath: () => 'temporary/profile.jpg',
          buildUserAvatarPath: (id: string, version: string) => `avatars/${id}.${version}.webp`,
          write: vi.fn(),
        } as unknown as StorageRepository,
      }),
    ],
    {},
  );

  const answer = await sut.uploadAvatar('user-1', { originalname: 'a.jpg', buffer: Buffer.from('a'), size: 1 });

  const { storagePath, avatarPath } = queued[0].data as { storagePath: string; avatarPath: string };
  expect(storagePath).toBe('temporary/profile.jpg');
  expect(answer).toEqual({ avatarUrl: '/api/v1/users/user-1/avatar?v=0123456789ab', queued: true });
  expect(avatarUrl('user-1', avatarPath)).toBe(answer.avatarUrl);
});
