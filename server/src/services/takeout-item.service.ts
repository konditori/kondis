import { Effect } from 'effect';
import type { TakeoutActivityMetadataDto } from 'src/dtos/upload.dto';
import { squashCause, type EffectRepository } from 'src/effect';
import { TakeoutImportItemTerminalStatus, type TakeoutImportItemKind } from 'src/enum';
import { InfrastructureError } from 'src/errors';
import type { BegunTakeoutItem, TakeoutRepository } from 'src/repositories/takeout.repository';
import type { BufferedUploadedFileData } from 'src/types/uploads';
import { asErrorMessage } from 'src/utils/misc';

/**
An activity unpacked from a takeout, with what the archive says about it.
*/
export type UnpackedActivity = { metadata: TakeoutActivityMetadataDto; file: BufferedUploadedFileData };

/**
What to tell the user about an error, looking through the wrapper around a failed driver call.
*/
export const describeTakeoutError = (error: unknown): string => {
  if (error instanceof InfrastructureError && error.cause instanceof Error) {
    return error.cause.message;
  }
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return String(error);
};

export function submitTakeoutItem<E>(
  repository: EffectRepository<TakeoutRepository>,
  importId: string,
  userId: string,
  itemKey: string,
  kind: TakeoutImportItemKind,
  submit: (begun: BegunTakeoutItem) => Effect.Effect<unknown, E>,
  // The checksum of the item's file: beginning the item then also finds the user's upload of the same bytes.
  checksum?: string,
): Effect.Effect<boolean, E | InfrastructureError> {
  // Persist the item state even if the caller is interrupted during a driver write.
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const begun = yield* repository.beginItem(importId, userId, itemKey, kind, checksum);
      if (!begun) {
        return false;
      }
      yield* submit(begun).pipe(
        Effect.zipRight(repository.markQueued(importId, itemKey)),
        Effect.catchAllCause((cause) =>
          repository
            .completeItem(importId, itemKey, TakeoutImportItemTerminalStatus.Failed, asErrorMessage(squashCause(cause)))
            .pipe(Effect.zipRight(Effect.failCause(cause))),
        ),
      );
      return true;
    }),
  );
}
