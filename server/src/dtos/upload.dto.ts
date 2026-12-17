import { z } from '@hono/zod-openapi';

import { ACTIVITY_TAG_IDS } from 'src/constants';
import { ActivityType } from 'src/enum';

const ActivityTypeSchema = z.enum(ActivityType);
const ActivityTagSchema = z.enum(ACTIVITY_TAG_IDS);

export const FitUploadResponseSchema = z.object({
  byteSize: z.number().int().nonnegative().describe('Uploaded activity file size in bytes'),
  queued: z.literal(true).describe('True when activity processing was submitted to the queue'),
});
export type FitUploadResponseDto = z.output<typeof FitUploadResponseSchema>;

// Multipart text fields send an empty string for "no value", so an empty field counts as absent.
const optionalText = (schema: z.ZodString) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

export const ActivityUploadFieldsSchema = z.object({
  externalId: optionalText(
    z
      .string()
      .max(255)
      .describe('Your own id for this activity, unique per user. Sending it again returns the first upload.'),
  ),
  name: optionalText(z.string().trim().min(1).max(200).describe('Activity name; replaces the one in the file')),
  description: optionalText(z.string().max(10_000).describe('Activity description; replaces the one in the file')),
  sport: z
    .preprocess((value) => (value === '' ? undefined : value), ActivityTypeSchema.optional())
    .describe('Activity type; replaces the one read from the file'),
  source: optionalText(
    z.string().trim().min(1).max(64).describe('Short name of the app that sent the file, such as zluggish'),
  ),
});
export type ActivityUploadFieldsDto = z.output<typeof ActivityUploadFieldsSchema>;

export const ActivityUploadStatusSchema = z
  .enum(['queued', 'processing', 'parsed', 'failed', 'duplicate'])
  .describe(
    'queued: waiting for the server to read the file. processing: the file is stored and being parsed. parsed: the activity was created. failed: the file could not be processed; see error. duplicate: the same file was uploaded before; activityId is that activity.',
  )
  .openapi('ActivityUploadStatus');

export const ActivityUploadSchema = z.object({
  uploadId: z.string().uuid(),
  status: ActivityUploadStatusSchema,
  error: z.string().nullable().describe('Why processing failed, when status is failed'),
  activityId: z
    .string()
    .uuid()
    .nullable()
    .describe('The activity made from this file, or for a duplicate the activity that already had it'),
  externalId: z.string().nullable(),
  source: z.string().nullable(),
  byteSize: z.number().int().nonnegative().describe('Uploaded activity file size in bytes'),
  createdAt: z.string().datetime().describe('When the upload was received, in ISO-8601 format'),
});
export type ActivityUploadDto = z.output<typeof ActivityUploadSchema>;

export const ActivityUploadResponseSchema = ActivityUploadSchema.extend({
  queued: z.boolean().describe('True when this request queued the file; false when it returned an earlier upload'),
});
export type ActivityUploadResponseDto = z.output<typeof ActivityUploadResponseSchema>;

export const ActivityUploadListSchema = z.object({ uploads: z.array(ActivityUploadSchema) });

export const TakeoutActivityMetadataSchema = z.object({
  itemKey: z.string().min(1).max(1024),
  originalName: z.string().min(1).max(512),
  name: z.string().max(200).nullable(),
  description: z.string().max(10_000).nullable(),
  sport: ActivityTypeSchema.optional(),
  tags: z.array(ActivityTagSchema).max(20),
});

const NullableMetricSchema = z.number().finite().nullable();
export const TakeoutPhotoMetadataSchema = z.object({
  itemKey: z.string().min(1).max(1024),
  photoKey: z.string().min(1).max(1024),
  caption: z.string().max(10_000).optional(),
  sortOrder: z.number().int().min(0).max(99),
});
export type TakeoutPhotoMetadataDto = z.output<typeof TakeoutPhotoMetadataSchema>;
export const TakeoutManualItemSchema = z.object({
  itemKey: z.string().min(1).max(1024),
  kind: z.literal('manual'),
  sourceId: z.string().min(1).max(512),
  name: z.string().max(200).nullable(),
  description: z.string().max(10_000).nullable(),
  sport: ActivityTypeSchema,
  tags: z.array(ActivityTagSchema).max(20),
  startedAt: z.string().datetime(),
  elapsedTime: z.number().int().nonnegative(),
  movingTime: z.number().int().nonnegative().nullable(),
  distance: NullableMetricSchema,
  elevationGain: NullableMetricSchema,
  elevationLoss: NullableMetricSchema,
  avgSpeed: NullableMetricSchema,
  maxSpeed: NullableMetricSchema,
  avgHr: NullableMetricSchema,
  maxHr: NullableMetricSchema,
  calories: NullableMetricSchema,
});

export const TakeoutActivityItemSchema = TakeoutActivityMetadataSchema.extend({ kind: z.literal('activity') });
export const TakeoutImportScanSchema = z.object({
  items: z.array(z.discriminatedUnion('kind', [TakeoutActivityItemSchema, TakeoutManualItemSchema])).max(100_000),
});
export type TakeoutImportScanDto = z.output<typeof TakeoutImportScanSchema>;
export type TakeoutActivityMetadataDto = z.output<typeof TakeoutActivityMetadataSchema>;
export type TakeoutManualItemDto = z.output<typeof TakeoutManualItemSchema>;

export const TakeoutArchiveSchema = z
  .object({
    name: z.string().describe('File name of the uploaded .zip'),
    size: z.number().int().positive().describe('Size of the .zip in bytes'),
    received: z.number().int().nonnegative().describe('Bytes received so far: the offset of the next chunk'),
    chunkSize: z.number().int().positive().describe('Size of every chunk but the last, in bytes'),
  })
  .describe('The takeout .zip the client sends in chunks');

export const TakeoutImportStatusSchema = z.object({
  importId: z.string().uuid(),
  status: z
    .enum(['receiving', 'scanning', 'uploading', 'processing', 'completed', 'failed', 'cancelled'])
    .describe(
      'receiving: the client is sending the archive; scanning: the server checks it; uploading: activities are being unpacked; processing: unpacked activities are being imported',
    ),
  archive: TakeoutArchiveSchema.nullable().describe('Null for imports that did not upload an archive'),
  total: z.number().int().nonnegative().nullable().describe('Activities found in the archive; null until scanned'),
  uploaded: z.number().int().nonnegative().describe('Activities unpacked so far'),
  processed: z.number().int().nonnegative().describe('Activities imported, found to be duplicates, or failed'),
  failed: z.number().int().nonnegative(),
  duplicates: z.number().int().nonnegative(),
  error: z.string().nullable(),
  failures: z
    .array(z.object({ itemKey: z.string(), name: z.string().nullable(), error: z.string().nullable() }))
    .describe('Up to 50 failed items, most recent first'),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export const TakeoutImportListSchema = z.object({ imports: z.array(TakeoutImportStatusSchema) });
export const TakeoutArchiveCreateSchema = z.object({
  name: z
    .string()
    .min(5)
    .max(255)
    .regex(/\.zip$/i, 'Choose the .zip file Strava emailed you')
    .describe('File name of the takeout .zip'),
  size: z.number().int().positive().describe('Size of the takeout .zip in bytes'),
});
export type TakeoutArchiveCreateDto = z.output<typeof TakeoutArchiveCreateSchema>;
export type TakeoutImportStatusDto = z.output<typeof TakeoutImportStatusSchema>;
