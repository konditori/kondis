import { WorkerActivityImageService } from 'src/services/worker-activity-image.service';
import { newServiceDeps, newTestService } from 'test/utils';
import { describe, expect, it, vi } from 'vitest';

const ACTIVITY_ID = '00000000-0000-4000-8000-000000000001';
const IMAGE_ID = '00000000-0000-4000-8000-000000000002';

describe(WorkerActivityImageService.name, () => {
  it('lists the ready photos with the addresses of their files', async () => {
    const listReadyWithFiles = vi.fn().mockResolvedValue([
      {
        id: IMAGE_ID,
        activity_id: ACTIVITY_ID,
        kind: 'image',
        caption: null,
        sort_order: 0,
        width: 1200,
        height: 800,
        duration_ms: null,
        status: 'ready',
        progress: null,
        error: null,
        processing_version: 1,
        files: [
          { variant: 'original', storage_path: 'images/original.jpg' },
          { variant: 'preview', storage_path: 'images/preview.webp' },
        ],
      },
    ]);
    const { sut } = newTestService(
      WorkerActivityImageService,
      [
        newServiceDeps({
          activityRepository: { getById: vi.fn().mockResolvedValue({ id: ACTIVITY_ID }) } as never,
          socialRepository: { canViewActivity: vi.fn().mockResolvedValue(true) } as never,
          mediaRepository: { listReadyWithFiles } as never,
        }),
      ],
      {},
    );

    await expect(sut.list(ACTIVITY_ID, 'viewer')).resolves.toEqual([
      expect.objectContaining({
        id: IMAGE_ID,
        status: 'ready',
        original: `/api/v1/activity-images/${IMAGE_ID}/original`,
        preview: `/api/v1/activity-images/${IMAGE_ID}/preview`,
        thumbnail: null,
        medium: null,
      }),
    ]);
    expect(listReadyWithFiles).toHaveBeenCalledExactlyOnceWith([ACTIVITY_ID]);
  });

  it.each([
    [1, ['images/original.jpg', 'images/preview.jpg']],
    [2, ['images/original.jpg', 'images/preview.jpg', 'images/medium.webp']],
  ])('deletes every stored file of a photo of version %i', async (processing_version, paths) => {
    const transaction = {};
    const queue = vi.fn(() => Promise.resolve());
    const { sut } = newTestService(
      WorkerActivityImageService,
      [
        newServiceDeps({
          activityRepository: { getById: vi.fn().mockResolvedValue({ id: ACTIVITY_ID }) } as never,
          databaseRepository: { withTransaction: (fn: (trx: unknown) => Promise<unknown>) => fn(transaction) } as never,
          jobRepository: { queue } as never,
          mediaRepository: {
            getById: vi.fn().mockResolvedValue({ id: IMAGE_ID, activity_id: ACTIVITY_ID, processing_version }),
            getFiles: vi.fn().mockResolvedValue([
              { variant: 'original', storage_path: 'images/original.jpg' },
              { variant: 'preview', storage_path: 'images/preview.jpg' },
            ]),
            delete: vi.fn().mockResolvedValue(undefined),
          } as never,
        }),
      ],
      {},
    );

    await expect(sut.delete(ACTIVITY_ID, IMAGE_ID, 'owner')).resolves.toBe(true);

    expect(queue).toHaveBeenCalledExactlyOnceWith({ name: 'FileDelete', data: { paths } }, { transaction });
  });
});
