import { randomUUID } from 'node:crypto';
import { open, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { finished, Readable } from 'node:stream';

import { createAdaptorServer } from '@hono/node-server';
import type { Request, RequestHandler, Response } from 'express';
import { Hono } from 'hono';
import multer, { diskStorage, memoryStorage } from 'multer';

import { API_PREFIX, createApiApp, type KondisApiApp } from 'src/api/app';
import type { ApiBindings, ApiEnv } from 'src/api/auth';
import type { FileRange, OpenFile } from 'src/api/file-response';
import type { ApplicationComposition } from 'src/composition.node';
import { ACTIVITY_UPLOAD_FIELDS } from 'src/config/upload-formats';
import { UPLOAD_LIMITS } from 'src/config/upload-limits';
import { UploadKind } from 'src/enum';
import { BadRequestError, isDomainError, PayloadTooLargeError } from 'src/errors';
import { apiResourceUrl } from 'src/mcp/context';
import type { ActivityFileUpload, ImageUpload, TakeoutActivityUpload, UploadReader } from 'src/types';
import type { UploadedFileData } from 'src/types/uploads';
import { requestClientId } from 'src/utils/request-client-id';

const openNodeFile = async (path: string): Promise<OpenFile> => {
  const file = await open(path, 'r');
  try {
    const stats = await file.stat();
    return {
      size: stats.size,
      lastModified: stats.mtime,
      close: () => file.close(),
      stream: (range?: FileRange, signal?: AbortSignal) => {
        const stream = file.createReadStream({
          autoClose: true,
          signal,
          ...(range && { start: range.start, end: range.end }),
        });
        return Readable.toWeb(stream) as unknown as ReadableStream;
      },
    };
  } catch (error) {
    await file.close().catch(() => null);
    throw error;
  }
};

export const nodeFileReader = { open: openNodeFile };

const uploadStorage = diskStorage({
  destination: tmpdir(),
  filename: (_request, _file, callback) => callback(null, `kondis-upload-${randomUUID()}`),
});
const uploadHandlers: Record<UploadKind, RequestHandler> = {
  activity: multer({
    storage: uploadStorage,
    limits: {
      fileSize: UPLOAD_LIMITS.activityFileBytes,
      fieldSize: UPLOAD_LIMITS.activityFieldBytes,
      files: 1,
      fields: ACTIVITY_UPLOAD_FIELDS.length,
      parts: ACTIVITY_UPLOAD_FIELDS.length + 1,
    },
  }).single('file'),
  takeoutActivity: multer({
    storage: uploadStorage,
    limits: {
      fileSize: UPLOAD_LIMITS.activityFileBytes,
      fieldSize: 16 * 1024,
      files: 1,
      fields: 2,
      parts: 4,
    },
  }).single('file'),
  takeoutPhoto: multer({
    storage: memoryStorage(),
    limits: { fileSize: UPLOAD_LIMITS.imageFileBytes, files: 1, fields: 1, fieldSize: 16 * 1024, parts: 3 },
  }).single('file'),
  avatar: multer({
    storage: memoryStorage(),
    limits: { fileSize: UPLOAD_LIMITS.avatarFileBytes, files: 1, fields: 0, parts: 2 },
  }).single('file'),
  image: multer({
    storage: memoryStorage(),
    limits: { fileSize: UPLOAD_LIMITS.imageFileBytes, files: 1, fields: 1 },
  }).single('file'),
};

const asUploadException = (error: unknown): unknown => {
  if (!error || isDomainError(error)) {
    return error;
  }
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return new PayloadTooLargeError({ message: error.message });
    }
    return new BadRequestError({ message: error.field ? `${error.message} - ${error.field}` : error.message });
  }
  if (
    error instanceof Error &&
    (error.message.startsWith('Multipart:') ||
      ['Malformed part header', 'Unexpected end of form', 'Unexpected end of file'].includes(error.message))
  ) {
    const message = error.message.startsWith('Multipart:') ? error.message : `Multipart: ${error.message}`;
    return new BadRequestError({ message });
  }
  return error;
};

const activityFields = (body: unknown): ActivityFileUpload['fields'] => {
  const fields: ActivityFileUpload['fields'] = {};
  const values = (body ?? {}) as Record<string, unknown>;
  for (const name of ACTIVITY_UPLOAD_FIELDS) {
    const value = values[name];
    if (value === undefined) {
      continue;
    }
    if (typeof value !== 'string') {
      throw new BadRequestError({ message: `Send the ${name} field once, as text` });
    }
    fields[name] = value;
  }
  return fields;
};

