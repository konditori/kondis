import { Effect } from 'effect';

import type { StoragePathMethod, StorageRepository } from 'src/contracts/storage.repository';
import type { EffectRepository } from 'src/effect';
import type { StoredTakeoutArchive } from 'src/repositories/takeout.repository';

// Where chunk `index` of an import's takeout archive is stored. Kept out of temporary/, whose cleanup is by age.
export const takeoutChunkPath = (importId: string, index: number): string =>
  `takeouts/${importId}/${String(index).padStart(6, '0')}.part`;

export const takeoutChunkCount = (size: number, chunkSize: number): number => Math.ceil(size / chunkSize);

// Delete every chunk of an archive. A chunk that was never written is ignored.
export const deleteTakeoutArchive = (
  storage: EffectRepository<StorageRepository, StoragePathMethod>,
  archive: StoredTakeoutArchive,
) =>
  Effect.forEach(
    Array.from({ length: takeoutChunkCount(archive.size, archive.chunkSize) }, (_, index) => index),
    (index) => Effect.ignore(storage.delete(takeoutChunkPath(archive.importId, index))),
    { concurrency: 8, discard: true },
  );
