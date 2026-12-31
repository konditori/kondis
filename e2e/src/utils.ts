/* eslint-disable unicorn/name-replacements, unicorn/no-top-level-side-effects */
import {
  activityControllerDeleteById,
  activityControllerListRecent,
  authControllerLogin,
  authControllerSetup,
  authControllerVerifySetupToken,
  defaults,
  uploadControllerUploadActivity,
} from '@kondis/sdk/effect';
import { Either, Micro } from 'effect';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';

import { fromPromise, runEffect } from 'src/effect';

const serverUrl = process.env.KONDIS_E2E_SERVER_URL;

if (!serverUrl) {
  throw new Error('KONDIS_E2E_SERVER_URL must be set');
}

defaults.baseUrl = serverUrl;
export const testAssetDirectory = resolve(import.meta.dirname, '../../test/test-assets');
// KONDIS_SETUP_TOKEN in docker-compose.yml.
const setupToken = 'e2e-setup-token-00000000000000000000';

const initialize = Micro.gen(function* () {
  const credentials = {
    email: 'e2e@example.com',
    firstName: 'E2E',
    lastName: 'User',
    password: 'e2e-test-password',
  };
  const setup = yield* authControllerVerifySetupToken({ setupTokenCredentialsDto: { setupToken } }).pipe(
    Micro.flatMap(({ token: setupTicket }) =>
      authControllerSetup({ setupCredentialsDto: { ...credentials, setupTicket } }),
    ),
    Micro.either,
  );
  const session = Either.isRight(setup) ? setup.right : yield* authControllerLogin({ credentialsDto: credentials });
  defaults.headers = { authorization: `Bearer ${session.accessToken}` };
});

const waitForActivity = (timeoutMs = 25_000) =>
  Micro.gen(function* () {
    for (;;) {
      const { activities } = yield* activityControllerListRecent({});
      const activity = activities.at(0);
      if (activity?.metrics) {
        return activity;
      }
      yield* Micro.sleep(300);
    }
  }).pipe(
    Micro.timeoutOrElse({
      duration: timeoutMs,
      onTimeout: () => Micro.fail(new Error('Timed out waiting for the uploaded activity')),
    }),
  );

export const utils = {
  cleanup: () =>
    runEffect(
      Micro.gen(function* () {
        for (;;) {
          const { activities } = yield* activityControllerListRecent({});
          if (activities.length === 0) {
            return;
          }
          yield* Micro.forEach(activities, ({ id }) => activityControllerDeleteById({ id }), {
            concurrency: 'unbounded',
            discard: true,
          });
        }
      }),
    ),
  createActivity: (relativePath: string, contentType = 'application/octet-stream') =>
    runEffect(
      Micro.gen(function* () {
        const path = resolve(testAssetDirectory, relativePath);
        const bytes = yield* fromPromise(() => readFile(path));
        const file = new File([bytes], basename(path), { type: contentType });
        yield* uploadControllerUploadActivity({ body: { file } });
        return yield* waitForActivity();
      }),
    ),
};

await runEffect(initialize);
