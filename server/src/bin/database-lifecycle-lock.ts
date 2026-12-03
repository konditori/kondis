import { Effect } from 'effect';
import { spawn } from 'node:child_process';
import { fromPromise, runEffect } from 'src/effect';

import pg from 'pg';

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} must be set`);
  }
  return value;
};

const operationTasks = {
  migrate: [['//server:migrate']],
  // `demo-create` and `demo-seed` split `demo-reset` so a PR's Hyperdrive
  // configuration can be created as soon as its empty database exists.
  'demo-reset': [
    ['//server:demo-database', 'reset'],
    ['//server:demo-seed'],
    ['//server:demo-database', 'grant'],
    ['//server:demo-database', 'mark-seeded'],
  ],
  'demo-create': [['//server:demo-database', 'reset']],
  'demo-seed': [['//server:demo-seed'], ['//server:demo-database', 'grant'], ['//server:demo-database', 'mark-seeded']],
  'demo-drop': [['//server:demo-database', 'drop']],
} as const;

type Operation = keyof typeof operationTasks;

const operation = required('KONDIS_DB_LIFECYCLE_OPERATION');
if (!(operation in operationTasks)) {
  throw new Error(`Unsupported database lifecycle operation: ${operation}`);
}

const runTask = async (argumentsList: readonly string[], connectionError: () => Error | undefined): Promise<void> => {
  const existingConnectionError = connectionError();
  if (existingConnectionError) {
    throw existingConnectionError;
  }

  const child = spawn('mise', ['run', ...argumentsList], { stdio: 'inherit' });
  await new Promise<void>((resolve, reject) => {
    const failOnConnectionError = setInterval(() => {
      const error = connectionError();
      if (!error) {
        return;
      }
      clearInterval(failOnConnectionError);
      child.kill('SIGTERM');
      reject(error);
    }, 250);
    child.once('error', (error) => {
      clearInterval(failOnConnectionError);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearInterval(failOnConnectionError);
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`mise run ${argumentsList.join(' ')} failed with ${signal ?? `exit code ${code}`}`));
      }
    });
  });
};

const main = Effect.scoped(
  Effect.gen(function* () {
    const client = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new pg.Client({
            host: process.env.KONDIS_DB_HOSTNAME ?? '127.0.0.1',
            port: Number(process.env.KONDIS_DB_PORT ?? '15432'),
            database: 'postgres',
            user: required('KONDIS_DB_MIGRATOR_USERNAME'),
            password: required('KONDIS_DB_MIGRATOR_PASSWORD'),
          }),
      ),
      (client) => Effect.orDie(fromPromise(() => client.end())),
    );
    yield* fromPromise(() => client.connect());
    let connectionError: Error | undefined;
    client.on('error', (error) => {
      connectionError = error;
    });
    yield* fromPromise(() => client.query(`SELECT pg_advisory_lock(hashtext('kondis-database-lifecycle'))`));
    console.log('Acquired PostgreSQL lifecycle lock');
    for (const task of operationTasks[operation as Operation]) {
      yield* fromPromise(() => runTask(task, () => connectionError));
    }
  }),
);

void runEffect(main).catch((error: unknown) => {
  console.error('[database-lifecycle-lock] failed:', error);
  process.exitCode = 1;
});
