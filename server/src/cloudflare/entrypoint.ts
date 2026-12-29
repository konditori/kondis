import { createRoute } from '@hono/zod-openapi';
import { Effect } from 'effect';
import type { ExecutionContext } from 'hono';

import { createApiShell } from 'src/api/app';
import {
  registerAllRouteGroups,
  registerWorkerActivityUploadRoute,
  registerWorkerPortableRouteGroups,
  registerWorkerQueueMutationRoutes,
  registerWorkerStorageMutationRouteGroups,
  registerWorkerStorageReadRouteGroups,
  registerWorkerTakeoutImportRoutes,
} from 'src/api/route-groups';
import { registerAuthRoutes } from 'src/api/routes/auth';
import type { AuthenticatedUser } from 'src/auth';
import { handleQueueBatch, toDeliveryBatch } from 'src/cloudflare/job-delivery';
import {
  isQueueExecutorResponse,
  QUEUE_EXECUTOR_PATH,
  queueExecutorRequest,
} from 'src/cloudflare/queue-executor.protocol';
import { handleQueueRunRequest, runWokenQueue, wakeQueue } from 'src/cloudflare/queue-runs';
import { RequestScope } from 'src/cloudflare/request-scope';
import { workerUploadReader } from 'src/cloudflare/upload-reader';
import {
  createWorkerInvocationComposition,
  isSelfHosted,
  type WorkerBindings,
  type WorkerInvocationComposition,
} from 'src/composition.worker';
import { workerDatabaseUrl } from 'src/db/worker-postgres';
import { getDemoUser } from 'src/demo/demo-provisioner';
import {
  activateDemoLiveTracker,
  ingestDemoLiveTrackerPoint,
  isDemoLiveActivityRequest,
  isDemoLiveTrackerIngestionRequest,
} from 'src/demo/live-entrypoint';
import { syncDemoLiveWorkout } from 'src/demo/live-workout';
import { PingResponseSchema } from 'src/dtos/ping.dto';
import { runEffect, scopedResource, withResource } from 'src/effect';
import { QueueName } from 'src/enum';
import { createMcpApp, isMcpPath } from 'src/mcp/app';
import { apiResourceUrl } from 'src/mcp/context';
import { isWebsocketEvent } from 'src/realtime/protocol';
import type { CloudflareQueueBatch } from 'src/repositories/cloudflare/cloudflare-queue.repository';
import {
  REALTIME_DURABLE_OBJECT_NAME,
  realtimeNamespace,
} from 'src/repositories/cloudflare/durable-object-realtime.repository';
import { createWorkerFileReader } from 'src/repositories/cloudflare/r2-storage.repository';
import { requestClientId } from 'src/utils/request-client-id';

export { RealtimeDurableObject } from 'src/cloudflare/realtime-durable-object';
export { DemoLiveTracker } from 'src/demo/live-durable-object';

export type WorkerEnv = WorkerBindings;

type ScheduledEvent = { cron: string };
type WorkerQueueBatch = CloudflareQueueBatch & { queue: string };

const pingRoute = createRoute({
  method: 'get',
  path: '/api/v1/ping',
  operationId: 'ServerController_ping',
  responses: {
    200: {
      description: 'The API is reachable',
      content: { 'application/json': { schema: PingResponseSchema } },
    },
  },
  summary: 'Health check endpoint',
  tags: ['server'],
});

type WorkerApp = ReturnType<typeof createApiShell>;
type RequestContext = { composition: WorkerInvocationComposition; demoUser?: AuthenticatedUser };

// Registering every OpenAPI route takes longer than most requests, so each isolate builds the
// app once and gives its handlers the current request's services through the request scope.
const requestScope = new RequestScope<RequestContext>();
const requestApps = new WeakMap<WorkerEnv, WorkerApp>();

const scoped = <T extends object>(select: (composition: WorkerInvocationComposition) => T | undefined): T =>
  requestScope.forward(({ composition }) => {
    const value = select(composition);
    if (!value) {
      throw new Error('This Worker binding is not available for the current request');
    }
    return value;
  });

const requestApp = (env: WorkerEnv, composition: WorkerInvocationComposition): WorkerApp => {
  let app = requestApps.get(env);
  if (!app) {
    app = createRequestApp(composition, apiResourceUrl(env.KONDIS_MCP_PUBLIC_URL));
    requestApps.set(env, app);
  }
  return app;
};

