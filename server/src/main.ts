import { Effect, Exit } from 'effect';
import type { Server } from 'node:http';

import { createNodeApiApp, createNodeServer } from 'src/api/node';
import { createApplicationComposition, type ApplicationComposition } from 'src/composition.node';
import { fromPromise, runEffect, squashCause } from 'src/effect';
import { Logger } from 'src/logger';
import { createMcpApp } from 'src/mcp/app';
import { migrateDatabase } from 'src/repositories/database.repository';
import { EnvConfigRepository } from 'src/repositories/env-config.repository';

export type ApiRuntime = {
  application: ApplicationComposition;
  server: Server;
  close: () => Promise<void>;
};

const listen = (server: Server, port: number, host: string) =>
  Effect.async<void, Error>((resume) => {
    const onError = (error: Error) => {
      server.off('listening', onListening);
      resume(Effect.fail(error));
    };
    const onListening = () => {
      server.off('error', onError);
      resume(Effect.void);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
    return Effect.sync(() => {
      server.off('listening', onListening);
      server.off('error', onError);
    });
  });

const closeServer = (server: Server) =>
  Effect.async<void, Error>((resume) => {
    if (!server.listening) {
      resume(Effect.void);
      return;
    }
    server.close((error) => resume(error ? Effect.fail(error) : Effect.void));
  });

export const createApiRuntime = (application: ApplicationComposition, server: Server): ApiRuntime => {
  let closePromise: Promise<void> | undefined;
  return {
    application,
    server,
    close: () => {
      closePromise ??= runEffect(
        Effect.gen(function* () {
          const [serverResult, eventResult] = yield* Effect.all(
            [Effect.exit(closeServer(server)), Effect.exit(fromPromise(() => application.eventRepository.stop()))],
            { concurrency: 2 },
          );
          const applicationResult = yield* Effect.exit(fromPromise(() => application.close()));
          const errors = [serverResult, eventResult, applicationResult]
            .filter((result) => Exit.isFailure(result))
            .map(({ cause }) => squashCause(cause));
          if (errors.length === 1) {
            return yield* Effect.fail(errors[0]);
          }
          if (errors.length > 1) {
            return yield* Effect.fail(new AggregateError(errors, 'Failed to close API runtime'));
          }
        }),
      );
      return closePromise;
    },
  };
};

const installApiShutdown = (runtime: ApiRuntime, logger: Logger): void => {
  const shutdown = (signal: NodeJS.Signals) => {
    logger.log(`Received ${signal}; shutting down`);
    void runtime
      .close()
      .catch((error: unknown) => {
        logger.error('Graceful shutdown failed', error instanceof Error ? error.stack : String(error));
        process.exitCode = 1;
      })
      .finally(() => {
        if (process.connected && typeof process.disconnect === 'function') {
          process.disconnect();
        }
      });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
};

export const bootstrapApi = (): Promise<ApiRuntime> =>
  runEffect(
    Effect.gen(function* () {
      const logger = new Logger('Bootstrap');
      const configRepository = new EnvConfigRepository();
      configRepository.logStartupSummary();
      if (!configRepository.webProxySecret) {
        logger.warn(
          'KONDIS_WEB_PROXY_SECRET is not set, so web logins, registrations and setup attempts are rate limited ' +
            'as if they came from one client. Set the same value on the web and API services.',
        );
      }

      yield* fromPromise(() => migrateDatabase(configRepository.database));

      const application = createApplicationComposition({ role: 'api', configRepository });
      const server = createNodeServer(
        createNodeApiApp(application),
        createMcpApp({
          queries: application.activityQueryService,
          sessions: application.authCredentialRepository,
          keys: application.apiKeyService,
          operations: application.mcpOperationService,
          oauth: application.mcpOAuthService,
          preferences: application.mcpPreferenceService,
          rateLimiting: application.rateLimitingRepository,
          storage: application.storageRepository,
          publicUrl: application.configRepository.mcpPublicUrl,
          trustProxyHeaders: application.configRepository.trustProxyHeaders,
          webProxySecret: application.configRepository.webProxySecret,
          mutationsEnabled: true,
          demoMode: application.configRepository.demoMode,
        }),
      );
      const runtime = createApiRuntime(application, server);

      yield* Effect.gen(function* () {
        yield* fromPromise(() => application.initialize());
        yield* fromPromise(() => application.authService.logSetupTokenIfRequired());
        yield* fromPromise(() => application.eventRepository.attach(server));
        yield* listen(server, configRepository.port, configRepository.listenAddress);
      }).pipe(Effect.onError(() => Effect.orDie(fromPromise(() => runtime.close()))));

      logger.log(`Kondis api listening on ${configRepository.listenAddress} on port ${configRepository.port}`);
      installApiShutdown(runtime, logger);
      return runtime;
    }),
  );

export const bootstrapWorker = (): Promise<ApplicationComposition> =>
  runEffect(
    Effect.gen(function* () {
      const logger = new Logger('Bootstrap');
      const application = createApplicationComposition({ role: 'worker' });
      application.configRepository.logStartupSummary();
      yield* fromPromise(() => application.initialize()).pipe(
        Effect.onError(() => Effect.orDie(fromPromise(() => application.close()))),
      );
      logger.log('Kondis background worker started');
      return application;
    }),
  );
