import { Effect } from 'effect';
import { describe, expect, it, vi } from 'vitest';

import { inTransaction, TransactionRepository } from 'src/contracts/transaction.repository';
import { effectRepository, fromPromise, runEffect } from 'src/effect';
import { InfrastructureError, NotFoundError } from 'src/errors';
import type { KondisTransaction } from 'src/types';

class FakeTransactions extends TransactionRepository {
  readonly outcomes: string[] = [];

  async withTransaction<T>(fn: (transaction: KondisTransaction) => Promise<T>): Promise<T> {
    try {
      const result = await fn({} as KondisTransaction);
      this.outcomes.push('commit');
      return result;
    } catch (error) {
      this.outcomes.push('rollback');
      throw error;
    }
  }
}

describe(fromPromise.name, () => {
  it('reports rejections as infrastructure errors that keep the original cause', async () => {
    const cause = new Error('connection reset');
    const error = await Effect.runPromise(Effect.flip(fromPromise(() => Promise.reject(cause))));

    expect(error).toBeInstanceOf(InfrastructureError);
    expect(error.message).toBe('connection reset');
    expect(error.cause).toBe(cause);
  });
});

describe(runEffect.name, () => {
  it('rethrows the original rejection of an infrastructure failure', async () => {
    const cause = new Error('connection reset');

    await expect(runEffect(fromPromise(() => Promise.reject(cause)))).rejects.toBe(cause);
  });

  it('rethrows domain errors unchanged', async () => {
    const error = new NotFoundError({ message: 'Person does not exist' });

    await expect(runEffect(Effect.fail(error))).rejects.toBe(error);
  });
});

describe(effectRepository.name, () => {
  it('calls the repository only when the Effect runs, every time it runs', async () => {
    const repository = { find: vi.fn((id: string) => Promise.resolve({ id })) };
    const repositoryEffects = effectRepository(repository);

    const find = repositoryEffects.find('a');
    expect(repository.find).not.toHaveBeenCalled();

    await expect(Effect.runPromise(find)).resolves.toEqual({ id: 'a' });
    await Effect.runPromise(find);
    expect(repository.find).toHaveBeenCalledTimes(2);
  });

  it('keeps the repository as receiver and sees methods replaced after wrapping', async () => {
    class Repository {
      private readonly prefix = 'row';
      find(id: string): Promise<string> {
        return Promise.resolve(`${this.prefix}-${id}`);
      }
    }
    const repository = new Repository();
    const repositoryEffects = effectRepository(repository);

    await expect(Effect.runPromise(repositoryEffects.find('1'))).resolves.toBe('row-1');
    vi.spyOn(repository, 'find').mockResolvedValue('spied');
    await expect(Effect.runPromise(repositoryEffects.find('1'))).resolves.toBe('spied');
  });

  it('fails with an infrastructure error when the repository rejects', async () => {
    const repositoryEffects = effectRepository({ find: () => Promise.reject(new Error('timeout')) });

    const error = await Effect.runPromise(Effect.flip(repositoryEffects.find()));
    expect(error).toBeInstanceOf(InfrastructureError);
    expect(error.message).toBe('timeout');
  });
});

describe(inTransaction.name, () => {
  it('commits successful work and returns its value', async () => {
    const transactions = new FakeTransactions();

    await expect(Effect.runPromise(inTransaction(transactions, () => Effect.succeed(42)))).resolves.toBe(42);
    expect(transactions.outcomes).toEqual(['commit']);
  });

  it('rolls back and keeps typed domain failures', async () => {
    const transactions = new FakeTransactions();
    const failure = new NotFoundError({ message: 'Workout not found' });

    const error = await Effect.runPromise(Effect.flip(inTransaction(transactions, () => Effect.fail(failure))));

    expect(error).toBe(failure);
    expect(transactions.outcomes).toEqual(['rollback']);
  });

  it('rolls back on defects', async () => {
    const transactions = new FakeTransactions();

    await expect(runEffect(inTransaction(transactions, () => Effect.die(new Error('bug'))))).rejects.toThrow('bug');
    expect(transactions.outcomes).toEqual(['rollback']);
  });
});
