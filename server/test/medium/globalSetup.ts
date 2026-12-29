import { resolve } from 'node:path';
import { Client } from 'pg';
import { GenericContainer, Wait } from 'testcontainers';

import { migrateDatabase } from 'src/repositories/database.repository';

import { buildImage } from 'test/medium/build-image';
import {
  TEST_DB_IMAGE,
  TEST_DB_URL_ENV,
  TEST_DB_WORKERS,
  toDatabaseConfig,
  workerDatabaseName,
} from 'test/medium/test-db';

const ensureExtensions = async (url: string): Promise<void> => {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
    await client.query('CREATE EXTENSION IF NOT EXISTS postgis');
  } finally {
    await client.end();
  }
};

const copyForWorkers = async (serverUrl: string, database: string): Promise<void> => {
  const client = new Client({ connectionString: `${serverUrl}/postgres` });
  await client.connect();
  try {
    for (let worker = 1; worker <= TEST_DB_WORKERS; worker++) {
      const copy = client.escapeIdentifier(workerDatabaseName(database, worker));
      await client.query(`CREATE DATABASE ${copy} TEMPLATE ${client.escapeIdentifier(database)}`);
    }
  } finally {
    await client.end();
  }
};

const globalSetup = async (): Promise<() => Promise<void>> => {
  const databaseName = 'kondis_medium';
  const username = 'postgres';
  const password = 'postgres';

  // Exercise the same PostGIS + VectorChord image used by development and production.
  const postgresImage = await buildImage(() =>
    GenericContainer.fromDockerfile(resolve(import.meta.dirname, '../../../packages/postgres'))
      .withBuildArgs({ PG_MAJOR: '18', VECTORCHORD_TAG: '1.5.0' })
      .build(TEST_DB_IMAGE, { deleteOnExit: false }),
  );
  const postgresContainer = await postgresImage
    .withExposedPorts(5432)
    .withEnvironment({
      POSTGRES_PASSWORD: password,
      POSTGRES_USER: username,
      POSTGRES_DB: databaseName,
    })
    // The image's own command, with room for every worker: its app, job queue and test pools hold up to 41 connections.
    .withCommand([
      'postgres',
      '-c',
      'config_file=/etc/postgresql/postgresql.conf',
      '-c',
      `max_connections=${TEST_DB_WORKERS * 50}`,
    ])
    .withWaitStrategy(Wait.forLogMessage('database system is ready to accept connections', 2))
    .start();

  const postgresPort = postgresContainer.getMappedPort(5432);
  const serverUrl = `postgres://${username}:${password}@127.0.0.1:${postgresPort}`;
  const postgresUrl = `${serverUrl}/${databaseName}`;

  process.env[TEST_DB_URL_ENV] = postgresUrl;

  await ensureExtensions(postgresUrl);
  await migrateDatabase(toDatabaseConfig(postgresUrl));
  await copyForWorkers(serverUrl, databaseName);

  return async () => {
    await postgresContainer.stop();
  };
};

export default globalSetup;
