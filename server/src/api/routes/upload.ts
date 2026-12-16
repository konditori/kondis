import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi';

import type { ApiEnv } from 'src/api/auth';
import { parseRequest } from 'src/api/validation';
import {
  type ActivityUploadDto,
  type ActivityUploadFieldsDto,
  ActivityUploadFieldsSchema,
  ActivityUploadListSchema,
  ActivityUploadResponseSchema,
  ActivityUploadSchema,
  TakeoutActivityMetadataSchema,
  TakeoutFinalizeSchema,
  TakeoutImportCreateResponseSchema,
  TakeoutImportScanResponseSchema,
  TakeoutImportScanSchema,
  TakeoutImportStatusSchema,
  TakeoutItemFailureSchema,
  TakeoutItemSubmissionResponseSchema,
  TakeoutManualItemSchema,
  TakeoutPhotoMetadataSchema,
} from 'src/dtos/upload.dto';
import { ActivityType, UploadKind } from 'src/enum';
import { BadRequestError, NotFoundError } from 'src/errors';
import type { ActivityUploadSubmission } from 'src/services/activity-upload-request';
import type { ActivityFileUpload, TakeoutActivityUpload, UploadReader } from 'src/types';
import type { UploadedFileData } from 'src/types/uploads';

export type ActivityUploadRouteService = {
  submitActivityUpload(
    file: UploadedFileData | undefined,
    userId: string,
    fields: ActivityUploadFieldsDto,
  ): Promise<ActivityUploadSubmission>;
  getActivityUpload(id: string, userId: string): Promise<ActivityUploadDto>;
  findActivityUploads(externalId: string, userId: string): Promise<ActivityUploadDto[]>;
};

export type TakeoutImportRouteService = {
  createTakeoutImport: (userId: string) => Promise<{ importId: string; status: 'scanning' }>;
  scanTakeoutImport: (
    importId: string,
    userId: string,
    scan: z.output<typeof TakeoutImportScanSchema>,
  ) => Promise<string[]>;
  submitTakeoutPhoto: (
    importId: string,
    userId: string,
    metadata: z.output<typeof TakeoutPhotoMetadataSchema>,
    file: UploadedFileData | undefined,
  ) => Promise<boolean>;
  submitTakeoutActivity: (
    importId: string,
    userId: string,
    metadata: z.output<typeof TakeoutActivityMetadataSchema>,
    file: UploadedFileData | undefined,
  ) => Promise<boolean>;
  submitTakeoutManual: (
    importId: string,
    userId: string,
    item: z.output<typeof TakeoutManualItemSchema>,
  ) => Promise<boolean>;
  finalizeTakeoutImport: (importId: string, userId: string, extractionErrors: number) => Promise<unknown>;
  cancelTakeoutImport: (importId: string, userId: string) => Promise<boolean>;
  failTakeoutItem: (importId: string, userId: string, itemKey: string, error: string) => Promise<boolean>;
  getTakeoutImportStatus: (id: string, userId: string) => Promise<z.output<typeof TakeoutImportStatusSchema>>;
};

export type UploadRouteService = ActivityUploadRouteService & TakeoutImportRouteService;

const idParams = z.object({ id: z.string().uuid() });
const activityResponse = ActivityUploadResponseSchema.openapi('ActivityUploadResponseDto_Output');
const uploadResponse = ActivityUploadSchema.openapi('ActivityUploadDto_Output');
const uploadListResponse = ActivityUploadListSchema.openapi('ActivityUploadListDto_Output');
const createResponse = TakeoutImportCreateResponseSchema.openapi('TakeoutImportCreateResponseDto_Output');
const scanResponse = TakeoutImportScanResponseSchema.openapi('TakeoutImportScanResponseDto_Output');
const itemResponse = TakeoutItemSubmissionResponseSchema.openapi('TakeoutItemSubmissionResponseDto_Output');
const statusResponse = TakeoutImportStatusSchema.openapi('TakeoutImportStatusDto_Output');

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

