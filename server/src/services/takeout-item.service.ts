import { Effect } from 'effect';
import { squashCause, type EffectRepository } from 'src/effect';
import { TakeoutImportItemTerminalStatus, type TakeoutImportItemKind } from 'src/enum';
import type { InfrastructureError } from 'src/errors';
import type { TakeoutRepository } from 'src/repositories/takeout.repository';
import { asErrorMessage } from 'src/utils/misc';

export function submitTakeoutItem<E>(
  repository: EffectRepository<TakeoutRepository>,
  importId: string,
  userId: string,
  itemKey: string,
  kind: TakeoutImportItemKind,
  submit: Effect.Effect<unknown, E>,
): Effect.Effect<boolean, E | InfrastructureError> {
  // Persist the item state even if the caller is interrupted during a driver write.
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const started = yield* repository.beginItem(importId, userId, itemKey, kind);
      if (!started) {
        return false;
      }
      yield* submit.pipe(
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
