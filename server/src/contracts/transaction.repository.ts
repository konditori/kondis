import { Effect } from 'effect';
import { fromPromise, runEffect } from 'src/effect';
import type { KondisTransaction } from 'src/types';

export abstract class TransactionRepository {
  abstract withTransaction<T>(fn: (transaction: KondisTransaction) => Promise<T>): Promise<T>;
}

/**
Keep commit and rollback with the driver while composing transaction work in Effect.
*/
export function inTransaction<A>(
  repository: TransactionRepository,
  work: (transaction: KondisTransaction) => Effect.Effect<A, Error>,
): Effect.Effect<A, Error> {
  return Effect.uninterruptible(
    fromPromise(() => repository.withTransaction((transaction) => runEffect(work(transaction)))),
  );
}
