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
      }),
    ]);
    expect(listReadyWithFiles).toHaveBeenCalledExactlyOnceWith([ACTIVITY_ID]);
  });
});
