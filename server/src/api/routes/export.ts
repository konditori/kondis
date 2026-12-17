import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';

import type { ApiEnv } from 'src/api/auth';
import { fileResponse } from 'src/api/file-response';
import { jsonBodyMiddleware } from 'src/api/validation';
import {
  DataExportCreateSchema,
  DataExportIdParamSchema,
  DataExportListSchema,
  DataExportPartParamSchema,
  DataExportSchema,
} from 'src/dtos/export.dto';
import type { PromiseService } from 'src/effect';
import type { ExportService } from 'src/services/export.service';

export type ExportRouteService = Pick<PromiseService<ExportService>, 'create' | 'list' | 'get' | 'delete' | 'openPart'>;

const exportResponse = DataExportSchema.openapi('DataExportResponseDto');
const exportListResponse = DataExportListSchema.openapi('DataExportListResponseDto');
const createInput = DataExportCreateSchema.openapi('DataExportCreateDto');
const zipContent = { 'application/zip': { schema: { type: 'string' as const, format: 'binary' as const } } };

const createExportRoute = createRoute({
  method: 'post',
  path: '/exports',
  operationId: 'ExportController_create',
  description:
    'Starts writing an export in the background. A takeout holds your own data; a server export, for admins, holds every account and stored file for disaster recovery. Large exports are split into several zips. Poll the export until it is ready, then download each part.',
  middleware: [jsonBodyMiddleware] as const,
  request: { body: { required: true, content: { 'application/json': { schema: createInput } } } },
  responses: {
    202: { description: 'The export was queued', content: { 'application/json': { schema: exportResponse } } },
    403: { description: 'Only admins can export the server' },
    409: { description: 'An export of this kind is already being prepared' },
  },
  summary: 'Start an export',
  tags: ['exports'],
});

const listExportsRoute = createRoute({
  method: 'get',
  path: '/exports',
  operationId: 'ExportController_list',
  responses: {
    200: {
      description: 'Your takeouts and, for admins, every server export, newest first',
      content: { 'application/json': { schema: exportListResponse } },
    },
  },
  summary: 'List exports',
  tags: ['exports'],
});

const getExportRoute = createRoute({
  method: 'get',
  path: '/exports/{id}',
  operationId: 'ExportController_get',
  request: { params: DataExportIdParamSchema },
  responses: {
    200: { description: 'The export and its progress', content: { 'application/json': { schema: exportResponse } } },
    404: { description: 'No such export' },
  },
  summary: 'Get an export',
  tags: ['exports'],
});

const deleteExportRoute = createRoute({
  method: 'delete',
  path: '/exports/{id}',
  operationId: 'ExportController_delete',
  request: { params: DataExportIdParamSchema },
  responses: {
    204: { description: 'The export and its zips are deleted' },
    404: { description: 'No such export' },
  },
  summary: 'Delete an export',
  tags: ['exports'],
});

const downloadPartRoute = createRoute({
  method: 'get',
  path: '/exports/{id}/parts/{index}',
  operationId: 'ExportController_downloadPart',
  description: 'Supports byte ranges, so an interrupted download can resume where it stopped.',
  request: { params: DataExportPartParamSchema },
  responses: {
    200: { description: 'The zip', content: zipContent },
    206: { description: 'The requested byte range of the zip', content: zipContent },
    404: { description: 'No such export or part' },
    409: { description: 'The export is not ready yet' },
    416: { description: 'The requested byte range is not satisfiable' },
  },
  summary: 'Download one zip of an export',
  tags: ['exports'],
});

export const registerExportRoutes = (app: OpenAPIHono<ApiEnv>, exports: ExportRouteService): void => {
  app.openapi(createExportRoute, async (context) => {
    const created = await exports.create(context.get('user'), context.req.valid('json'));
    return context.json(exportResponse.parse(created), 202);
  });
  app.openapi(listExportsRoute, async (context) =>
    context.json(exportListResponse.parse({ exports: await exports.list(context.get('user')) }), 200),
  );
  app.openapi(getExportRoute, async (context) =>
    context.json(exportResponse.parse(await exports.get(context.get('user'), context.req.valid('param').id)), 200),
  );
  app.openapi(deleteExportRoute, async (context) => {
    await exports.delete(context.get('user'), context.req.valid('param').id);
    return context.body(null, 204);
  });
  app.openapi(downloadPartRoute, async (context) => {
    const { id, index } = context.req.valid('param');
    const part = await exports.openPart(context.get('user'), id, index);
    return fileResponse(context.req.raw, { open: () => Promise.resolve(part.file) }, part.name, {
      missingMessage: 'The export has no such part',
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${part.name}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        // RFC 9530 digest of the whole zip, for clients that check downloads.
        'Repr-Digest': `sha-256=:${Buffer.from(part.sha256, 'hex').toString('base64')}:`,
      },
    }) as never;
  });
};