const createImportRoute = createRoute({
  method: 'post',
  path: '/upload/strava/imports',
  operationId: 'TakeoutImportController_create',
  responses: {
    201: {
      description: 'Browser extraction import created',
      content: { 'application/json': { schema: createResponse } },
    },
  },
  summary: 'Create a browser-extracted Strava takeout import',
  tags: ['uploads'],
});
const scanImportRoute = createRoute({
  method: 'post',
  path: '/upload/strava/imports/{id}/scan',
  operationId: 'TakeoutImportController_scan',
  request: { params: idParams, body: { content: { 'application/json': { schema: TakeoutImportScanSchema } } } },
  responses: {
    200: { description: 'Manifest checkpoints recorded', content: { 'application/json': { schema: scanResponse } } },
  },
  summary: 'Record validated takeout manifest rows',
  tags: ['uploads'],
});
const uploadTakeoutActivityRoute = createRoute({
  method: 'post',
  path: '/upload/strava/imports/{id}/activities',
  operationId: 'TakeoutImportController_uploadActivity',
  request: {
    params: idParams,
    body: {
      required: true,
      content: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            required: ['file', 'metadata'],
            properties: {
              file: {
                type: 'string',
                format: 'binary',
                description: 'One extracted .fit, .tcx, or .gpx activity file',
              },
              metadata: { type: 'string', maxLength: 16 * 1024 },
            },
          },
        },
      },
    },
  },
  responses: {
    202: { description: 'Extracted activity accepted', content: { 'application/json': { schema: itemResponse } } },
  },
  summary: 'Upload one extracted Strava activity',
  tags: ['uploads'],
});
const photoRoute = createRoute({
  method: 'post',
  path: '/upload/strava/imports/{id}/photos',
  operationId: 'TakeoutImportController_uploadPhoto',
  request: {
    params: idParams,
    body: {
      required: true,
      content: {
        'multipart/form-data': {
          schema: {
            type: 'object',
            required: ['file', 'metadata'],
            properties: {
              file: {
                type: 'string',
                format: 'binary',
                description: 'One takeout photo image associated with an activity',
              },
              metadata: { type: 'string', maxLength: 16 * 1024 },
            },
          },
        },
      },
    },
  },
  responses: {
    202: { description: 'Photo staged for its activity', content: { 'application/json': { schema: itemResponse } } },
  },
  summary: 'Stage one takeout photo before submitting its activity',
  tags: ['uploads'],
});
const submitManualRoute = createRoute({
  method: 'post',
  path: '/upload/strava/imports/{id}/manual-activities',
  operationId: 'TakeoutImportController_submitManual',
  request: { params: idParams, body: { content: { 'application/json': { schema: TakeoutManualItemSchema } } } },
  responses: {
    202: { description: 'Manual activity accepted', content: { 'application/json': { schema: itemResponse } } },
  },
  summary: 'Submit one manual Strava activity',
  tags: ['uploads'],
});
const finalizeRoute = createRoute({
  method: 'post',
  path: '/upload/strava/imports/{id}/finalize',
  operationId: 'TakeoutImportController_finalize',
  request: { params: idParams, body: { content: { 'application/json': { schema: TakeoutFinalizeSchema } } } },
  responses: {
    200: { description: 'Extraction is complete', content: { 'application/json': { schema: statusResponse } } },
  },
  summary: 'Mark browser extraction complete',
  tags: ['uploads'],
});
const failItemRoute = createRoute({
  method: 'post',
  path: '/upload/strava/imports/{id}/items/fail',
  operationId: 'TakeoutImportController_failItem',
  request: { params: idParams, body: { content: { 'application/json': { schema: TakeoutItemFailureSchema } } } },
  responses: {
    202: { description: 'Extraction failure checkpointed', content: { 'application/json': { schema: itemResponse } } },
  },
  summary: 'Record an extraction failure for one takeout item',
  tags: ['uploads'],
});
const cancelRoute = createRoute({
  method: 'post',
  path: '/upload/strava/imports/{id}/cancel',
  operationId: 'TakeoutImportController_cancel',
  request: { params: idParams },
  responses: { 204: { description: 'Import cancelled' } },
  summary: 'Cancel a takeout import',
  tags: ['uploads'],
});
const statusRoute = createRoute({
  method: 'get',
  path: '/upload/strava/imports/{id}',
  operationId: 'TakeoutImportController_getStatus',
  request: { params: idParams },
  responses: {
    200: { description: 'Current import progress', content: { 'application/json': { schema: statusResponse } } },
  },
  summary: 'Get browser takeout import progress',
  tags: ['uploads'],
});