// `composition` only decides which routes exist; it reflects the isolate's bindings, which do not
// change between requests. Handlers reach per-request services through `scoped`.
const createRequestApp = (composition: WorkerInvocationComposition, apiResource: string | undefined): WorkerApp => {
  const requestApp = createApiShell(
    scoped((current) => current.authCredentialRepository),
    () => requestScope.current().demoUser,
    {
      keys: scoped((current) => current.apiKeyService),
      rateLimiting: scoped((current) => current.rateLimitingRepository),
      audience: apiResource,
      clientAddress: (context) => requestClientId(context, requestScope.current().composition.config),
    },
  );
  requestApp.openapi(pingRoute, (context) => context.json({ status: 'pong' }, 200));
  requestApp.get('/ping', (context) => context.json({ status: 'pong' }, 200));
  const authOptions = {
    includeEventTickets: composition.realtimeEnabled,
    mediaBaseUrl: composition.demoMediaBaseUrl,
    demoMode: composition.config.demoMode,
  };
  const activities = scoped((current) => current.activityService);
  const auth = scoped((current) => current.authService);
  const config = scoped((current) => current.config);
  const jobs = scoped((current) => current.jobService);
  const liveActivities = scoped((current) => current.liveActivityService);
  const social = scoped((current) => current.socialService);
  const strength = scoped((current) => current.strengthService);
  const users = scoped((current) => current.userRepository);
  if (
    composition.selfHosted &&
    composition.storage &&
    composition.workerActivityImageService &&
    composition.workerUploadService &&
    composition.workerUserService
  ) {
    registerAllRouteGroups(
      requestApp,
      {
        activities,
        activityImages: scoped((current) => current.workerActivityImageService),
        activityVideos: composition.activityVideoService && scoped((current) => current.activityVideoService),
        auth,
        config,
        exports: composition.exportService && scoped((current) => current.exportService),
        files: createWorkerFileReader(scoped((current) => current.storage)),
        jobs,
        liveActivities,
        sessions: scoped((current) => current.authCredentialRepository),
        social,
        strava: scoped((current) => current.stravaService),
        strength,
        uploads: workerUploadReader,
        uploadService: scoped((current) => current.workerUploadService),
        userService: scoped((current) => current.workerUserService),
        users,
      },
      { auth: authOptions },
    );
  } else {
    registerWorkerPortableRouteGroups(requestApp, {
      activities,
      jobs,
      liveActivities,
      social,
      strength,
      users,
      videos: Boolean(composition.activityVideoService),
    });
    registerAuthRoutes(requestApp, auth, config, authOptions);
    if (composition.cloudNodeProcessorEnabled && composition.queueBindingsConfigured) {
      registerWorkerQueueMutationRoutes(requestApp, { jobs });
    }
    if (
      composition.storage &&
      composition.workerActivityImageService &&
      composition.workerUploadService &&
      composition.workerUserService
    ) {
      const storageRoutes = {
        activityImages: scoped((current) => current.workerActivityImageService),
        activityVideos: composition.activityVideoService && scoped((current) => current.activityVideoService),
        files: createWorkerFileReader(scoped((current) => current.storage)),
        uploads: workerUploadReader,
        uploadService: scoped((current) => current.workerUploadService),
        userService: scoped((current) => current.workerUserService),
      };
      registerWorkerStorageReadRouteGroups(requestApp, storageRoutes);
      registerWorkerStorageMutationRouteGroups(requestApp, storageRoutes);
      if (composition.queueBindingsConfigured) {
        registerWorkerActivityUploadRoute(requestApp, storageRoutes);
        registerWorkerTakeoutImportRoutes(requestApp, storageRoutes);
      }
    }
  }
  requestApp.get('/api/v1/openapi.json', (context) =>
    context.json(
      requestApp.getOpenAPIDocument({
        openapi: '3.0.0',
        info: { title: 'Kondis API', description: 'Cloudflare Worker API boundary', version: '0.0.0' },
        servers: [{ url: '/api/v1' }],
      }),
    ),
  );
  return requestApp;
};

// The services of one invocation. On the self-hosted server, the queues its work adds jobs to are woken through
// `wakeQueue`, which knows which of them are already running.
const compose = (env: WorkerEnv): WorkerInvocationComposition =>
  createWorkerInvocationComposition(env, {
    wake: (queue, delaySeconds) => wakeQueue(env, queue, delaySeconds),
  });

/**
 * Runs queues for the primary process of a self-hosted server. Each replica serves this on a private socket.
 */
export const JobRunner = {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (!isSelfHosted(env) || !workerDatabaseUrl(env)) {
      return Promise.resolve(Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 }));
    }
    return handleQueueRunRequest(request, env);
  },
};

