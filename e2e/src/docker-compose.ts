import { Micro } from 'effect';
import { execFile, spawn } from 'node:child_process';
import { unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

import { fromPromise, runEffect } from './effect';

const setupTokenFile = resolve(import.meta.dirname, '../.setup-token');

const stop = Micro.async<void>((resume) => {
  execFile('docker', ['compose', 'down'], () => resume(Micro.void));
}).pipe(Micro.andThen(Micro.ignore(fromPromise(() => unlink(setupTokenFile)))));

const logOutput = (data: Buffer) => console.log(data.toString());
const teardown = () => runEffect(stop);

const waitForSetup = Micro.async<string, Error>((resume) => {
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
      resume(Micro.succeed(token));
    }
  };
  child.stdout.on('data', handleOutput);
  child.stderr.on('data', handleOutput);
  child.once('error', (error) => resume(Micro.fail(error)));
  child.once('exit', (code, signal) =>
    resume(Micro.fail(new Error(`Docker Compose exited during startup (${signal ?? code})`))),
  );
  return Micro.sync(() => {
    child.stdout.off('data', handleOutput);
    child.stderr.off('data', handleOutput);
    child.kill('SIGTERM');
  });
}).pipe(
  Micro.timeoutOrElse({
    duration: 60_000,
    onTimeout: () => Micro.fail(new Error('Timeout starting e2e environment')),
  }),
);

export default function setup(): Promise<() => Promise<void>> {
  return runEffect(
    Micro.gen(function* () {
      const token = yield* waitForSetup;
      yield* fromPromise(() => writeFile(setupTokenFile, token));
      return teardown;
    }).pipe(Micro.onError(() => stop)),
  );
}
