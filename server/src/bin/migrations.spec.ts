import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ migrateDown: vi.fn(), migrateToLatest: vi.fn(), steps: [] as string[] }));

// kondis-migrate runs while the server is down, and `effect` would be most of what it loads.
vi.mock('effect', () => {
  throw new Error('The migrations must not load effect');
});
vi.mock('kysely/migration', () => ({
  FileMigrationProvider: vi.fn(),
  Migrator: vi.fn(function () {
    return { migrateDown: mocks.migrateDown, migrateToLatest: mocks.migrateToLatest };
  }),
}));
vi.mock('src/db/database', () => ({
  createDatabase: () => ({
    destroy: async () => {
      await Promise.resolve();
      mocks.steps.push('disconnected');
    },
  }),
}));
vi.mock('src/repositories/env-config.repository', () => ({
  EnvConfigRepository: class {
    getEnv = () => ({ database: {} });
  },
}));
vi.mock('src/bin/setup-token', () => {
  mocks.steps.push('setup token');
  return {};
});

describe('migrations', () => {
  const { argv } = process;
  const run = async (...arguments_: string[]) => {
    process.argv = ['node', 'migrations.js', ...arguments_];
    await import('src/bin/migrations');
    await vi.waitFor(() => expect(mocks.steps).toContain('disconnected'));
    // Lets a setup token that should not come still come.
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.steps.length = 0;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.migrateDown.mockResolvedValue({ results: [] });
    mocks.migrateToLatest.mockImplementation(async () => {
      await Promise.resolve();
      mocks.steps.push('migrated');
      return { results: [] };
    });
  });

  afterEach(() => {
    process.argv = argv;
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('issues the setup token once the migrations are done', async () => {
    await run('run', '--setup-token');

    expect(mocks.steps).toEqual(['migrated', 'disconnected', 'setup token']);
    expect(process.exitCode).toBeUndefined();
  });

  it('fails without issuing a setup token when a migration fails', async () => {
    const error = new Error('migration failed');
    mocks.migrateToLatest.mockResolvedValue({ error, results: [] });

    await run('run', '--setup-token');

    expect(mocks.steps).toEqual(['disconnected']);
    expect(console.error).toHaveBeenCalledWith('[migrations] failed:', error);
    expect(process.exitCode).toBe(1);
  });

  it.each(['run', 'revert'])('only migrates on a plain %s', async (command) => {
    await run(command);

    expect(mocks.steps).not.toContain('setup token');
    expect(process.exitCode).toBeUndefined();
  });
});
