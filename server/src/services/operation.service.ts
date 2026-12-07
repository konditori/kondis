import { Effect } from 'effect';
import { ACTIVITY_TAG_IDS } from 'src/constants';
import { STORAGE_PATH_METHODS, type StoragePathMethod, type StorageRepository } from 'src/contracts/storage.repository';
import { inTransaction, type TransactionRepository } from 'src/contracts/transaction.repository';
import { effectRepository, fromPromise, type EffectRepository } from 'src/effect';
import { ActivityType } from 'src/enum';
import { BadRequestError, ConflictError, NotFoundError, type AppError } from 'src/errors';
import { ensureScope, hash, type Principal, type Scope } from 'src/mcp/context';
import type { McpOperationRepository, McpOperationResult } from 'src/repositories/mcp-operation.repository';
import type { ActivityUploadService } from 'src/services/activity-upload.service';
import type { ActivityService } from 'src/services/activity.service';
import type { KondisTransaction } from 'src/types';
import { z } from 'zod';

const idempotencyKey = z.string().min(1).max(100);
const tags = z.array(z.enum(ACTIVITY_TAG_IDS)).max(20);
export const ManualActivitySchema = z.object({
  idempotencyKey,
  name: z.string().trim().min(1).max(200),
  description: z.string().max(10_000).default(''),
  sport: z.enum(ActivityType),
  startedAt: z.string().datetime({ offset: true }),
  elapsedTime: z
    .number()
    .int()
    .positive()
    .max(31 * 86_400),
  distance: z.number().nonnegative().max(100_000_000).nullable().default(null),
  tags: tags.default([]),
});
export const UpdateActivitySchema = z
  .object({
    id: z.string().uuid(),
    revision: z.number().int().positive(),
    idempotencyKey,
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(10_000).optional(),
    sport: z.enum(ActivityType).optional(),
    tags: tags.optional(),
  })
  .refine(
    (v) => v.name !== undefined || v.description !== undefined || v.sport !== undefined || v.tags !== undefined,
    'Provide at least one field to update',
  );
export class OperationService {
  private readonly operations: EffectRepository<McpOperationRepository>;
  private readonly storage?: EffectRepository<StorageRepository, StoragePathMethod>;

  constructor(
    operations: McpOperationRepository,
    private readonly transactions: TransactionRepository,
    private readonly activities: ActivityService,
    private readonly activityUploads: ActivityUploadService,
    storage?: StorageRepository,
  ) {
    this.operations = effectRepository(operations);
    this.storage = storage && effectRepository(storage, { sync: STORAGE_PATH_METHODS });
  }

  private perform(
    principal: Principal,
    kind: string,
    key: string,
    input: unknown,
    execute: (trx: KondisTransaction) => Effect.Effect<McpOperationResult, AppError>,
  ) {
    return Effect.gen(this, function* () {
      const inputHash = yield* fromPromise(() => hash(JSON.stringify(input)));
      return yield* inTransaction(this.transactions, (transaction) =>
        Effect.gen(this, function* () {
          yield* this.operations.configureTransaction(transaction);
          // Serialize mutations for this owner, including concurrent retries on different connections.
          yield* this.operations.lockOwner(principal.userId, transaction);
          const previous = yield* this.operations.findByKey(principal.userId, kind, key, transaction);
          if (previous) {
            if (previous.input_hash !== inputHash) {
              return yield* Effect.fail(
                new ConflictError({ message: 'Idempotency key already used with different input' }),
              );
            }
            return { operationId: previous.id, ...previous.result, replayed: true };
          }
          const result = yield* execute(transaction);
          const operationId = yield* this.operations.record(
            {
              userId: principal.userId,
              credentialId: principal.credentialId,
              kind,
              key,
              inputHash,
              result,
            },
            transaction,
          );
          return { operationId, ...result, replayed: false };
        }),
      );
    });
  }

  create(principal: Principal, input: z.infer<typeof ManualActivitySchema>) {
    return Effect.gen(this, function* () {
      yield* ensureScope(principal, 'activities:write');
      const v = ManualActivitySchema.parse(input);
      return yield* this.perform(principal, 'create_manual_activity', v.idempotencyKey, v, (trx) =>
        Effect.gen(this, function* () {
          const activityId = yield* this.activities.createDirectActivityInTransaction(
            principal.userId,
            {
              name: v.name,
              description: v.description,
              sport: v.sport,
              tags: v.tags,
              startedAt: v.startedAt,
              timezoneOffsetMinutes: null,
              metrics: {
                elapsedTime: v.elapsedTime,
                movingTime: null,
                distance: v.distance,
                elevationGain: null,
                elevationLoss: null,
                avgSpeed: v.distance === null ? null : v.distance / v.elapsedTime,
                maxSpeed: null,
                avgHr: null,
                maxHr: null,
                avgCadence: null,
                maxCadence: null,
                avgPower: null,
                maxPower: null,
                normalizedPower: null,
                calories: null,
              },
              streams: [],
              laps: [],
            },
            trx,
            { originalName: 'Manual activity', checksumPrefix: 'manual' },
          );
          return { activityId, status: 'completed' };
        }),
      );
    });
  }

