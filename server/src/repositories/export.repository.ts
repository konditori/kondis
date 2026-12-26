import { sql } from 'kysely';

import type { DataExport, NewDataExport } from 'src/db/schema';
import { DataExportScope, DataExportStatus } from 'src/enum';
import type { ExportCursor, ExportPart, ExportProgress } from 'src/export/types';
import type { KondisDatabase, KondisExecutor } from 'src/types';

/**
Pass objects and arrays to jsonb columns as text; node-postgres would turn an array into a Postgres array.
*/
const jsonb = (value: unknown) => sql<never>`${JSON.stringify(value)}::jsonb`;

// Rows read at a time for a server export. A row with a track or a stream can be megabytes of text.
const ROW_PAGE = 2000;
const WIDE_ROW_PAGE = 50;

// Arrays, whose type names start with an underscore, and the other types of unlimited size that hold more than text.
const isWideType = (type: string): boolean => type.startsWith('_') || ['geography', 'geometry', 'jsonb'].includes(type);

const UNFINISHED = [DataExportStatus.Queued, DataExportStatus.Running];

export type ExportActivityKey = { startedAt: string; id: string };

/**
Rows behind takeouts and server exports: the export records themselves, and the reads that gather one user's
data. Reads take an executor so a pass can run them inside one snapshot.
*/
export class ExportRepository {
  constructor(private readonly db: KondisDatabase) {}

  // --- Export records ---

  // Undefined when the person already has an unfinished export of this scope.
  async create(row: NewDataExport): Promise<DataExport | undefined> {
    return this.db
      .insertInto('data_export')
      .values(row)
      .onConflict((conflict) => conflict.columns(['user_id', 'scope']).where('status', 'in', UNFINISHED).doNothing())
      .returningAll()
      .executeTakeFirst();
  }

  get(id: string): Promise<DataExport | undefined> {
    return this.db.selectFrom('data_export').selectAll().where('id', '=', id).executeTakeFirst();
  }

  // A person's own takeouts, and for admins every server export, newest first.
  list(userId: string, includeServer: boolean): Promise<DataExport[]> {
    return this.db
      .selectFrom('data_export')
      .selectAll()
      .where((eb) =>
        includeServer
          ? eb.or([
              eb.and([eb('user_id', '=', userId), eb('scope', '=', DataExportScope.User)]),
              eb('scope', '=', DataExportScope.Server),
            ])
          : eb.and([eb('user_id', '=', userId), eb('scope', '=', DataExportScope.User)]),
      )
      .orderBy('created_at', 'desc')
      .limit(50)
      .execute();
  }

  async markRunning(id: string): Promise<DataExport | undefined> {
    return this.db
      .updateTable('data_export')
      .set({ status: DataExportStatus.Running })
      .where('id', '=', id)
      .where('status', 'in', UNFINISHED)
      .returningAll()
      .executeTakeFirst();
  }

  /**
  Appends finished parts and moves the cursor in one statement, so the parts listed always match where the next
  pass resumes. Returns false, recording nothing, when another attempt has recorded one of these parts first, or
  the export is finished or gone.
  */
  async commitParts(id: string, parts: ExportPart[], cursor: ExportCursor, progress: ExportProgress): Promise<boolean> {
    if (parts.length === 0) {
      return true;
    }
    const first = Math.min(...parts.map((part) => part.index));
    const result = await this.db
      .updateTable('data_export')
      .set({
        parts: sql<never>`parts || ${jsonb(parts)}`,
        cursor: jsonb(cursor),
        progress: jsonb(progress),
      })
      .where('id', '=', id)
      .where('status', '=', DataExportStatus.Running)
      .where(sql<number>`jsonb_array_length(parts)`, '=', first - 1)
      .executeTakeFirst();
    return result.numUpdatedRows > 0n;
  }

  async setProgress(id: string, progress: ExportProgress): Promise<void> {
    await this.db
      .updateTable('data_export')
      .set({ progress: jsonb(progress) })
      .where('id', '=', id)
      .execute();
  }

