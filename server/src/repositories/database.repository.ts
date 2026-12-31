import { FileMigrationProvider, Migrator } from 'kysely/migration';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { TransactionRepository } from 'src/contracts/transaction.repository';
import { createDatabase } from 'src/db/database';
import { ConsoleLogger } from 'src/logger';
import type { DatabaseConfig, KondisDatabase, KondisTransaction } from 'src/types';

const MIGRATION_FOLDER = join(import.meta.dirname, '..', 'schema', 'migrations');

const MIGRATION_ATTEMPTS = 5;
const DEADLOCK_DETECTED = '40P01';

const isDeadlock = (error: unknown): boolean =>
  error instanceof Error && (error as { code?: string }).code === DEADLOCK_DETECTED;

// This module and what it imports stay free of `effect`: kondis-migrate runs it at every upgrade, while the server is
// down, and loading `effect` takes longer than finding out that there is nothing to migrate.
export class DatabaseRepository implements TransactionRepository {
  private readonly logger = new ConsoleLogger(DatabaseRepository.name);

  constructor(private readonly db: KondisDatabase) {}

  withTransaction<T>(fn: (trx: KondisTransaction) => Promise<T>): Promise<T> {
    return this.db.transaction().execute(fn);
  }

  async runMigrations(): Promise<void> {
    this.logger.log('Running migrations');
    let { error, results } = await this.createMigrator().migrateToLatest();
    this.logMigrationResults(results);

    // The previous server may still be running. When its queries and a migration wait for each other, PostgreSQL ends
    // one of them; if that was the migration, everything is rolled back and can simply run again.
    for (let attempt = 1; attempt < MIGRATION_ATTEMPTS && isDeadlock(error); attempt++) {
      this.logger.warn('Another query was in the way of the migrations, trying again');
      ({ error, results } = await this.createMigrator().migrateToLatest());
      this.logMigrationResults(results);
    }

    if (error) {
      this.logger.error('Migrations failed', error instanceof Error ? error.stack : String(error));
      throw error;
    }

    this.logger.log('Finished running migrations');
  }

  // Applies migrations up to and including `name`, as a restore needs before loading rows of that version.
  async migrateTo(name: string): Promise<void> {
    this.logger.log(`Running migrations up to ${name}`);
    const { error, results } = await this.createMigrator().migrateTo(name);
    this.logMigrationResults(results);
    if (error) {
      this.logger.error('Migrations failed', error instanceof Error ? error.stack : String(error));
      throw error;
    }
  }

  // The names of the migrations available in this build, oldest first.
  async listMigrations(): Promise<string[]> {
    const migrations = await this.createMigrator().getMigrations();
    return migrations.map((migration) => migration.name);
  }

  async revertLastMigration(): Promise<string | undefined> {
    this.logger.log('Reverting the latest migration');
    const { error, results } = await this.createMigrator().migrateDown();
    this.logMigrationResults(results);

    if (error) {
      this.logger.error('Migration revert failed', error instanceof Error ? error.stack : String(error));
      throw error;
    }

    return results?.find((result) => result.direction === 'Down' && result.status === 'Success')?.migrationName;
  }

  private logMigrationResults(results: Awaited<ReturnType<Migrator['migrateToLatest']>>['results']): void {
    for (const result of results ?? []) {
      const message = `Migration "${result.migrationName}" ${result.direction.toLowerCase()}`;
      if (result.status === 'Success') {
        this.logger.log(`${message} succeeded`);
      } else if (result.status === 'Error') {
        this.logger.warn(`${message} failed`);
      }
    }
  }

  private createMigrator(): Migrator {
    return new Migrator({
      db: this.db,
      migrationLockTableName: 'kysely_migrations_lock',
      migrationTableName: 'kysely_migrations',
      provider: new FileMigrationProvider({
        fs: { readdir },
        path: { join },
        migrationFolder: MIGRATION_FOLDER,
      }),
    });
  }
}

export const migrateDatabase = async (config: DatabaseConfig, direction: 'up' | 'down' = 'up'): Promise<void> => {
  const db = createDatabase(config);
  try {
    const repository = new DatabaseRepository(db);
    await (direction === 'down' ? repository.revertLastMigration() : repository.runMigrations());
  } finally {
    await db.destroy();
  }
};
