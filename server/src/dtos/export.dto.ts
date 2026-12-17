import { z } from '@hono/zod-openapi';

import { DataExportScope, DataExportStatus } from 'src/enum';
import { DEFAULT_EXPORT_PART_SIZE, EXPORT_PART_SIZES } from 'src/export/format';

const DataExportScopeSchema = z.enum(DataExportScope).meta({
  id: 'DataExportScope',
  description: 'user: a takeout of your own data. server: every account and file on the server, for admins.',
});
const DataExportStatusSchema = z.enum(DataExportStatus).meta({
  id: 'DataExportStatus',
  description: 'queued and running while it is written, ready to download, failed with an error',
});

export const DataExportCreateSchema = z.object({
  scope: DataExportScopeSchema,
  partSize: z
    .union([z.literal(EXPORT_PART_SIZES[0]), z.literal(EXPORT_PART_SIZES[1]), z.literal(EXPORT_PART_SIZES[2])])
    .optional()
    .describe(
      `The size in bytes at which the export is split into another zip; ${DEFAULT_EXPORT_PART_SIZE} if left out`,
    ),
});

export const DataExportPartSchema = z.object({
  index: z.number().int().positive().describe('1 for the first zip'),
  name: z.string().describe('The file name to save the part as'),
  size: z.number().int().nonnegative().describe('Size of the zip in bytes'),
  sha256: z.string().describe('SHA-256 of the whole zip, to check a download'),
  files: z.number().int().nonnegative().describe('Files in the zip'),
});

export const DataExportProgressSchema = z.object({
  activities: z.number().int().nonnegative().optional(),
  photos: z.number().int().nonnegative().optional(),
  files: z.number().int().nonnegative().optional(),
  tables: z.number().int().nonnegative().optional(),
  rows: z.number().int().nonnegative().optional(),
  bytes: z.number().int().nonnegative().optional(),
  missing: z.number().int().nonnegative().optional().describe('Stored files the export could not find'),
});

export const DataExportSchema = z.object({
  id: z.string().uuid(),
  scope: DataExportScopeSchema,
  status: DataExportStatusSchema,
  partSize: z.number().int().positive(),
  progress: DataExportProgressSchema,
  parts: z.array(DataExportPartSchema).describe('The zips to download, in order; empty until the export is ready'),
  partsWritten: z.number().int().nonnegative().describe('Zips written so far'),
  error: z.string().nullable(),
  createdAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
  expiresAt: z.string().datetime().describe('When the export and its zips are deleted'),
});

export const DataExportListSchema = z.object({ exports: z.array(DataExportSchema) });

export const DataExportIdParamSchema = z.object({ id: z.string().uuid() });
export const DataExportPartParamSchema = z.object({
  id: z.string().uuid(),
  index: z.coerce.number().int().positive(),
});

export type DataExportCreateDto = z.output<typeof DataExportCreateSchema>;
export type DataExportDto = z.output<typeof DataExportSchema>;
