import { z } from '@hono/zod-openapi';

export const ActivityImageSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(['image', 'video']).describe('A photo or a video. Servers before videos leave it out: a photo.'),
  caption: z.string().nullable(),
  sortOrder: z.number().int().nonnegative(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  durationMs: z.number().int().nonnegative().nullable().describe("A video's length in milliseconds"),
  status: z.enum(['uploading', 'pending', 'processing', 'ready', 'failed']),
  progress: z
    .number()
    .min(0)
    .max(1)
    .nullable()
    .describe('How much of a video is converted, from 0 to 1, while its status is processing'),
  error: z.string().nullable().describe('Why a video could not be converted'),
  thumbnail: z.string().nullable(),
  preview: z.string().nullable(),
  original: z
    .string()
    .nullable()
    .describe('The file as it was uploaded. Null for an API key or OAuth token without the location:read scope'),
  video: z
    .string()
    .nullable()
    .describe('An MP4 (H.264 and AAC) of a video that plays in every browser and phone, with byte ranges'),
});

export const ActivityImageUpdateSchema = z
  .object({
    caption: z.string().trim().max(10_000).nullable().optional(),
    sortOrder: z.number().int().min(0).optional(),
  })
  .refine((value) => Object.keys(value).length > 0, { message: 'At least one field is required' });

export const ActivityImageListSchema = z.array(ActivityImageSchema);

export const ActivityVideoCreateSchema = z.object({
  filename: z.string().trim().min(1).max(255).describe('The name of the video file, with its extension'),
  size: z.number().int().positive().describe('The size of the video file in bytes'),
  caption: z.string().trim().max(10_000).nullable().optional(),
});

export const ActivityVideoUploadSchema = z.object({
  video: ActivityImageSchema,
  upload: z.object({
    size: z.number().int().positive(),
    received: z.number().int().nonnegative().describe('Bytes stored so far: send the next chunk from here'),
    chunkSize: z.number().int().positive().describe('The size of every chunk but the last'),
  }),
});

export const ActivityUnfinishedVideoSchema = ActivityVideoUploadSchema.extend({
  filename: z.string().describe('The name of the video file, as it was uploaded'),
});

export const ActivityUnfinishedVideoListSchema = z.array(ActivityUnfinishedVideoSchema);

export type ActivityImageDto = z.output<typeof ActivityImageSchema>;
export type ActivityImageListDto = z.output<typeof ActivityImageListSchema>;
export type ActivityImageUpdateDto = z.output<typeof ActivityImageUpdateSchema>;
export type ActivityVideoCreateDto = z.output<typeof ActivityVideoCreateSchema>;
export type ActivityVideoUploadDto = z.output<typeof ActivityVideoUploadSchema>;
export type ActivityUnfinishedVideoDto = z.output<typeof ActivityUnfinishedVideoSchema>;