export const registerActivityUploadRoute = (
  app: OpenAPIHono<ApiEnv>,
  service: ActivityUploadRouteService,
  uploads: UploadReader,
): void => {
  app.openapi(activityRoute, async (context) => {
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

export const registerTakeoutImportRoutes = (
  app: OpenAPIHono<ApiEnv>,
  service: TakeoutImportRouteService,
  uploads: UploadReader,
): void => {
  app.openapi(createImportRoute, async (context) =>
    context.json(createResponse.parse(await service.createTakeoutImport(context.get('user').id)), 201),
  );
  app.openapi(scanImportRoute, async (context) =>
    context.json(
      scanResponse.parse({
        pendingItemKeys: await service.scanTakeoutImport(
          context.req.valid('param').id,
          context.get('user').id,
          context.req.valid('json'),
        ),
      }),
      200,
    ),
  );
  app.openapi(uploadTakeoutActivityRoute, async (context) => {
    const upload = (await uploads.read(context.req.raw, context.env, UploadKind.TakeoutActivity)) as
      TakeoutActivityUpload | undefined;
    const rawMetadata = upload?.metadata;
    let metadata: z.output<typeof TakeoutActivityMetadataSchema>;
    try {
      metadata = TakeoutActivityMetadataSchema.parse(JSON.parse(rawMetadata ?? ''));
    } catch {
      throw new BadRequestError({ message: 'Invalid takeout metadata field' });
    }
    return context.json(
      itemResponse.parse({
        accepted: await service.submitTakeoutActivity(
          context.req.valid('param').id,
          context.get('user').id,
          metadata,
          upload?.file,
        ),
      }),
      202,
    );
  });
  app.openapi(photoRoute, async (context) => {
    const upload = (await uploads.read(context.req.raw, context.env, UploadKind.TakeoutPhoto)) as
      TakeoutActivityUpload | undefined;
    let metadata: z.output<typeof TakeoutPhotoMetadataSchema>;
    try {
      metadata = TakeoutPhotoMetadataSchema.parse(JSON.parse(upload?.metadata ?? ''));
    } catch {
      throw new BadRequestError({ message: 'Invalid takeout photo metadata' });
    }
    const accepted = await service.submitTakeoutPhoto(
      context.req.valid('param').id,
      context.get('user').id,
      metadata,
      upload?.file,
    );
    return context.json(itemResponse.parse({ accepted }), 202);
  });
  app.openapi(submitManualRoute, async (context) =>
    context.json(
      itemResponse.parse({
        accepted: await service.submitTakeoutManual(
          context.req.valid('param').id,
          context.get('user').id,
          context.req.valid('json'),
        ),
      }),
      202,
    ),
  );
  app.openapi(finalizeRoute, async (context) => {
    const result = await service.finalizeTakeoutImport(
      context.req.valid('param').id,
      context.get('user').id,
      context.req.valid('json').extractionErrors,
    );
    if (!result) {
      throw new NotFoundError({ message: 'Takeout import not found' });
    }
    return context.json(
      statusResponse.parse(await service.getTakeoutImportStatus(context.req.valid('param').id, context.get('user').id)),
      200,
    );
  });
  app.openapi(failItemRoute, async (context) =>
    context.json(
      itemResponse.parse({
        accepted: await service.failTakeoutItem(
          context.req.valid('param').id,
          context.get('user').id,
          context.req.valid('json').itemKey,
          context.req.valid('json').error,
        ),
      }),
      202,
    ),
  );
  app.openapi(cancelRoute, async (context) => {
    if (!(await service.cancelTakeoutImport(context.req.valid('param').id, context.get('user').id))) {
      throw new NotFoundError({ message: 'Takeout import not found' });
    }
    return context.body(null, 204);
  });
  app.openapi(statusRoute, async (context) =>
    context.json(
      statusResponse.parse(await service.getTakeoutImportStatus(context.req.valid('param').id, context.get('user').id)),
      200,
    ),
  );
};

export const registerUploadRoutes = (
  app: OpenAPIHono<ApiEnv>,
  service: UploadRouteService,
  uploads: UploadReader,
): void => {
  registerActivityUploadRoute(app, service, uploads);
  registerTakeoutImportRoutes(app, service, uploads);
};