  update(principal: Principal, input: z.infer<typeof UpdateActivitySchema>) {
    return Effect.gen(this, function* () {
      yield* ensureScope(principal, 'activities:write');
      const v = UpdateActivitySchema.parse(input);
      return yield* this.perform(principal, 'update_activity', v.idempotencyKey, v, (trx) =>
        Effect.gen(this, function* () {
          const updated = yield* this.activities.updateByIdInTransaction(
            v.id,
            principal.userId,
            {
              expectedRevision: v.revision,
              name: v.name,
              description: v.description,
              sport: v.sport,
              tags: v.tags,
            },
            trx,
          );
          if (!updated) {
            return yield* Effect.fail(new NotFoundError({ message: 'Activity does not exist' }));
          }
          return { activityId: v.id, revision: updated.revision, status: 'completed' };
        }),
      );
    });
  }

  stage(principal: Principal, name: string, bytes: Uint8Array) {
    return Effect.gen(this, function* () {
      yield* ensureScope(principal, 'activities:import');
      const storage = this.storage;
      if (!storage) {
        return yield* Effect.fail(new BadRequestError({ message: 'Storage is unavailable' }));
      }
      const extension = /\.(fit|gpx|tcx)$/i.exec(name)?.[0].toLowerCase();
      if (!extension || name.length > 200 || bytes.length === 0 || bytes.length > 20 * 1024 * 1024) {
        return yield* Effect.fail(new BadRequestError({ message: 'Upload a FIT, GPX or TCX file of at most 20 MiB' }));
      }
      const id = crypto.randomUUID();
      const digest = yield* fromPromise(() => crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
      const checksum = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
      const path = storage.buildTemporaryPath(extension);
      const expiresAt = yield* Effect.uninterruptible(
        Effect.gen(this, function* () {
          yield* storage.write(path, Buffer.from(bytes));
          const expiresAt = new Date(Date.now() + 3_600_000);
          yield* this.operations
            .createStagedUpload({
              id,
              userId: principal.userId,
              checksum,
              originalName: name,
              storagePath: path,
              byteSize: bytes.length,
              expiresAt,
            })
            .pipe(Effect.onError(() => Effect.ignore(storage.delete(path))));
          return expiresAt;
        }),
      );
      return { uploadId: id, expiresAt: expiresAt.toISOString() };
    });
  }

  startImport(principal: Principal, input: { uploadId: string; idempotencyKey: string }) {
    return Effect.gen(this, function* () {
      yield* ensureScope(principal, 'activities:import');
      return yield* this.perform(principal, 'start_activity_import', input.idempotencyKey, input, (trx) =>
        Effect.gen(this, function* () {
          const staged = yield* this.operations.findStagedUpload(input.uploadId, principal.userId, trx);
          if (!staged) {
            return yield* Effect.fail(new NotFoundError({ message: 'Upload does not exist or has expired' }));
          }
          if (staged.consumed_at) {
            return yield* Effect.fail(
              new ConflictError({ message: 'Upload already consumed; reuse the original idempotency key' }),
            );
          }
          yield* this.operations.consumeStagedUpload(staged.id, trx);
          // Insert the durable upload and parser job together. Existing parser owns status transitions.
          const existing = yield* this.activityUploads.findExisting(principal.userId, staged.checksum, trx);
          let uploadId = existing?.id;
          if (!existing) {
            const storage = this.storage;
            if (!storage) {
              return yield* Effect.fail(new BadRequestError({ message: 'Storage is unavailable' }));
            }
            const extension = /\.(fit|gpx|tcx)$/i.exec(staged.original_name)![0].toLowerCase();
            const permanentPath = storage.buildPath(principal.userId, staged.checksum, extension);
            yield* storage.copy(staged.storage_path, permanentPath);
            const registration = yield* this.activityUploads.registerInTransaction(
              {
                id: crypto.randomUUID(),
                user_id: principal.userId,
                checksum: staged.checksum,
                original_name: staged.original_name,
                byte_size: staged.byte_size,
                storage_path: permanentPath,
              },
              trx,
            );
            uploadId = registration.upload.id;
          }
          return { uploadId: uploadId!, status: 'queued' };
        }),
      );
    });
  }

  scopeFor(principal: Principal, id: string): Effect.Effect<Scope | undefined, AppError> {
    return Effect.gen(this, function* () {
      const operation = yield* this.operations.findKind(id, principal.userId);
      if (!operation) {
        return;
      }
      return operation.kind === 'start_activity_import' ? 'activities:import' : 'activities:write';
    });
  }

  get(principal: Principal, id: string) {
    return Effect.gen(this, function* () {
      const operation = yield* this.operations.find(id, principal.userId);
      if (!operation) {
        return yield* Effect.fail(new NotFoundError({ message: 'Operation does not exist' }));
      }
      yield* ensureScope(
        principal,
        operation.kind === 'start_activity_import' ? 'activities:import' : 'activities:write',
      );
      const uploadId = operation.result.uploadId;
      if (!uploadId) {
        return { operationId: id, ...operation.result };
      }
      const upload = yield* this.operations.findUploadStatus(uploadId, principal.userId);
      const activityIds = yield* this.operations.listActivityIds(uploadId, principal.userId);
      return {
        operationId: id,
        status: upload?.status === 'parsed' ? 'completed' : upload?.status === 'failed' ? 'failed' : 'processing',
        activityIds,
        error: upload?.status === 'failed' ? 'The activity file could not be processed' : null,
      };
    });
  }
}
