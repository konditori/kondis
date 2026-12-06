import { Effect } from 'effect';
import { fromPromise, squashCause } from 'src/effect';
import { TakeoutImportItemTerminalStatus, type TakeoutImportItemKind } from 'src/enum';
import type { TakeoutRepository } from 'src/repositories/takeout.repository';
import { asErrorMessage } from 'src/utils/misc';

export function submitTakeoutItem(
  repository: TakeoutRepository,
  importId: string,
  userId: string,
  itemKey: string,
  kind: TakeoutImportItemKind,
  submit: Effect.Effect<unknown, Error>,
): Effect.Effect<boolean, Error> {
  // Persist the item state even if the caller is interrupted during a driver write.
  return Effect.uninterruptible(
    Effect.gen(function* () {
      const started = yield* fromPromise(() => repository.beginItem(importId, userId, itemKey, kind));
      if (!started) {
        return false;
      }
      yield* submit.pipe(
        Effect.zipRight(fromPromise(() => repository.markQueued(importId, itemKey))),
        Effect.catchAllCause((cause) =>
          fromPromise(() =>
            repository.completeItem(
              importId,
              itemKey,
              TakeoutImportItemTerminalStatus.Failed,
              asErrorMessage(squashCause(cause)),
            ),
          ).pipe(Effect.zipRight(Effect.failCause(cause))),
        ),
      );
      return true;
    }),
  );
}
