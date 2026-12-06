import { Effect, Exit, Runtime } from 'effect';
import { InfrastructureError } from 'src/errors';
import type { KondisTransaction } from 'src/types';

export abstract class TransactionRepository {
  abstract withTransaction<T>(fn: (transaction: KondisTransaction) => Promise<T>): Promise<T>;
}

/**
Carries a failed Exit through the driver so it rolls back, then is unwrapped again.
*/
class Rollback<A, E> {
  constructor(readonly exit: Exit.Exit<A, E>) {}
}

/**
Run Effect work in one database transaction. The driver keeps commit and rollback; any failure of `work`
rolls back and is re-raised with its original type, so domain errors stay typed across the boundary.
*/
export function inTransaction<A, E, R>(
  repository: TransactionRepository,
  work: (transaction: KondisTransaction) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | InfrastructureError, R> {
  return Effect.flatMap(Effect.runtime<R>(), (runtime) =>
    Effect.tryPromise({
      try: () =>
        repository
          .withTransaction(async (transaction): Promise<Exit.Exit<A, E>> => {
            const exit = await Runtime.runPromiseExit(runtime, work(transaction));
            if (Exit.isFailure(exit)) {
              throw new Rollback(exit);
            }
            return exit;
          })
          .catch((error: unknown) => {
            if (error instanceof Rollback) {
              return error.exit as Exit.Exit<A, E>;
            }
            throw error;
          }),
      catch: InfrastructureError.from,
    }),
  ).pipe(Effect.flatten, Effect.uninterruptible);
}