  // Only a running export: one that was marked failed or deleted meanwhile stays that way.
  async complete(id: string, expiresAt: Date): Promise<void> {
    await this.db
      .updateTable('data_export')
      .set({
        status: DataExportStatus.Ready,
        completed_at: new Date(),
        expires_at: expiresAt,
        cursor: jsonb({ section: 'done' }),
      })
      .where('id', '=', id)
      .where('status', '=', DataExportStatus.Running)
      .execute();
  }

  async fail(id: string, error: string): Promise<void> {
    await this.db
      .updateTable('data_export')
      .set({ status: DataExportStatus.Failed, error: error.slice(0, 2000) })
      .where('id', '=', id)
      .where('status', 'in', UNFINISHED)
      .execute();
  }

  async delete(id: string): Promise<void> {
    await this.db.deleteFrom('data_export').where('id', '=', id).execute();
  }

  // Exports past their expiry, and unfinished ones nothing has moved for a day, whose job must have been lost.
  listExpired(now: Date, staleBefore: Date): Promise<DataExport[]> {
    return this.db
      .selectFrom('data_export')
      .selectAll()
      .where((eb) =>
        eb.or([
          eb('expires_at', '<=', now),
          eb.and([eb('status', 'in', UNFINISHED), eb('updated_at', '<', staleBefore)]),
        ]),
      )
      .limit(100)
      .execute();
  }

  // --- One user's data ---

  getUser(userId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('user')
      .select([
        'id',
        'email',
        'first_name',
        'last_name',
        'role',
        'unit_system',
        'avatar_path',
        'avatar_mime_type',
        'created_at',
        'updated_at',
      ])
      .where('id', '=', userId)
      .executeTakeFirst();
  }

  getMcpPreference(userId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('mcp_preference')
      .select(['timezone', 'units'])
      .where('user_id', '=', userId)
      .executeTakeFirst();
  }

  // Every activity's summary row, oldest first, with its metrics, its original file and where it took place.
  listActivitySummaries(userId: string, createdBefore: Date, executor: KondisExecutor = this.db) {
    return this.activitySummaryQuery(executor)
      .where('activity.user_id', '=', userId)
      .where('activity.created_at', '<=', createdBefore)
      .orderBy('activity.started_at')
      .orderBy('activity.id')
      .execute();
  }

  // The next page of activities after `after`, in the order listActivitySummaries returns them.
  listActivityPage(
    userId: string,
    createdBefore: Date,
    after: ExportActivityKey | undefined,
    limit: number,
    executor: KondisExecutor = this.db,
  ) {
    let query = this.activitySummaryQuery(executor)
      .where('activity.user_id', '=', userId)
      .where('activity.created_at', '<=', createdBefore);
    if (after) {
      query = query.where((eb) =>
        eb.or([
          eb('activity.started_at', '>', new Date(after.startedAt)),
          eb.and([eb('activity.started_at', '=', new Date(after.startedAt)), eb('activity.id', '>', after.id)]),
        ]),
      );
    }
    return query.orderBy('activity.started_at').orderBy('activity.id').limit(limit).execute();
  }

  private activitySummaryQuery(executor: KondisExecutor) {
    return executor
      .selectFrom('activity')
      .leftJoin('activity_metric', 'activity_metric.activity_id', 'activity.id')
      .leftJoin('upload', 'upload.id', 'activity.upload_id')
      .leftJoin('strength_workout', 'strength_workout.activity_id', 'activity.id')
      .select([
        'activity.id',
        'strength_workout.id as strength_workout_id',
        'activity.sport',
        'activity.name',
        'activity.description',
        'activity.tags',
        'activity.started_at',
        'activity.timezone_offset_minutes',
        'activity.map_type',
        'activity.exclude_from_rankings',
        'activity.created_at',
        'activity.updated_at',
        sql<number | null>`ST_Y(activity.location::geometry)`.as('latitude'),
        sql<number | null>`ST_X(activity.location::geometry)`.as('longitude'),
        'activity_metric.elapsed_time',
        'activity_metric.moving_time',
        'activity_metric.distance',
        'activity_metric.elevation_gain',
        'activity_metric.elevation_loss',
        'activity_metric.avg_speed',
        'activity_metric.max_speed',
        'activity_metric.avg_hr',
        'activity_metric.max_hr',
        'activity_metric.avg_cadence',
        'activity_metric.max_cadence',
        'activity_metric.avg_power',
        'activity_metric.max_power',
        'activity_metric.normalized_power',
        'activity_metric.calories',
        'upload.original_name as upload_original_name',
        'upload.storage_path as upload_storage_path',
        'upload.byte_size as upload_byte_size',
        'upload.checksum as upload_checksum',
        'upload.source as upload_source',
      ]);
  }