function readNodeUpload(
  _request: globalThis.Request,
  platform: ApiBindings | undefined,
  kind: UploadKind,
): Promise<ActivityFileUpload | ImageUpload | TakeoutActivityUpload | UploadedFileData | undefined> {
  const incoming = platform?.incoming as Request | undefined;
  const outgoing = platform?.outgoing as Response | undefined;
  if (!incoming || !outgoing) {
    return Promise.reject(new Error('The Node upload adapter is unavailable'));
  }
  return new Promise((resolve, reject) => {
    uploadHandlers[kind](incoming, outgoing, (error?: unknown) => {
      if (error) {
        reject(asUploadException(error));
        return;
      }
      const caption = typeof incoming.body?.caption === 'string' ? incoming.body.caption : undefined;
      const metadata = typeof incoming.body?.metadata === 'string' ? incoming.body.metadata : undefined;
      const temporaryPath = incoming.file?.path;
      if (temporaryPath) {
        // Services move accepted files into storage before responding; remove whatever is left once the response ends.
        finished(outgoing, () => {
          void rm(temporaryPath, { force: true }).catch(() => null);
        });
      }
      if (kind === UploadKind.Activity) {
        try {
          const fields = activityFields(incoming.body);
          const file = incoming.file && {
            originalname: incoming.file.originalname,
            size: incoming.file.size,
            path: incoming.file.path,
          };
          resolve({ file, fields } satisfies ActivityFileUpload);
        } catch (fieldError) {
          reject(fieldError);
        }
        return;
      }
      if (!incoming.file) {
        resolve(
          kind === UploadKind.Image
            ? { file: undefined, caption }
            : kind === UploadKind.TakeoutActivity || kind === UploadKind.TakeoutPhoto
              ? { file: undefined, metadata }
              : undefined,
        );
        return;
      }
      const { buffer, originalname, path, size } = incoming.file;
      if (kind === UploadKind.Image) {
        resolve({ file: { originalname, size, buffer }, caption });
        return;
      }
      resolve(
        kind === UploadKind.Avatar
          ? { originalname, size, buffer }
          : kind === UploadKind.TakeoutActivity || kind === UploadKind.TakeoutPhoto
            ? ({
                file: kind === UploadKind.TakeoutPhoto ? { originalname, size, buffer } : { originalname, size, path },
                metadata,
              } satisfies TakeoutActivityUpload)
            : { originalname, size, path },
      );
    });
  });
}

export const nodeUploadReader: UploadReader = { read: readNodeUpload };

type NodeApiDependencies = Pick<
  ApplicationComposition,
  | 'activityService'
  | 'activityImageService'
  | 'apiKeyService'
  | 'authService'
  | 'authCredentialRepository'
  | 'configRepository'
  | 'jobService'
  | 'liveActivityService'
  | 'rateLimitingRepository'
  | 'serverService'
  | 'socialService'
  | 'strengthService'
  | 'uploadService'
  | 'userRepository'
  | 'userService'
>;

export const createNodeApiApp = (dependencies: NodeApiDependencies): KondisApiApp =>
  createApiApp({
    activities: dependencies.activityService,
    activityImages: dependencies.activityImageService,
    auth: dependencies.authService,
    config: dependencies.configRepository,
    credentials: {
      keys: dependencies.apiKeyService,
      users: dependencies.userRepository,
      rateLimiting: dependencies.rateLimitingRepository,
      audience: apiResourceUrl(dependencies.configRepository.mcpPublicUrl),
      clientAddress: (context) =>
        requestClientId(
          context,
          dependencies.configRepository.trustProxyHeaders,
          dependencies.configRepository.webProxySecret,
        ),
    },
    files: nodeFileReader,
    jobs: dependencies.jobService,
    liveActivities: dependencies.liveActivityService,
    server: dependencies.serverService,
    sessions: dependencies.authCredentialRepository,
    social: dependencies.socialService,
    strength: dependencies.strengthService,
    uploads: nodeUploadReader,
    uploadService: dependencies.uploadService,
    userService: dependencies.userService,
    users: dependencies.userRepository,
  });

export const createNodeServer = (
  apiApp: KondisApiApp,
  mcpApp?: ReturnType<typeof import('src/mcp/app').createMcpApp>,
): Server => {
  const runtimeApp = new Hono<ApiEnv>({ strict: false });
  runtimeApp.route(API_PREFIX, apiApp);
  if (mcpApp) {
    runtimeApp.route('/', mcpApp);
  }
  return createAdaptorServer({ fetch: runtimeApp.fetch, overrideGlobalObjects: false }) as Server;
};
