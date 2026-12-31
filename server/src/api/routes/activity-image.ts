import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { type PromiseService } from 'src/effect';

import { canReadLocation, insufficientScope, type ApiEnv } from 'src/api/auth';
import { fileResponse, type FileReader } from 'src/api/file-response';
import { isRawImageUpload, rawUploadName, readRawUpload } from 'src/api/raw-upload';
import { jsonBodyMiddleware } from 'src/api/validation';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import {
  ActivityImageListSchema,
  ActivityImageSchema,
  ActivityImageUpdateSchema,
  type ActivityImageDto,
} from 'src/dtos/activity-image.dto';
import { UploadKind } from 'src/enum';
import { NotFoundError } from 'src/errors';
import type { ActivityMediaVariant } from 'src/schema/tables/activity-image-file.table';
import type { ActivityImageService } from 'src/services/activity-image.service';
import type { ImageUpload, UploadReader } from 'src/types';
import { MEDIA_VARIANTS } from 'src/utils/activity-media';

export type ActivityImageRouteService = Pick<
  PromiseService<ActivityImageService>,
  'delete' | 'getFile' | 'list' | 'update' | 'upload'
>;

const activityParams = z.object({ id: z.string() });
const imageParams = z.object({ activityId: z.string(), imageId: z.string() });
const fileParams = z.object({ imageId: z.string(), variant: z.string() });
const activityImageResponse = ActivityImageSchema.openapi('ActivityImageDto_Output');
const activityImageListResponse = ActivityImageListSchema.openapi('ActivityImageListDto_Output');
const activityImageUpdateInput = ActivityImageUpdateSchema.openapi('ActivityImageUpdateDto');
const binaryImageContent = {
  'image/*': { schema: { type: 'string' as const, format: 'binary' as const } },
  'video/*': { schema: { type: 'string' as const, format: 'binary' as const } },
};
const uploadQuery = z.object({
  caption: z.string().max(10_000).optional().openapi({ description: 'Caption for a raw image body' }),
  filename: z.string().max(255).optional().openapi({ description: 'File name for a raw image body' }),
});
const rawImageBody = { schema: { type: 'string' as const, format: 'binary' as const } };
const uploadBody = {
  required: true,
  description:
    'The image itself as the request body, with caption and filename in the query. Older clients may still send multipart form data with file and caption fields.',
  content: { 'image/*': rawImageBody, 'application/octet-stream': rawImageBody },
};

const uploadRoute = createRoute({
  method: 'post',
  path: '/activities/{id}/images',
  operationId: 'ActivityImageController_upload',
  request: { params: activityParams, query: uploadQuery, body: uploadBody },
  responses: {
    201: {
      description: 'Image processing was queued',
      content: { 'application/json': { schema: activityImageResponse } },
    },
  },
  summary: 'Upload an image to an activity',
  tags: ['activity-images'],
});

const listRoute = createRoute({
  method: 'get',
  path: '/activities/{id}/images',
  operationId: 'ActivityImageController_list',
  request: { params: activityParams },
  responses: {
    200: {
      description: 'Activity images',
      content: { 'application/json': { schema: activityImageListResponse } },
    },
  },
  summary: 'List ready images attached to an activity',
  tags: ['activity-images'],
});

const updateRoute = createRoute({
  method: 'patch',
  path: '/activities/{activityId}/images/{imageId}',
  operationId: 'ActivityImageController_update',
  middleware: [jsonBodyMiddleware] as const,
  request: {
    params: imageParams,
    body: { required: true, content: { 'application/json': { schema: activityImageUpdateInput } } },
  },
  responses: {
    200: {
      description: 'Updated activity image',
      content: { 'application/json': { schema: activityImageResponse } },
    },
  },
  tags: ['activity-images'],
});

const deleteRoute = createRoute({
  method: 'delete',
  path: '/activities/{activityId}/images/{imageId}',
  operationId: 'ActivityImageController_delete',
  request: { params: imageParams },
  responses: { 204: { description: '' } },
  tags: ['activity-images'],
});