  listLaps(activityIds: string[], executor: KondisExecutor = this.db) {
    if (activityIds.length === 0) {
      return Promise.resolve([]);
    }
    return executor
      .selectFrom('lap')
      .select([
        'activity_id',
        'lap_index',
        'started_at',
        'elapsed_time',
        'moving_time',
        'distance',
        'avg_hr',
        'max_hr',
        'avg_power',
        'avg_speed_mps',
      ])
      .where('activity_id', 'in', activityIds)
      .orderBy('activity_id')
      .orderBy('lap_index')
      .execute();
  }

  listStreams(activityIds: string[], executor: KondisExecutor = this.db) {
    if (activityIds.length === 0) {
      return Promise.resolve([]);
    }
    return executor
      .selectFrom('activity_stream')
      .select(['activity_id', 'type', 'data'])
      .where('activity_id', 'in', activityIds)
      .execute();
  }

  listBestEfforts(activityIds: string[], executor: KondisExecutor = this.db) {
    if (activityIds.length === 0) {
      return Promise.resolve([]);
    }
    return executor
      .selectFrom('activity_best_effort')
      .select([
        'activity_id',
        'type',
        'distance',
        'elapsed_time',
        'start_time',
        'end_time',
        'value',
        'value_kind',
        'avg_hr',
        'elevation_change',
      ])
      .where('activity_id', 'in', activityIds)
      .orderBy('activity_id')
      .orderBy('distance')
      .execute();
  }

  // Photos and videos with the stored file of each one's original. Videos are exported once they are converted.
  listPhotos(activityIds: string[], executor: KondisExecutor = this.db) {
    if (activityIds.length === 0) {
      return Promise.resolve([]);
    }
    return executor
      .selectFrom('activity_image')
      .innerJoin('activity_image_file', (join) =>
        join
          .onRef('activity_image_file.image_id', '=', 'activity_image.id')
          .on('activity_image_file.variant', '=', 'original'),
      )
      .select([
        'activity_image.id',
        'activity_image.activity_id',
        'activity_image.kind',
        'activity_image.duration_ms',
        'activity_image.original_name',
        'activity_image.caption',
        'activity_image.sort_order',
        'activity_image.checksum',
        'activity_image.created_at',
        'activity_image_file.storage_path',
        'activity_image_file.mime_type',
        'activity_image_file.byte_size',
        'activity_image_file.width',
        'activity_image_file.height',
      ])
      .where('activity_image.activity_id', 'in', activityIds)
      .where((eb) => eb.or([eb('activity_image.kind', '=', 'image'), eb('activity_image.status', '=', 'ready')]))
      .orderBy('activity_image.activity_id')
      .orderBy('activity_image.sort_order')
      .orderBy('activity_image.id')
      .execute();
  }

  // Comments on these activities, by anyone, with the names their authors have now.
  listCommentsOn(activityIds: string[], executor: KondisExecutor = this.db) {
    if (activityIds.length === 0) {
      return Promise.resolve([]);
    }
    return executor
      .selectFrom('activity_comment')
      .innerJoin('user', 'user.id', 'activity_comment.user_id')
      .select([
        'activity_comment.id',
        'activity_comment.activity_id',
        'activity_comment.user_id',
        'activity_comment.body',
        'activity_comment.created_at',
        'activity_comment.updated_at',
        'user.first_name',
        'user.last_name',
      ])
      .where('activity_comment.activity_id', 'in', activityIds)
      .orderBy('activity_comment.created_at')
      .execute();
  }

