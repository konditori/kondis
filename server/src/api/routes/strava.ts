import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';

import type { ApiEnv } from 'src/api/auth';
import { jsonBodyMiddleware } from 'src/api/validation';
import {
  StravaApplicationSchema,
  StravaAuthorizeCompleteSchema,
  StravaAuthorizeResponseSchema,
  StravaAuthorizeSchema,
  StravaConnectionSchema,
  StravaExportSchema,
  StravaSessionSchema,
} from 'src/dtos/strava.dto';
import type { PromiseService } from 'src/effect';
import type { StravaService } from 'src/services/strava.service';

export type StravaRouteService = Pick<
  PromiseService<StravaService>,
  | 'authorize'
  | 'completeAuthorization'
  | 'getConnection'
  | 'getExport'
  | 'queueExport'
  | 'removeApplication'
  | 'removeSession'
  | 'saveApplication'
  | 'saveSession'
>;

// None of these routes is in ROUTE_SCOPES: Strava credentials are for a signed-in user, never for an API key.
const tags = ['strava'];
const idParams = z.object({ id: z.uuid() });
const json = <T extends z.ZodType>(schema: T) => ({ 'application/json': { schema } });
const body = <T extends z.ZodType>(schema: T) => ({ required: true, content: json(schema) });

const connectionResponse = StravaConnectionSchema.openapi('StravaConnectionDto_Output');
const exportResponse = StravaExportSchema.openapi('StravaExportDto_Output');
const authorizeResponse = StravaAuthorizeResponseSchema.openapi('StravaAuthorizeResponseDto_Output');
const connection = { 200: { description: 'Your Strava connection', content: json(connectionResponse) } };

const getConnectionRoute = createRoute({
  method: 'get',
  path: '/strava/connection',
  operationId: 'StravaController_getConnection',
  responses: connection,
  summary: 'How your account is connected to Strava',
  tags,
});
const saveApplicationRoute = createRoute({
  method: 'put',
  path: '/strava/application',
  operationId: 'StravaController_saveApplication',
  middleware: [jsonBodyMiddleware] as const,
  request: { body: body(StravaApplicationSchema.openapi('StravaApplicationDto')) },
  responses: connection,
  summary: 'Save your Strava API application',
  tags,
});
const removeApplicationRoute = createRoute({
  method: 'delete',
  path: '/strava/application',
  operationId: 'StravaController_removeApplication',
  responses: connection,
  summary: 'Forget your Strava API application and its access',
  tags,
});
const authorizeRoute = createRoute({
  method: 'post',
  path: '/strava/authorize',
  operationId: 'StravaController_authorize',
  middleware: [jsonBodyMiddleware] as const,
  request: { body: body(StravaAuthorizeSchema.openapi('StravaAuthorizeDto')) },
  responses: {
    200: { description: 'The Strava page that approves the application', content: json(authorizeResponse) },
  },
  summary: 'Start approving your Strava API application',
  tags,
});
const completeAuthorizationRoute = createRoute({
  method: 'post',
  path: '/strava/authorize/complete',
  operationId: 'StravaController_completeAuthorization',
  middleware: [jsonBodyMiddleware] as const,
  request: { body: body(StravaAuthorizeCompleteSchema.openapi('StravaAuthorizeCompleteDto')) },
  responses: connection,
  summary: 'Finish approving your Strava API application',
  tags,
});
const saveSessionRoute = createRoute({
  method: 'put',
  path: '/strava/session',
  operationId: 'StravaController_saveSession',
  middleware: [jsonBodyMiddleware] as const,
  request: { body: body(StravaSessionSchema.openapi('StravaSessionDto')) },
  responses: connection,
  summary: 'Save a Strava session cookie after checking it with Strava',
  tags,
});
const removeSessionRoute = createRoute({
  method: 'delete',
  path: '/strava/session',
  operationId: 'StravaController_removeSession',
  responses: connection,
  summary: 'Forget your Strava session cookie',
  tags,
});
const getExportRoute = createRoute({
  method: 'get',
  path: '/activities/{id}/strava',
  operationId: 'StravaController_getExport',
  request: { params: idParams },
  responses: { 200: { description: 'Whether and how the activity was sent', content: json(exportResponse) } },
  summary: "An activity's export to Strava",
  tags,
});
const queueExportRoute = createRoute({
  method: 'post',
  path: '/activities/{id}/strava',
  operationId: 'StravaController_queueExport',
  request: { params: idParams },
  responses: { 202: { description: 'The export is queued', content: json(exportResponse) } },
  summary: 'Send an activity to Strava',
  tags,
});

export const registerStravaRoutes = (app: OpenAPIHono<ApiEnv>, service: StravaRouteService): void => {
  app.openapi(getConnectionRoute, async (c) =>
    c.json(connectionResponse.parse(await service.getConnection(c.get('user').id)), 200),
  );
  app.openapi(saveApplicationRoute, async (c) =>
    c.json(connectionResponse.parse(await service.saveApplication(c.get('user').id, c.req.valid('json'))), 200),
  );
  app.openapi(removeApplicationRoute, async (c) =>
    c.json(connectionResponse.parse(await service.removeApplication(c.get('user').id)), 200),
  );
  app.openapi(authorizeRoute, async (c) =>
    c.json(authorizeResponse.parse(await service.authorize(c.get('user').id, c.req.valid('json').redirectUri)), 200),
  );
  app.openapi(completeAuthorizationRoute, async (c) =>
    c.json(connectionResponse.parse(await service.completeAuthorization(c.get('user').id, c.req.valid('json'))), 200),
  );
  app.openapi(saveSessionRoute, async (c) =>
    c.json(connectionResponse.parse(await service.saveSession(c.get('user').id, c.req.valid('json').cookie)), 200),
  );
  app.openapi(removeSessionRoute, async (c) =>
    c.json(connectionResponse.parse(await service.removeSession(c.get('user').id)), 200),
  );
  app.openapi(getExportRoute, async (c) =>
    c.json(exportResponse.parse(await service.getExport(c.get('user').id, c.req.valid('param').id)), 200),
  );
  app.openapi(queueExportRoute, async (c) =>
    c.json(exportResponse.parse(await service.queueExport(c.get('user').id, c.req.valid('param').id)), 202),
  );
};
