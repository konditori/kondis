import { Effect } from 'effect';
import { squashCause, type EffectRepository } from 'src/effect';
import { TakeoutImportItemTerminalStatus, type TakeoutImportItemKind } from 'src/enum';
import type { InfrastructureError } from 'src/errors';
import type { BegunTakeoutItem, TakeoutRepository } from 'src/repositories/takeout.repository';
import { asErrorMessage } from 'src/utils/misc';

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