/**
 * Serves the realtime Durable Object to self-hosted replica processes. Only the primary workerd
 * process owns Durable Objects; replicas bind `REALTIME_SERVICE` to this entrypoint over a private
 * socket, which `realtimeNamespace` turns back into a namespace.
 */
export const RealtimeProxy = {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const namespace = env.REALTIME;
    if (!namespace) {
      return Promise.resolve(Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 }));
    }
    return namespace.get(namespace.idFromName(REALTIME_DURABLE_OBJECT_NAME)).fetch(request);
  },
};

export default {
  async fetch(request: Request, env: WorkerEnv, _ctx: ExecutionContext): Promise<Response> {
    if (isDemoLiveActivityRequest(request, env)) {
      const activationFailure = await activateDemoLiveTracker(env);
      if (activationFailure) {
        return activationFailure;
      }
    }
    if (!workerDatabaseUrl(env)) {
      if (
        (new URL(request.url).pathname === '/api/v1/ping' || new URL(request.url).pathname === '/ping') &&
        request.method === 'GET'
      ) {
        return Response.json({ status: 'pong' });
      }
      return Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });
    }
    if (
      !isEnabled(env.KONDIS_DEMO_MODE) &&
      request.method === 'POST' &&
      ['/api/v1/_internal/realtime-publish', '/_internal/realtime-publish'].includes(new URL(request.url).pathname)
    ) {
      return publishRealtime(request, env);
    }
    if (isDemoLiveTrackerIngestionRequest(request, env)) {
      const ingestion = withResource(
        () => compose(env),
        async (composition) => {
          try {
            const demoUser = await getDemoUser(composition.database);
            return await ingestDemoLiveTrackerPoint(request, composition, demoUser);
          } finally {
            // The tracker's ticks move the live strength workout on too.
            await syncDemoLiveWorkout(composition);
          }
        },
      ).catch((error: unknown) => {
        console.error('Demo live tracker API ingestion failed', {
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        });
      });
      _ctx.waitUntil(ingestion);
      return Response.json({ status: 'accepted' }, { status: 202 });
    }
    return withResource(
      () => compose(env),
      async (composition) => {
        if (isRealtimeUpgrade(request)) {
          return handleRealtimeUpgrade(request, composition, env);
        }
        const demoMode = composition.config.demoMode;
        const demoUser = demoMode ? await getDemoUser(composition.database) : undefined;
        if (isMcpPath(new URL(request.url).pathname)) {
          const {
            authCredentialRepository: sessions,
            activityQueryService: queries,
            apiKeyService: keys,
            mcpOAuthService: oauth,
            mcpOperationService: operations,
            mcpPreferenceService: preferences,
            queueBindingsConfigured: mutationsEnabled,
            rateLimitingRepository: rateLimiting,
            storage,
          } = composition;
          const publicUrl = env.KONDIS_MCP_PUBLIC_URL;
          const mcp = createMcpApp({
            queries,
            sessions,
            keys,
            operations,
            oauth,
            preferences,
            rateLimiting,
            storage,
            publicUrl,
            trustProxyHeaders: composition.config.trustProxyHeaders,
            runsOnCloudflare: composition.config.runsOnCloudflare,
            webProxySecret: composition.config.webProxySecret,
            mutationsEnabled,
            demoMode,
            demoUserId: demoUser?.id,
          });
          const response = await mcp.fetch(request);
          if (composition.wakes) {
            _ctx.waitUntil(composition.wakes.flush());
          } else if (response.ok && request.method === 'POST' && !demoMode && composition.queueBindingsConfigured) {
            _ctx.waitUntil(dispatchWorkerJobs(env));
          }
          return response;
        }
        if (demoMode && !isReadRequest(request)) {
          return Response.json(
            { statusCode: 405, message: 'This demo is read-only' },
            { status: 405, headers: { Allow: 'GET, HEAD, OPTIONS' } },
          );
        }
        const app = requestApp(env, composition);
        const response = await requestScope.run({ composition, demoUser }, () => app.fetch(request, env, _ctx));
        if (composition.wakes) {
          // The request's jobs are committed; wake the queues it added them to.
          _ctx.waitUntil(composition.wakes.flush());
        } else if (
          response.ok &&
          request.method === 'POST' &&
          (new URL(request.url).pathname.endsWith('/upload/activity') ||
            new URL(request.url).pathname.endsWith('/activities') ||
            new URL(request.url).pathname.endsWith('/manual-activities')) &&
          composition.queueBindingsConfigured
        ) {
          _ctx.waitUntil(dispatchWorkerJobs(env));
        }
        return demoMode && isDemoCacheable(request, response) ? withDemoCacheHeaders(response) : response;
      },
    );
  },

  async queue(batch: WorkerQueueBatch, env: WorkerEnv): Promise<void> {
    if (!workerDatabaseUrl(env)) {
      throw new Error('PostgreSQL is required for queue processing');
    }
    const queue = parseQueueBindingName(batch.queue);
    if (!queue) {
      throw new Error(`Unexpected Cloudflare Queue consumer binding: ${batch.queue}`);
    }
    if (isSelfHosted(env)) {
      await handleQueueWake(env, queue, batch);
      return;
    }
    if (!queue.deadLetter) {
      await executeQueueBatch(env, queue.name, batch);
      return;
    }
    await runEffect(
      scopedResource(
        () => createWorkerInvocationComposition(env),
        (composition) =>
          Effect.gen(function* () {
            yield* handleQueueBatch(composition.postgresJobService, toDeliveryBatch(batch), queue.name, true);
            yield* composition.postgresJobService.drainUnpublishedJobs();
          }),
      ),
    );
  },

  async scheduled(event: ScheduledEvent, env: WorkerEnv): Promise<void> {
    if (isEnabled(env.KONDIS_DEMO_MODE)) {
      const activationFailure = await activateDemoLiveTracker(env);
      if (activationFailure) {
        console.error('Demo live tracker scheduled activation failed', { status: activationFailure.status });
      }
      if (workerDatabaseUrl(env)) {
        await runEffect(
          scopedResource(
            () => createWorkerInvocationComposition(env),
            (composition) =>
              Effect.gen(function* () {
                if (composition.queueBindingsConfigured) {
                  yield* composition.postgresJobService.drainUnpublishedJobs();
                }
              }),
          ),
        );
      }
      return;
    }
    if (!workerDatabaseUrl(env)) {
      throw new Error('PostgreSQL is required for scheduled jobs');
    }
    await runEffect(
      scopedResource(
        () => compose(env),
        (composition) =>
          Effect.gen(function* () {
            yield* composition.postgresJobService.runScheduledCron(event.cron);
          }),
      ),
    );
  },
};

