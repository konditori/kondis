import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';

import type { ApiEnv } from 'src/api/auth';
import { jsonBodyMiddleware, parseRequest } from 'src/api/validation';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import {
  type ActivityUploadDto,
  type ActivityUploadFieldsDto,
  ActivityUploadFieldsSchema,
  ActivityUploadListSchema,
  ActivityUploadResponseSchema,
  ActivityUploadSchema,
  TakeoutArchiveCreateSchema,
  TakeoutImportListSchema,
  TakeoutImportStatusSchema,
} from 'src/dtos/upload.dto';
import { ActivityType, TakeoutSource, UploadKind } from 'src/enum';
import { ConflictError, NotFoundError, PayloadTooLargeError } from 'src/errors';
import type { ActivityUploadSubmission } from 'src/services/activity-upload-request';
import type { ActivityFileUpload, UploadReader } from 'src/types';
import type { UploadedFileData } from 'src/types/uploads';
import { pieceReader } from 'src/utils/streams';

export type ActivityUploadRouteService = {
  submitActivityUpload(
    file: UploadedFileData | undefined,
    userId: string,
    fields: ActivityUploadFieldsDto,
  ): Promise<ActivityUploadSubmission>;
  getActivityUpload(id: string, userId: string): Promise<ActivityUploadDto>;
  findActivityUploads(externalId: string, userId: string): Promise<ActivityUploadDto[]>;
};

type TakeoutImportStatus = z.output<typeof TakeoutImportStatusSchema>;

export type TakeoutImportRouteService = {
  createTakeoutImport: (
    userId: string,
    source: TakeoutSource,
    archive: z.output<typeof TakeoutArchiveCreateSchema>,
  ) => Promise<TakeoutImportStatus>;
  receiveTakeoutChunk: (
    importId: string,
    userId: string,
    source: TakeoutSource,
    offset: number,
    body: Uint8Array,
  ) => Promise<TakeoutImportStatus>;
  listTakeoutImports: (userId: string, source: TakeoutSource) => Promise<{ imports: TakeoutImportStatus[] }>;
  getTakeoutImportStatus: (id: string, userId: string, source: TakeoutSource) => Promise<TakeoutImportStatus>;
  cancelTakeoutImport: (importId: string, userId: string, source: TakeoutSource) => Promise<boolean>;
};

export type UploadRouteService = ActivityUploadRouteService & TakeoutImportRouteService;

const idParams = z.object({ id: z.string().uuid() });
const activityResponse = ActivityUploadResponseSchema.openapi('ActivityUploadResponseDto_Output');
const uploadResponse = ActivityUploadSchema.openapi('ActivityUploadDto_Output');
const uploadListResponse = ActivityUploadListSchema.openapi('ActivityUploadListDto_Output');
const statusResponse = TakeoutImportStatusSchema.openapi('TakeoutImportStatusDto_Output');
const listResponse = TakeoutImportListSchema.openapi('TakeoutImportListDto_Output');

// Once /api/v1 accepts scoped API keys and OAuth tokens, these three routes require the activities:import scope.
const activityRoute = createRoute({
  method: 'post',
  path: '/upload/activity',
  operationId: 'UploadController_uploadActivity',
  parameters: [],
  request: {
    body: {
      required: true,
      content: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            required: ['file'],
            properties: {
              file: { type: 'string', format: 'binary', description: '.fit, .tcx, or .gpx activity file' },
              externalId: {
                type: 'string',
                maxLength: 255,
                description:
                  'Your own id for this activity, unique for your user. Sending the same externalId again returns the first upload with status 200 and stores nothing.',
              },
              name: { type: 'string', maxLength: 200, description: 'Activity name; replaces the one in the file' },
              description: {
                type: 'string',
                maxLength: 10_000,
                description: 'Activity description; replaces the one in the file',
              },
              sport: {
                type: 'string',
                enum: Object.values(ActivityType),
                description: 'Activity type; replaces the one read from the file',
              },
              source: {
                type: 'string',
                maxLength: 64,
                description: 'Short name of the app that sent the file, such as zluggish',
              },
            },
          },
        },
      },
    },
  },
  responses: {
    200: {
      description: 'An upload with this externalId already exists; this is its current state',
      content: { 'application/json': { schema: activityResponse } },
    },
    201: {
      description:
        'The file is stored and queued. Poll GET /uploads/{uploadId} until status is parsed, duplicate or failed.',
      content: { 'application/json': { schema: activityResponse } },
    },
  },
  summary: 'Upload a FIT, TCX, or GPX activity file',
  tags: ['uploads'],
});

