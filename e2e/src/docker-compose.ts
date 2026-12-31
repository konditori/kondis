import { Micro } from 'effect';
import { execFile, spawn } from 'node:child_process';

import { runEffect } from './effect';

const stop = Micro.async<void>((resume) => {
  execFile('docker', ['compose', 'down'], () => resume(Micro.void));
});

const logOutput = (data: Buffer) => console.log(data.toString());
const teardown = () => runEffect(stop);

const waitForSetup = Micro.async<void, Error>((resume) => {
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
    // Keep forwarding container logs while the tests use Compose.
    child.stdout.off('data', handleOutput).on('data', logOutput);
    child.stderr.off('data', handleOutput).on('data', logOutput);
    resume(Micro.void);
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
    waitForSetup.pipe(
      Micro.as(teardown),
      Micro.onError(() => stop),
    ),
  );
}
