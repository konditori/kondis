import { Effect } from 'effect';
import { execFile, spawn } from 'node:child_process';
import { unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { fromPromise, runEffect } from './effect';

const setupTokenFile = resolve(import.meta.dirname, '../.setup-token');

const stop = Effect.async<void>((resume) => {
  execFile('docker', ['compose', 'down'], () => resume(Effect.void));
}).pipe(Effect.zipRight(Effect.ignore(fromPromise(() => unlink(setupTokenFile)))));

const logOutput = (data: Buffer) => console.log(data.toString());
const teardown = () => runEffect(stop);

const waitForSetup = Effect.async<string, Error>((resume) => {
  const child = spawn(
    'docker',
    ['compose', 'up', '--build', '--renew-anon-volumes', '--force-recreate', '--remove-orphans'],
    { stdio: 'pipe' },
  );
  let output = '';
  const handleOutput = (data: Buffer) => {
    const input = data.toString();
    console.log(input);
    output += input;
    if (!output.includes('Kondis api listening on')) {
      return;
    }
    const token = output
      .split('You will need the following setup token:', 2)[1]
      ?.split('\n')
      .map((line) => line.replace(/^.*?\|/, '').trim())
      .find(Boolean);
    if (token) {
      // Keep forwarding container logs while the tests use Compose.
      child.stdout.off('data', handleOutput).on('data', logOutput);
      child.stderr.off('data', handleOutput).on('data', logOutput);
      resume(Effect.succeed(token));
    }
  };
  child.stdout.on('data', handleOutput);
  child.stderr.on('data', handleOutput);
  child.once('error', (error) => resume(Effect.fail(error)));
  child.once('exit', (code, signal) =>
    resume(Effect.fail(new Error(`Docker Compose exited during startup (${signal ?? code})`))),
  );
  return Effect.sync(() => {
    child.stdout.off('data', handleOutput);
    child.stderr.off('data', handleOutput);
    child.kill('SIGTERM');
  });
}).pipe(
  Effect.timeoutFail({
    duration: '60 seconds',
    onTimeout: () => new Error('Timeout starting e2e environment'),
  }),
);

export default function setup(): Promise<() => Promise<void>> {
  return runEffect(
    Effect.gen(function* () {
      const token = yield* waitForSetup;
      yield* fromPromise(() => writeFile(setupTokenFile, token));
      return teardown;
    }).pipe(Effect.onError(() => stop)),
  );
}
