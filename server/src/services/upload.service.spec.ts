import { promiseService } from 'src/effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { StorageRepository } from 'src/contracts/storage.repository';
import type { TakeoutActivityMetadataDto } from 'src/dtos/upload.dto';
import type { TakeoutRepository } from 'src/repositories/takeout.repository';
import { UploadService } from 'src/services/upload.service';
import { newServiceDeps } from 'test/utils';

describe(UploadService.name, () => {
  const importId = '00000000-0000-4000-8000-000000000002';
  const userId = '00000000-0000-4000-8000-000000000001';
  const metadata: TakeoutActivityMetadataDto = {
    itemKey: 'activity:activities/lunch-walk.fit',
    originalName: 'lunch-walk.fit',
    name: null,
    description: null,
    tags: [],
  };
  const file = { originalname: 'lunch-walk.fit', size: 9, path: '/tmp/kondis-upload-test' };

  const beginItem = vi.fn<() => Promise<undefined>>();
  const deleteExternal = vi.fn(() => Promise.resolve());

  const setup = () =>
    promiseService(
      new UploadService(
        newServiceDeps({
          storageRepository: { deleteExternal } as unknown as StorageRepository,
          takeoutRepository: { beginItem } as unknown as TakeoutRepository,
        }),
      ),
    );

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('discards the uploaded takeout activity file when the item is not accepted', async () => {
    beginItem.mockResolvedValue(undefined);

    await expect(setup().submitTakeoutActivity(importId, userId, metadata, file)).resolves.toBe(false);

    expect(beginItem).toHaveBeenCalledWith(importId, userId, metadata.itemKey, expect.anything(), undefined);
    expect(deleteExternal).toHaveBeenCalledExactlyOnceWith(file.path);
  });

  it('ignores a missing file when the item is not accepted', async () => {
    beginItem.mockResolvedValue(undefined);

    await expect(setup().submitTakeoutActivity(importId, userId, metadata, undefined)).resolves.toBe(false);

    expect(deleteExternal).not.toHaveBeenCalled();
  });
});