/**
 * On the self-hosted server a message carries no job: it says that its queue may have work. One wake-up runs the
 * queue until it is empty, so the messages delivered with it, and those that arrive while it runs, start nothing.
 */
const handleQueueWake = async (
  env: WorkerEnv,
  queue: { deadLetter: boolean; name: QueueName },
  batch: WorkerQueueBatch,
): Promise<void> => {
  const [first, ...rest] = batch.messages;
  for (const message of rest) {
    message.ack();
  }
  if (queue.deadLetter) {
    // A wake-up that kept failing. The jobs are in the database and the next wake-up finds them.
    first?.ack();
    return;
  }
  try {
    await runWokenQueue(env, queue.name);
    first?.ack();
  } catch (error) {
    console.error(`Queue run failed for ${queue.name}`, {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    first?.retry({ delaySeconds: 5 });
  }
};

const publishRealtime = async (request: Request, env: WorkerEnv): Promise<Response> => {
  const realtime = realtimeNamespace(env);
  if (!realtime || !env.KONDIS_REALTIME_PUBLISH_TOKEN) {
    return Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });
  }
  if (request.headers.get('Authorization') !== `Bearer ${env.KONDIS_REALTIME_PUBLISH_TOKEN}`) {
    return Response.json({ statusCode: 401, message: 'Unauthorized' }, { status: 401 });
  }
  let event: unknown;
  try {
    event = await request.json();
  } catch {
    return Response.json({ statusCode: 400, message: 'Bad Request' }, { status: 400 });
  }
  if (!isWebsocketEvent(event)) {
    return Response.json({ statusCode: 400, message: 'Bad Request' }, { status: 400 });
  }
  const target = realtime.get(realtime.idFromName(REALTIME_DURABLE_OBJECT_NAME));
  const response = await target.fetch('https://realtime.internal/publish', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(event),
  });
  return new Response(null, { status: response.ok ? 204 : 502 });
};

const isEnabled = (value: boolean | string | undefined): boolean => value === true || value === 'true';

const isReadRequest = (request: Request): boolean => ['GET', 'HEAD', 'OPTIONS'].includes(request.method);

const isDemoCacheable = (request: Request, response: Response): boolean => {
  const path = new URL(request.url).pathname;
  return (
    request.method === 'GET' &&
    response.ok &&
    !path.includes('/events') &&
    !path.includes('/live-activities') &&
    !/\/strength\/workouts\/[^/]+\/live$/.test(path) &&
    !path.endsWith('/auth/activity-events-ticket') &&
    !path.includes('/_internal/')
  );
};