const getUploadRoute = createRoute({
  method: 'get',
  path: '/uploads/{uploadId}',
  operationId: 'UploadController_getUpload',
  request: { params: z.object({ uploadId: z.string().uuid() }) },
  responses: {
    200: {
      description: 'Current state of the upload',
      content: { 'application/json': { schema: uploadResponse } },
    },
    404: { description: 'No upload with this id belongs to you' },
  },
  summary: 'Get the processing state of an activity upload',
  tags: ['uploads'],
});

const findUploadsRoute = createRoute({
  method: 'get',
  path: '/uploads',
  operationId: 'UploadController_findUploads',
  request: { query: z.object({ externalId: z.string().min(1).max(255) }) },
  responses: {
    200: {
      description: 'Your upload with this externalId, if there is one',
      content: { 'application/json': { schema: uploadListResponse } },
    },
  },
  summary: 'Find an activity upload by its externalId',
  tags: ['uploads'],
});

type TakeoutRouteSource = { path: string; operation: string; name: string };

const TAKEOUT_SOURCES: Record<TakeoutSource, TakeoutRouteSource> = {
  [TakeoutSource.Strava]: {
    path: '/upload/strava/imports',
    operation: 'StravaImportController',
    name: 'Strava export',
  },
  [TakeoutSource.Kondis]: {
    path: '/upload/kondis/imports',
    operation: 'KondisImportController',
    name: 'Kondis takeout',
  },
};

/**
The five import routes of one source. A Strava export and a Kondis takeout each have their own, and each only
accepts its own archives and only lists and reaches its own imports.
*/
const takeoutRoutes = (source: TakeoutSource) => {
  const { path, operation, name } = TAKEOUT_SOURCES[source];
  const other = TAKEOUT_SOURCES[source === TakeoutSource.Strava ? TakeoutSource.Kondis : TakeoutSource.Strava];
  // OpenAPI's path parameter, written out where the route paths are built.
  const id = '{id}';
  return {
    create: createRoute({
      method: 'post',
      path,
      operationId: `${operation}_create`,
      middleware: [jsonBodyMiddleware] as const,
      request: {
        body: {
          required: true,
          content: { 'application/json': { schema: TakeoutArchiveCreateSchema.openapi('TakeoutArchiveCreateDto') } },
        },
      },
      responses: {
        201: {
          description: `Import created in status receiving. Send the archive with PUT ${path}/${id}/archive, in chunks of archive.chunkSize bytes. ${name} uploads you left unfinished are cancelled.`,
          content: { 'application/json': { schema: statusResponse } },
        },
        413: { description: 'The archive is larger than capabilities uploads.limits.takeoutArchiveBytes' },
      },
      summary: `Start a ${name} import`,
      description: `Only a ${name} is imported here. A ${other.name} sent here fails once it is unpacked; send it to ${other.path}.`,
      tags: ['uploads'],
    }),
    chunk: createRoute({
      method: 'put',
      path: `${path}/${id}/archive`,
      operationId: `${operation}_uploadChunk`,
      request: {
        params: idParams,
        query: z.object({
          offset: z.coerce.number().int().nonnegative().describe('Byte offset of this chunk in the archive'),
        }),
        body: {
          required: true,
          content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
        },
      },
      responses: {
        200: {
          description:
            'The chunk is stored, or was already: continue at archive.received. After the last chunk the status is scanning and the server imports the archive without the client.',
          content: { 'application/json': { schema: statusResponse } },
        },
        400: { description: 'The chunk is not exactly min(chunkSize, size - offset) bytes' },
        409: { description: 'The offset is not archive.received, or the import no longer accepts chunks' },
      },
      summary: `Send one chunk of a ${name}`,
      tags: ['uploads'],
    }),
    list: createRoute({
      method: 'get',
      path,
      operationId: `${operation}_list`,
      responses: {
        200: {
          description: 'Your most recent imports, newest first',
          content: { 'application/json': { schema: listResponse } },
        },
      },
      summary: `List your recent ${name} imports`,
      tags: ['uploads'],
    }),
    cancel: createRoute({
      method: 'post',
      path: `${path}/${id}/cancel`,
      operationId: `${operation}_cancel`,
      request: { params: idParams },
      responses: { 204: { description: 'Import cancelled' } },
      summary: `Cancel a ${name} import`,
      tags: ['uploads'],
    }),
    status: createRoute({
      method: 'get',
      path: `${path}/${id}`,
      operationId: `${operation}_getStatus`,
      request: { params: idParams },
      responses: {
        200: { description: 'Current import progress', content: { 'application/json': { schema: statusResponse } } },
      },
      summary: `Get ${name} import progress`,
      tags: ['uploads'],
    }),
  };
};