const fileRoute = createRoute({
  method: 'get',
  path: '/activity-images/{imageId}/{variant}',
  operationId: 'ActivityImageController_file',
  request: { params: fileParams },
  responses: {
    200: { description: 'Image variant', content: binaryImageContent },
    206: { description: 'Requested image byte range', content: binaryImageContent },
    304: { description: 'Image variant was not modified' },
    403: { description: 'The credential lacks a scope this variant needs' },
    404: { description: 'Image variant does not exist' },
    416: { description: 'Requested byte range is not satisfiable' },
  },
  summary: 'Read an image or video variant',
  description:
    'Variants are original, preview and thumbnail, and for a video also video: an MP4 that plays everywhere. Byte ranges are supported, so players can seek. An API key or OAuth token also needs location:read for original, which can hold GPS coordinates.',
  tags: ['activity-images'],
});

// A photo or video as this caller may see it: the original still carries the coordinates its camera wrote.
export const visibleMedia = (context: Context<ApiEnv>, media: ActivityImageDto): ActivityImageDto =>
  canReadLocation(context) ? media : { ...media, original: null };

export const registerActivityImageReadRoutes = (
  app: OpenAPIHono<ApiEnv>,
  images: ActivityImageRouteService,
  files: FileReader,
): void => {
  app.openapi(listRoute, async (context) => {
    const result = await images.list(context.req.valid('param').id, context.get('user').id);
    return context.json(activityImageListResponse.parse(result.map((image) => visibleMedia(context, image))), 200);
  });
  app.openapi(fileRoute, async (context) => {
    const { imageId, variant } = context.req.valid('param');
    if (!MEDIA_VARIANTS.includes(variant as ActivityMediaVariant)) {
      throw new NotFoundError({ message: 'Image variant does not exist' });
    }
    const credential = context.get('credential');
    if (credential && variant === 'original' && !canReadLocation(context)) {
      return insufficientScope(context, credential.scopes, ['location:read']) as never;
    }
    const file = await images.getFile(imageId, variant as ActivityMediaVariant, context.get('user').id);
    return fileResponse(context.req.raw, files, file.absolutePath, {
      missingMessage: 'Image variant does not exist',
      headers: {
        'Content-Type': file.mime_type,
        'Content-Disposition': 'inline',
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      },
    }) as never;
  });
};

const readRawImage = async (
  request: Request,
  { caption, filename }: z.output<typeof uploadQuery>,
): Promise<ImageUpload> => ({
  file: await readRawUpload(request, UPLOAD_LIMITS.imageFileBytes, rawUploadName(request, filename)),
  caption,
});

export const registerActivityImageMutationRoutes = (
  app: OpenAPIHono<ApiEnv>,
  images: ActivityImageRouteService,
  uploads: UploadReader,
): void => {
  app.openapi(uploadRoute, async (context) => {
    const upload = isRawImageUpload(context.req.raw)
      ? await readRawImage(context.req.raw, context.req.valid('query'))
      : ((await uploads.read(context.req.raw, context.env, UploadKind.Image)) as ImageUpload | undefined);
    const result = await images.upload(
      context.req.valid('param').id,
      upload?.file,
      upload?.caption,
      context.get('user').id,
    );
    return context.json(activityImageResponse.parse(visibleMedia(context, result)), 201);
  });
  app.openapi(updateRoute, async (context) => {
    const { activityId, imageId } = context.req.valid('param');
    const result = await images.update(activityId, imageId, context.req.valid('json'), context.get('user').id);
    return context.json(activityImageResponse.parse(visibleMedia(context, result)), 200);
  });
  app.openapi(deleteRoute, async (context) => {
    const { activityId, imageId } = context.req.valid('param');
    if (!(await images.delete(activityId, imageId, context.get('user').id))) {
      throw new NotFoundError({ message: 'Image does not exist' });
    }
    return context.body(null, 204);
  });
};

export const registerActivityImageRoutes = (
  app: OpenAPIHono<ApiEnv>,
  images: ActivityImageRouteService,
  uploads: UploadReader,
  files: FileReader,
): void => {
  registerActivityImageReadRoutes(app, images, files);
  registerActivityImageMutationRoutes(app, images, uploads);
};
