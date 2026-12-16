import { createRoute, OpenAPIHono } from '@hono/zod-openapi';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

import { createApiAuthMiddleware, type ApiCredentialLookup, type ApiEnv, type DemoUser } from 'src/api/auth';
import { registerAllRouteGroups, type ApiRouteGroups } from 'src/api/route-groups';
import { routeScopes } from 'src/api/scopes';
import { RequestValidationError } from 'src/api/validation';
import { PingResponseSchema } from 'src/dtos/ping.dto';
import { isDomainError, toHttpError } from 'src/errors';
import type { Scope } from 'src/mcp/context';
import { ServerService } from 'src/services/server.service';

export const API_PREFIX = '/api/v1';

export type ApiDependencies = ApiRouteGroups & {
  server: Pick<ServerService, 'ping'>;
  credentials?: ApiCredentialLookup;
};

const pingRoute = createRoute({
  method: 'get',
  path: '/ping',
  operationId: 'ServerController_ping',
  parameters: [],
  responses: {
    200: {
      description: 'The API is reachable',
      content: {
        'application/json': {
          schema: PingResponseSchema,
        },
      },
    },
  },
  summary: 'Health check endpoint',
  tags: ['server'],
});

const publicRoutes = new Set([
  `${pingRoute.method.toUpperCase()} ${pingRoute.path}`,
  'GET /activities/types',
  'GET /auth/capabilities',
  'GET /auth/setup',
  'POST /auth/setup',
  'POST /auth/setup/verify',
  'POST /auth/setup/validate',
  'POST /auth/login',
  'POST /auth/register',
]);

export const isPublicApiRoute = (method: string, path: string) => {
  const normalizedMethod = method === 'HEAD' ? 'GET' : method;
  const runtimePath = path.startsWith(`${API_PREFIX}/`) ? path.slice(API_PREFIX.length) : path;
  const normalizedPath = runtimePath.length > 1 ? runtimePath.replace(/\/+$/, '') : runtimePath;
  return (
    publicRoutes.has(`${normalizedMethod} ${normalizedPath}`) ||
    (normalizedMethod === 'GET' && normalizedPath.startsWith('/live-activities/shared/'))
  );
};

export const createApiShell = (
  sessions: ApiDependencies['sessions'],
  demoUser?: DemoUser,
  credentials?: ApiCredentialLookup,
) => {
  const app = new OpenAPIHono<ApiEnv>({
    strict: false,
    defaultHook: (result, context) => {
      if (!result.success) {
        return context.json({ statusCode: 400, message: 'Validation failed', errors: result.error.issues }, 400);
      }
    },
  });

  app.use('*', createApiAuthMiddleware(sessions, isPublicApiRoute, demoUser, credentials));

  registerApiErrorHandlers(app);
  return app;
};

export const registerApiErrorHandlers = (app: OpenAPIHono<ApiEnv>) => {
  app.notFound((context) => context.json({ statusCode: 404, message: 'Not Found' }, 404));
  app.onError((error, context) => {
    if (error instanceof RequestValidationError) {
      return context.json({ statusCode: 400, message: error.message, errors: error.issues }, 400);
    }
    if (isDomainError(error)) {
      const { status, body, headers } = toHttpError(error);
      return context.json(body, status as ContentfulStatusCode, headers);
    }
    console.error(error);
    return context.json({ statusCode: 500, message: 'Internal server error' }, 500);
  });
};

export const createApiApp = ({
  activities,
  activityImages,
  auth,
  config,
  credentials,
  files,
  jobs,
  liveActivities,
  server,
  sessions,
  social,
  strength,
  uploads,
  uploadService,
  userService,
  users,
}: ApiDependencies) => {
  const app = createApiShell(sessions, undefined, credentials);
  app.openapi(pingRoute, (context) => context.json(server.ping(), 200));
  registerAllRouteGroups(app, {
    activities,
    activityImages,
    auth,
    config,
    files,
    jobs,
    liveActivities,
    sessions,
    social,
    strength,
    uploads,
    uploadService,
    userService,
    users,
  });

  return app;
};

export type KondisApiApp = ReturnType<typeof createApiApp>;

const SCOPE_DESCRIPTIONS = {
  'profile:read': 'Read your profile and preferences',
  'activities:read': 'Read your activities and training summaries',
  'location:read': 'Read GPS coordinates',
  'activities:write': 'Create and edit activities',
  'activities:import': 'Import activity files',
} satisfies Record<Scope, string>;

const SECURITY_SCHEMES = {
  session: {
    type: 'http',
    scheme: 'bearer',
    description: 'The `accessToken` from `POST /auth/login`. Sessions reach every operation that needs sign-in.',
  },
  apiKey: {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'kondis_<64 hex characters>',
    description:
      'A personal API key created under Settings → Connected apps. It reaches only the operations its scopes allow.',
  },
  oauth2: {
    type: 'oauth2',
    description:
      'Authorization code with PKCE (S256) for public clients. Request the resource `https://<your-server>/api/v1`; tokens issued for the MCP endpoint are rejected here.',
    flows: {
      authorizationCode: {
        authorizationUrl: '/oauth/authorize',
        tokenUrl: '/oauth/token',
        refreshUrl: '/oauth/token',
        scopes: SCOPE_DESCRIPTIONS,
      },
    },
  },
} as const;

// Session tokens reach every operation that needs sign-in. API keys and OAuth tokens reach only the operations
// listed in ROUTE_SCOPES, with the scopes listed there.
const withSecurity = <T extends ReturnType<KondisApiApp['getOpenAPIDocument']>>(document: T): T => {
  for (const [path, operations] of Object.entries(document.paths ?? {})) {
    for (const method of ['get', 'put', 'post', 'delete', 'patch'] as const) {
      const operation = operations?.[method];
      if (!operation || isPublicApiRoute(method.toUpperCase(), path)) {
        continue;
      }
      const scopes = routeScopes(method, path);
      // OpenAPI 3.0 only lets OAuth requirements list scopes, so key scopes go in an extension as well.
      operation.security = scopes ? [{ session: [] }, { apiKey: [] }, { oauth2: [...scopes] }] : [{ session: [] }];
      if (scopes) {
        Object.assign(operation, { 'x-kondis-scopes': [...scopes] });
      }
    }
  }
  document.components = { ...document.components, securitySchemes: SECURITY_SCHEMES };
  return document;
};

export const createOpenApiDocument = (app: KondisApiApp) =>
  withSecurity(
    app.getOpenAPIDocument({
      openapi: '3.0.0',
      info: {
        title: 'Kondis API',
        description: [
          'The HTTP API used by the Kondis web app and Android app. Every Kondis server serves it under `/api/v1`, so requests go to your own server, for example `https://kondis.example.com/api/v1`.',
          'Sign in with `POST /auth/login` and send the `accessToken` from the response in an `Authorization: Bearer` header. The health check, sign-in and registration endpoints work without a token.',
          'Other apps and servers should not use a session. They send an API key, or an OAuth access token issued for the resource `https://<your-server>/api/v1`, in the same header. Those credentials carry scopes and reach only the operations that list them.',
          'Endpoints can still change between Kondis releases.',
        ].join('\n\n'),
        version: '0.0.0',
      },
      servers: [{ url: API_PREFIX }],
    }),
  );