// The chunk body, refused before it is read when it announces more than one chunk.
/**
 * Reads one archive chunk, giving up as soon as it passes the chunk size. The web gateway
 * drops Content-Length, so the header cannot be relied on to refuse an oversized body.
 */
export const readChunk = async (
  request: Request,
  maximum: number = UPLOAD_LIMITS.takeoutChunkBytes,
): Promise<Uint8Array> => {
  const tooLarge = () => new PayloadTooLargeError({ message: `A chunk is at most ${maximum} bytes` });
  const announced = Number(request.headers.get('content-length'));
  if (Number.isSafeInteger(announced) && announced > maximum) {
    throw tooLarge();
  }
  if (!request.body) {
    return new Uint8Array();
  }
  const reader = pieceReader(request.body);
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const piece = await reader.read();
    if (!piece) {
      break;
    }
    length += piece.byteLength;
    if (length > maximum) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    parts.push(piece);
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.byteLength;
  }
  return body;
};

export const registerActivityUploadRoute = (
  app: OpenAPIHono<ApiEnv>,
  service: ActivityUploadRouteService,
  uploads: UploadReader,
): void => {
  app.openapi(activityRoute, async (context) => {
    // The web app says who chose the file. By the time it is sent, another tab can have signed in as someone else.
    const chosenBy = context.req.header('X-Kondis-User');
    if (chosenBy && chosenBy !== context.get('user').id) {
      throw new ConflictError({ message: 'Another account is signed in now' });
    }
    const upload = (await uploads.read(context.req.raw, context.env, UploadKind.Activity)) as ActivityFileUpload;
    const fields = parseRequest(ActivityUploadFieldsSchema, upload.fields);
    const { created, upload: result } = await service.submitActivityUpload(upload.file, context.get('user').id, fields);
    return created
      ? context.json(activityResponse.parse(result), 201)
      : context.json(activityResponse.parse(result), 200);
  });
  app.openapi(getUploadRoute, async (context) =>
    context.json(
      uploadResponse.parse(
        await service.getActivityUpload(context.req.valid('param').uploadId, context.get('user').id),
      ),
      200,
    ),
  );
  app.openapi(findUploadsRoute, async (context) =>
    context.json(
      uploadListResponse.parse({
        uploads: await service.findActivityUploads(context.req.valid('query').externalId, context.get('user').id),
      }),
      200,
    ),
  );
};

const registerTakeoutSourceRoutes = (
  app: OpenAPIHono<ApiEnv>,
  service: TakeoutImportRouteService,
  source: TakeoutSource,
): void => {
  const routes = takeoutRoutes(source);
  app.openapi(routes.create, async (context) =>
    context.json(
      statusResponse.parse(
        await service.createTakeoutImport(context.get('user').id, source, context.req.valid('json')),
      ),
      201,
    ),
  );
  app.openapi(routes.chunk, async (context) =>
    context.json(
      statusResponse.parse(
        await service.receiveTakeoutChunk(
          context.req.valid('param').id,
          context.get('user').id,
          source,
          context.req.valid('query').offset,
          await readChunk(context.req.raw),
        ),
      ),
      200,
    ),
  );
  app.openapi(routes.list, async (context) =>
    context.json(listResponse.parse(await service.listTakeoutImports(context.get('user').id, source)), 200),
  );
  app.openapi(routes.cancel, async (context) => {
    if (!(await service.cancelTakeoutImport(context.req.valid('param').id, context.get('user').id, source))) {
      throw new NotFoundError({ message: 'Takeout import not found' });
    }
    return context.body(null, 204);
  });
  app.openapi(routes.status, async (context) =>
    context.json(
      statusResponse.parse(
        await service.getTakeoutImportStatus(context.req.valid('param').id, context.get('user').id, source),
      ),
      200,
    ),
  );
};

export const registerTakeoutImportRoutes = (app: OpenAPIHono<ApiEnv>, service: TakeoutImportRouteService): void => {
  registerTakeoutSourceRoutes(app, service, TakeoutSource.Strava);
  registerTakeoutSourceRoutes(app, service, TakeoutSource.Kondis);
};

export const registerUploadRoutes = (
  app: OpenAPIHono<ApiEnv>,
  service: UploadRouteService,
  uploads: UploadReader,
): void => {
  registerActivityUploadRoute(app, service, uploads);
  registerTakeoutImportRoutes(app, service);
};