  listLikesOn(activityIds: string[], executor: KondisExecutor = this.db) {
    if (activityIds.length === 0) {
      return Promise.resolve([]);
    }
    return executor
      .selectFrom('activity_like')
      .innerJoin('user', 'user.id', 'activity_like.user_id')
      .select([
        'activity_like.activity_id',
        'activity_like.user_id',
        'activity_like.created_at',
        'user.first_name',
        'user.last_name',
      ])
      .where('activity_like.activity_id', 'in', activityIds)
      .orderBy('activity_like.created_at')
      .execute();
  }

  // Comments this person wrote, on anyone's activity.
  listCommentsBy(userId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('activity_comment')
      .innerJoin('activity', 'activity.id', 'activity_comment.activity_id')
      .innerJoin('user as owner', 'owner.id', 'activity.user_id')
      .select([
        'activity_comment.id',
        'activity_comment.activity_id',
        'activity_comment.body',
        'activity_comment.created_at',
        'activity_comment.updated_at',
        'activity.name as activity_name',
        'activity.started_at as activity_started_at',
        'owner.id as owner_id',
        'owner.first_name as owner_first_name',
        'owner.last_name as owner_last_name',
      ])
      .where('activity_comment.user_id', '=', userId)
      .orderBy('activity_comment.created_at')
      .execute();
  }

  listLikesBy(userId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('activity_like')
      .innerJoin('activity', 'activity.id', 'activity_like.activity_id')
      .innerJoin('user as owner', 'owner.id', 'activity.user_id')
      .select([
        'activity_like.activity_id',
        'activity_like.created_at',
        'activity.name as activity_name',
        'activity.started_at as activity_started_at',
        'owner.id as owner_id',
        'owner.first_name as owner_first_name',
        'owner.last_name as owner_last_name',
      ])
      .where('activity_like.user_id', '=', userId)
      .orderBy('activity_like.created_at')
      .execute();
  }

  // The people this person follows, the people following them, and the people they block.
  async listConnections(userId: string, executor: KondisExecutor = this.db) {
    const person = ['user.id', 'user.first_name', 'user.last_name'] as const;
    const [following, followers, blocked] = await Promise.all([
      executor
        .selectFrom('user_follow')
        .innerJoin('user', 'user.id', 'user_follow.followee_id')
        .select([...person, 'user_follow.created_at'])
        .where('user_follow.follower_id', '=', userId)
        .orderBy('user_follow.created_at')
        .execute(),
      executor
        .selectFrom('user_follow')
        .innerJoin('user', 'user.id', 'user_follow.follower_id')
        .select([...person, 'user_follow.created_at'])
        .where('user_follow.followee_id', '=', userId)
        .orderBy('user_follow.created_at')
        .execute(),
      executor
        .selectFrom('user_block')
        .innerJoin('user', 'user.id', 'user_block.blocked_id')
        .select([...person, 'user_block.created_at'])
        .where('user_block.blocker_id', '=', userId)
        .orderBy('user_block.created_at')
        .execute(),
    ]);
    return { following, followers, blocked };
  }

  listWorkouts(userId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('strength_workout')
      .selectAll()
      .where('user_id', '=', userId)
      .orderBy('started_at')
      .orderBy('id')
      .execute();
  }

