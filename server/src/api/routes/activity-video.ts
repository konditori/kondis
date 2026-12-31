import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';

import type { ApiEnv } from 'src/api/auth';
import { visibleMedia } from 'src/api/routes/activity-image';
import { readChunk } from 'src/api/routes/upload';
import { jsonBodyMiddleware } from 'src/api/validation';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import {
  ActivityUnfinishedVideoListSchema,
  ActivityVideoCreateSchema,
  ActivityVideoUploadSchema,
  type ActivityVideoUploadDto,
} from 'src/dtos/activity-image.dto';
import type { PromiseService } from 'src/effect';
import type { ActivityVideoService } from 'src/services/activity-video.service';

export type ActivityVideoRouteService = Pick<
  PromiseService<ActivityVideoService>,
  'createUpload' | 'getUpload' | 'listUnfinished' | 'receiveChunk'
>;

const activityParams = z.object({ id: z.string() });
const videoParams = z.object({ activityId: z.string(), videoId: z.string() });
const uploadResponse = ActivityVideoUploadSchema.openapi('ActivityVideoUploadDto_Output');

const createRoute_ = createRoute({
  method: 'post',
  path: '/activities/{id}/videos',
  operationId: 'ActivityVideoController_create',
  middleware: [jsonBodyMiddleware] as const,
  request: {
    params: activityParams,
    body: {
      required: true,
      content: { 'application/json': { schema: ActivityVideoCreateSchema.openapi('ActivityVideoCreateDto') } },
    },
  },
  responses: {
    201: {
      description:
        'The video is waiting for its bytes. Send them with PUT /activities/{activityId}/videos/{videoId}/upload, in chunks of upload.chunkSize bytes.',
      content: { 'application/json': { schema: uploadResponse } },
    },
    400: { description: 'The server does not process videos, or the file name is not that of a video' },
    413: { description: 'The video is larger than capabilities uploads.video.maxBytes' },
  },
  summary: 'Start adding a video to an activity',
  tags: ['activity-images'],
});

const chunkRoute = createRoute({
  method: 'put',
  path: '/activities/{activityId}/videos/{videoId}/upload',
  operationId: 'ActivityVideoController_uploadChunk',
  request: {
    params: videoParams,
    query: z.object({
      offset: z.coerce.number().int().nonnegative().describe('Byte offset of this chunk in the video'),
    }),
    body: {
      required: true,
      content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
    },
  },
  responses: {
    200: {
      description:
        'The chunk is stored, or was already: continue at upload.received. After the last chunk the video is pending and the server converts it.',
      content: { 'application/json': { schema: uploadResponse } },
    },
    400: { description: 'The chunk is not exactly min(chunkSize, size - offset) bytes' },
    409: { description: 'The offset is past upload.received, or the video no longer accepts chunks' },
  },
  summary: 'Send one chunk of a video',
  tags: ['activity-images'],
});

const statusRoute = createRoute({
  method: 'get',
  path: '/activities/{activityId}/videos/{videoId}',
  operationId: 'ActivityVideoController_get',
  request: { params: videoParams },
  responses: {
    200: {
      description: 'How far the video has got: its upload, then its conversion',
      content: { 'application/json': { schema: uploadResponse } },
    },
  },
  summary: 'Get the upload and conversion of one of your videos',
  tags: ['activity-images'],
});

const listRoute = createRoute({
  method: 'get',
  path: '/activities/{id}/videos',
  operationId: 'ActivityVideoController_list',
  request: { params: activityParams },
  responses: {
    200: {
      description: 'The videos that are waiting to be converted, being converted, or could not be converted',
      content: {
        'application/json': {
          schema: ActivityUnfinishedVideoListSchema.openapi('ActivityUnfinishedVideoListDto_Output'),
        },
      },
    },
    404: { description: 'The activity does not exist or is not yours' },
  },
  summary: 'List the videos of one of your activities that are not ready to watch',
  tags: ['activity-images'],
});

const toResponse = (context: Context<ApiEnv>, result: ActivityVideoUploadDto) =>
  uploadResponse.parse({ ...result, video: visibleMedia(context, result.video) });

export const registerActivityVideoRoutes = (app: OpenAPIHono<ApiEnv>, videos: ActivityVideoRouteService): void => {
  app.openapi(createRoute_, async (context) => {
    const result = await videos.createUpload(
      context.req.valid('param').id,
      context.req.valid('json'),
      context.get('user').id,
    );
    return context.json(toResponse(context, result), 201);
  });
  app.openapi(listRoute, async (context) => {
    const unfinished = await videos.listUnfinished(context.req.valid('param').id, context.get('user').id);
    return context.json(
      unfinished.map((item) => ({ ...item, video: visibleMedia(context, item.video) })),
      200,
    );
  });
  app.openapi(chunkRoute, async (context) => {
    const { activityId, videoId } = context.req.valid('param');
    const body = await readChunk(context.req.raw, UPLOAD_LIMITS.videoChunkBytes);
    const result = await videos.receiveChunk(
      activityId,
      videoId,
      context.req.valid('query').offset,
      body,
      context.get('user').id,
    );
    return context.json(toResponse(context, result), 200);
  });
  app.openapi(statusRoute, async (context) => {
    const { activityId, videoId } = context.req.valid('param');
    return context.json(toResponse(context, await videos.getUpload(activityId, videoId, context.get('user').id)), 200);
  });
};
