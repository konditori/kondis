import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ConsoleLogger } from 'src/logger';

const mocks = vi.hoisted(() => ({
  createDatabase: vi.fn(),
  migrateDown: vi.fn(),
  migrateToLatest: vi.fn(),
  Migrator: vi.fn(),
  FileMigrationProvider: vi.fn(),
}));

vi.mock('src/db/database', async (importOriginal) => ({
  ...(await importOriginal()),
  createDatabase: mocks.createDatabase,
}));

vi.mock('kysely/migration', () => ({
  FileMigrationProvider: mocks.FileMigrationProvider,
  Migrator: mocks.Migrator,
}));

import { DatabaseRepository, migrateDatabase } from 'src/repositories/database.repository';

describe(DatabaseRepository.name, () => {
  const db = {
    transaction: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.Migrator.mockImplementation(function () {
      return {
        migrateDown: mocks.migrateDown,
        migrateToLatest: mocks.migrateToLatest,
      };
    });
    mocks.FileMigrationProvider.mockImplementation(function (options) {
      return options;
    });
  });

  it('throws when applying migrations fails', async () => {
    const error = new Error('migration failed');
    mocks.migrateToLatest.mockResolvedValue({ error, results: [] });
    const repository = new DatabaseRepository(db as never);

    await expect(repository.runMigrations()).rejects.toBe(error);
    expect(mocks.migrateToLatest).toHaveBeenCalledOnce();
  });

  it('runs the migrations again after a deadlock with another query', async () => {
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => {});
    mocks.migrateToLatest
      .mockResolvedValueOnce({ error: Object.assign(new Error('deadlock detected'), { code: '40P01' }), results: [] })
      .mockResolvedValueOnce({ results: [] });

    await new DatabaseRepository(db as never).runMigrations();

    expect(mocks.migrateToLatest).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('gives up when the migrations keep ending in a deadlock', async () => {
    const warn = vi.spyOn(ConsoleLogger.prototype, 'warn').mockImplementation(() => {});
    const error = Object.assign(new Error('deadlock detected'), { code: '40P01' });
    mocks.migrateToLatest.mockResolvedValue({ error, results: [] });

    await expect(new DatabaseRepository(db as never).runMigrations()).rejects.toBe(error);

    expect(mocks.migrateToLatest).toHaveBeenCalledTimes(5);
    warn.mockRestore();
  });

  it('reverts a migration when the down direction is requested', async () => {
    const destroy = vi.fn().mockResolvedValue(undefined);
    mocks.createDatabase.mockReturnValue({ destroy });
    mocks.migrateDown.mockResolvedValue({ results: [] });

    await migrateDatabase({} as never, 'down');

    expect(mocks.migrateDown).toHaveBeenCalledOnce();
    expect(mocks.migrateToLatest).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('destroys the database when migration execution fails', async () => {
    const destroy = vi.fn().mockResolvedValue(undefined);
    const error = new Error('migration failed');
    mocks.createDatabase.mockReturnValue({ destroy });
    mocks.migrateToLatest.mockResolvedValue({ error, results: [] });

    await expect(migrateDatabase({} as never)).rejects.toBe(error);
    expect(destroy).toHaveBeenCalledOnce();
  });
});