  // Every block of this person's workouts with its exercise, in workout order.
  listBlocks(userId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('strength_block')
      .innerJoin('strength_workout', 'strength_workout.id', 'strength_block.workout_id')
      .innerJoin('exercise', 'exercise.id', 'strength_block.exercise_id')
      .select([
        'strength_block.id',
        'strength_block.workout_id',
        'strength_block.exercise_id',
        'strength_block.position',
        'strength_block.superset_key',
        'strength_block.rest_seconds',
        'strength_block.note',
        'exercise.name as exercise_name',
        'exercise.key as exercise_key',
      ])
      .where('strength_workout.user_id', '=', userId)
      .orderBy('strength_block.workout_id')
      .orderBy('strength_block.position')
      .execute();
  }

  listSets(userId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('strength_set')
      .innerJoin('strength_block', 'strength_block.id', 'strength_set.block_id')
      .innerJoin('strength_workout', 'strength_workout.id', 'strength_block.workout_id')
      .select([
        'strength_set.id',
        'strength_set.block_id',
        'strength_set.position',
        'strength_set.kind',
        'strength_set.weight_kg',
        'strength_set.entered_unit',
        'strength_set.reps',
        'strength_set.duration_seconds',
        'strength_set.distance_m',
        'strength_set.rpe',
        'strength_set.rir',
        'strength_set.failed',
        'strength_set.max_reps',
        'strength_set.note',
        'strength_set.completed_at',
        'strength_set.target_weight_kg',
        'strength_set.target_reps',
        'strength_set.target_rpe',
      ])
      .where('strength_workout.user_id', '=', userId)
      .orderBy('strength_set.block_id')
      .orderBy('strength_set.position')
      .execute();
  }

  listRecords(userId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('strength_record')
      .innerJoin('exercise', 'exercise.id', 'strength_record.exercise_id')
      .select([
        'strength_record.exercise_id',
        'strength_record.workout_id',
        'strength_record.set_id',
        'strength_record.kind',
        'strength_record.value',
        'strength_record.previous_value',
        'strength_record.weight_kg',
        'strength_record.reps',
        'strength_record.achieved_at',
        'exercise.name as exercise_name',
      ])
      .where('strength_record.user_id', '=', userId)
      .orderBy('strength_record.achieved_at')
      .execute();
  }

  listRoutines(userId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('strength_routine')
      .select(['id', 'name', 'notes', 'position', 'plan', 'last_used_at', 'created_at', 'updated_at'])
      .where('user_id', '=', userId)
      .orderBy('position')
      .execute();
  }

  // Exercises this person created, and built-in ones their workouts, routines or preferences use.
  listExercises(userId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('exercise')
      .select([
        'id',
        'user_id',
        'key',
        'name',
        'equipment',
        'measure',
        'category',
        'unilateral',
        'archived_at',
        'created_at',
        'updated_at',
      ])
      .where((eb) =>
        eb.or([
          eb('user_id', '=', userId),
          eb(
            'id',
            'in',
            eb
              .selectFrom('strength_block')
              .innerJoin('strength_workout', 'strength_workout.id', 'strength_block.workout_id')
              .select('strength_block.exercise_id')
              .where('strength_workout.user_id', '=', userId),
          ),
          eb(
            'id',
            'in',
            eb.selectFrom('strength_exercise_preference').select('exercise_id').where('user_id', '=', userId),
          ),
          sql<boolean>`id::text IN (
            SELECT jsonb_path_query(plan, '$.blocks[*].exerciseId') #>> '{}'
            FROM strength_routine
            WHERE strength_routine.user_id = ${userId}
          )`,
        ]),
      )
      .orderBy('name')
      .execute();
  }

  getStrengthPreference(userId: string, executor: KondisExecutor = this.db) {
    return executor.selectFrom('strength_preference').selectAll().where('user_id', '=', userId).executeTakeFirst();
  }

  listExercisePreferences(userId: string, executor: KondisExecutor = this.db) {
    return executor
      .selectFrom('strength_exercise_preference')
      .selectAll()
      .where('user_id', '=', userId)
      .orderBy('exercise_id')
      .execute();
  }

  // --- The whole database, for a server export ---