const withDemoCacheHeaders = (response: Response): Response => {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'public, max-age=0, s-maxage=86400, stale-while-revalidate=604800');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
};

const executeQueueBatch = async (env: WorkerEnv, queue: QueueName, batch: WorkerQueueBatch): Promise<void> => {
  if (!env.QUEUE_EXECUTOR) {
    await runEffect(
      scopedResource(
        () => createWorkerInvocationComposition(env),
        (composition) =>
          Effect.gen(function* () {
            yield* handleQueueBatch(composition.postgresJobService, toDeliveryBatch(batch), queue);
            yield* composition.postgresJobService.drainUnpublishedJobs();
          }),
      ),
    );
    return;
  }
  const response = await env.QUEUE_EXECUTOR.fetch(
    new Request(`https://queue-executor.internal${QUEUE_EXECUTOR_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(
        queueExecutorRequest(
          queue,
          batch.messages.map((message) => message.body),
        ),
      ),
    }),
  );
  if (!response.ok) {
    throw new Error(`Queue executor failed with HTTP ${response.status}`);
  }
  const result: unknown = await response.json();
  if (!isQueueExecutorResponse(result, batch.messages.length)) {
    throw new Error('Queue executor returned an invalid delivery result');
  }
  for (const [index, outcome] of result.outcomes.entries()) {
    if (outcome === 'acknowledge') {
      batch.messages[index].ack();
    } else {
      batch.messages[index].retry();
    }
  }
};

const isRealtimeUpgrade = (request: Request): boolean =>
  (new URL(request.url).pathname === '/events' || new URL(request.url).pathname === '/api/v1/events') &&
  request.headers.get('Upgrade')?.toLowerCase() === 'websocket';

const handleRealtimeUpgrade = async (
  request: Request,
  composition: WorkerInvocationComposition,
  env: WorkerEnv,
): Promise<Response> => {
  const realtime = realtimeNamespace(env);
  if (!realtime) {
    return Response.json({ statusCode: 404, message: 'Not Found' }, { status: 404 });
  }
  const ticket = new URL(request.url).searchParams.get('ticket');
  const verified = await composition.authCredentialRepository.findEventTicket(ticket);
  if (!verified || (verified.scope === 'activity-events' && !verified.userId)) {
    console.warn('Realtime WebSocket ticket rejected', {
      hasTicket: Boolean(ticket),
      path: new URL(request.url).pathname,
    });
    return Response.json({ statusCode: 401, message: 'Unauthorized' }, { status: 401 });
  }
  const target = realtime.get(realtime.idFromName(REALTIME_DURABLE_OBJECT_NAME));
  const url = new URL('https://realtime.internal/connect');
  url.searchParams.set('scope', verified.scope);
  url.searchParams.set('sessionId', verified.sessionId);
  url.searchParams.set('sessionExpiresAt', String(verified.sessionExpiresAt.getTime()));
  if (verified.userId) {
    url.searchParams.set('userId', verified.userId);
  }
  const headers = new Headers(request.headers);
  headers.set('Upgrade', 'websocket');
  try {
    const response = await target.fetch(new Request(url, { headers }));
    console.log('Realtime Durable Object upgrade response', {
      scope: verified.scope,
      status: response.status,
    });
    return response;
  } catch (error) {
    console.error('Realtime Durable Object upgrade failed', {
      error: error instanceof Error ? error.message : String(error),
      scope: verified.scope,
    });
    return Response.json({ statusCode: 502, message: 'Realtime service unavailable' }, { status: 502 });
  }
};

const dispatchWorkerJobs = async (env: WorkerEnv): Promise<void> => {
  await runEffect(
    scopedResource(
      () => createWorkerInvocationComposition(env),
      (composition) =>
        Effect.gen(function* () {
          yield* composition.postgresJobService.drainUnpublishedJobs();
        }),
    ),
  );
};

export const parseQueueBindingName = (bindingName: string): { deadLetter: boolean; name: QueueName } | undefined => {
  for (const name of Object.values(QueueName)) {
    const resourceName = name.replaceAll(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    if (bindingName === `${resourceName}-dlq` || bindingName.endsWith(`-${resourceName}-dlq`)) {
      return { deadLetter: true, name };
    }
    if (bindingName === resourceName || bindingName.endsWith(`-${resourceName}`)) {
      return { deadLetter: false, name };
    }
  }
  return undefined;
};