  /**
  Runs `work` in one read-only REPEATABLE READ transaction, so everything it reads is the same instant of the
  database however long the reading takes.
  */
  inSnapshot<T>(work: (executor: KondisExecutor) => Promise<T>): Promise<T> {
    return this.db.transaction().setIsolationLevel('repeatable read').setAccessMode('read only').execute(work);
  }

  // Every table in the public schema with its columns in order, and which PostgreSQL works out itself.
  async listTables(executor: KondisExecutor = this.db): Promise<ExportTable[]> {
    const rows = await sql<{
      table_name: string;
      column_name: string;
      data_type: string;
      udt_name: string;
      is_nullable: 'YES' | 'NO';
      is_generated: 'ALWAYS' | 'NEVER';
      column_default: string | null;
    }>`
      SELECT c.table_name, c.column_name, c.data_type, c.udt_name, c.is_nullable, c.is_generated, c.column_default
      FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE'
      ORDER BY c.table_name, c.ordinal_position
    `.execute(executor);
    const tables = new Map<string, ExportTable>();
    for (const row of rows.rows) {
      const table = tables.get(row.table_name) ?? { name: row.table_name, columns: [] };
      table.columns.push({
        name: row.column_name,
        type: row.data_type === 'USER-DEFINED' || row.data_type === 'ARRAY' ? row.udt_name : row.data_type,
        nullable: row.is_nullable === 'YES',
        generated: row.is_generated === 'ALWAYS' || Boolean(DERIVED_COLUMNS[row.table_name]?.includes(row.column_name)),
      });
      tables.set(row.table_name, table);
    }
    // eslint-disable-next-line unicorn/prefer-iterator-to-array
    return [...tables.values()];
  }

  // The last applied migration, which a restore migrates an empty database to before loading rows.
  async getLastMigration(executor: KondisExecutor = this.db): Promise<string | undefined> {
    const result = await sql<{ name: string }>`
      SELECT name FROM kysely_migrations ORDER BY name DESC LIMIT 1
    `.execute(executor);
    return result.rows[0]?.name;
  }

  /**
  Every row of `table` as JSON text without its generated columns, in pages. A cursor reads the table once from start
  to end, so `executor` has to be a transaction, and only one table can be read in it at a time.
  */
  async *readTable(table: ExportTable, executor: KondisExecutor): AsyncGenerator<string[]> {
    const columns = table.columns.filter((column) => !column.generated).map((column) => sql.ref(column.name));
    const limit = table.columns.some((column) => isWideType(column.type)) ? WIDE_ROW_PAGE : ROW_PAGE;
    // row_to_json and not to_jsonb, which would turn every number of every track and stream into a numeric first.
    await sql`
      DECLARE export_rows NO SCROLL CURSOR FOR
      SELECT row_to_json(t)::text AS row FROM (SELECT ${sql.join(columns)} FROM ${sql.table(table.name)}) AS t
    `.execute(executor);
    const next = sql<{ row: string }>`FETCH FORWARD ${sql.lit(limit)} FROM export_rows`;
    let count: number;
    do {
      const { rows } = await next.execute(executor);
      count = rows.length;
      yield rows.map(({ row }) => row);
    } while (count === limit);
    await sql`CLOSE export_rows`.execute(executor);
  }

  async countRows(table: string, executor: KondisExecutor): Promise<number> {
    const result = await sql<{ count: string | number }>`SELECT count(*) AS count FROM ${sql.table(table)}`.execute(
      executor,
    );
    return Number(result.rows[0]?.count ?? 0);
  }
}

/*
Columns a trigger works out from the rest of the row whenever the row is written. An export leaves them out and a
restore lets PostgreSQL work them out again, as with generated columns.
*/
const DERIVED_COLUMNS: Record<string, readonly string[] | undefined> = {
  activity: ['route_embedding', 'route_start', 'route_end', 'route_length', 'route_shape'],
};

// `generated` covers every column PostgreSQL works out itself: generated columns and the derived ones above.
export type ExportTableColumn = { name: string; type: string; nullable: boolean; generated: boolean };
export type ExportTable = { name: string; columns: ExportTableColumn[] };
