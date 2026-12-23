import { type Kysely, sql } from 'kysely';

// Rewriting activity copies its tracks as well. A gigabyte takes about a minute, in which nothing else can read the
// table, and two gigabytes of free disk until it is done. It only makes reads faster, so a larger table is left alone:
// its rows take the new form when they are next written, or all at once with VACUUM FULL.
const REWRITE_LIMIT_BYTES = 1024 ** 3;

// The previous server still answers while this runs. A query of its that has read a best effort and waits for the
// activity would stop a migration that has the activities and then wants the best efforts: PostgreSQL ends one of the
// two, usually the migration. So all three are locked before the slow work, waiting only for activity. When a query has
// one of the others, this lets go of everything and tries again, for ten seconds, and then waits like any other lock.
const lockTables = async (db: Kysely<unknown>): Promise<void> => {
  await sql`
    DO $$
    BEGIN
      FOR attempt IN 1..100 LOOP
        BEGIN
          LOCK TABLE activity IN ACCESS EXCLUSIVE MODE;
          LOCK TABLE activity_best_effort, notification IN ACCESS EXCLUSIVE MODE NOWAIT;
          RETURN;
        EXCEPTION WHEN lock_not_available THEN
          PERFORM pg_sleep(0.1);
        END;
      END LOOP;
      LOCK TABLE activity, activity_best_effort, notification IN ACCESS EXCLUSIVE MODE;
    END
    $$
  `.execute(db);
};

export async function up(db: Kysely<unknown>): Promise<void> {
  await lockTables(db);

  // The first is a prefix of activity_owner_started_idx. The second was for finding text in a sport's name, but that
  // search also looks in the tags' text, which has no such index, so the search could never use this one.
  await sql`DROP INDEX activity_user_started_at_idx`.execute(db);
  await sql`DROP INDEX activity_sport_trgm_idx`.execute(db);

  // PostGIS keeps a value in its row for as long as the row fits a page, so a page held one or two activities, and
  // every list, total and search read the tracks along with the few columns it wanted. Now the tracks and the route
  // shape are stored apart, and a page holds about sixteen. A shape's coordinates are not worth compressing.
  await sql`
    ALTER TABLE activity
      ALTER COLUMN track SET STORAGE EXTENDED,
      ALTER COLUMN detail_track SET STORAGE EXTENDED,
      ALTER COLUMN route_shape SET STORAGE EXTERNAL,
      SET (toast_tuple_target = 512)
  `.execute(db);
  const { rows } = await sql<{ rewrite: boolean }>`
    SELECT pg_table_size('activity') <= ${REWRITE_LIMIT_BYTES}::bigint AS rewrite
  `.execute(db);
  if (rows[0].rewrite) {
    // CLUSTER keeps each row's own transaction id. A rewrite by ALTER TABLE does not: a backup or export that took its
    // snapshot before this commits, and then waited for the table, would find it empty. The mark CLUSTER leaves is
    // removed, so that a later CLUSTER without a table's name does not do this again.
    await sql`CLUSTER activity USING activity_owner_started_idx`.execute(db);
    await sql`ALTER TABLE activity SET WITHOUT CLUSTER`.execute(db);
    // Only the order of the rows is new, which the planner looks at for these. Reading the tracks for all statistics
    // would take as long as the rewrite.
    await sql`ANALYZE activity (id, upload_id, user_id, sport, started_at)`.execute(db);
  }

  // One new activity moves the rank of every worse effort by one. With the ranks in an index, each of those rows got
  // a new entry in both of the table's indexes. Without them, and with room left in each page, PostgreSQL can write a
  // changed row beside the old one and leave the indexes alone. Pages that are already full get that room as their
  // rows move out. The price is that finding the records, ranked first, now reads all efforts of their types.
  await sql`DROP INDEX activity_best_effort_type_rank_idx`.execute(db);
  await sql`CREATE INDEX activity_best_effort_type_year_idx ON activity_best_effort (type, year)`.execute(db);
  await sql`ALTER TABLE activity_best_effort SET (fillfactor = 70)`.execute(db);

  // Deleting an activity read every notification to find the ones about it.
  await sql`
    CREATE INDEX notification_activity_idx ON notification (activity_id) WHERE activity_id IS NOT NULL
  `.execute(db);
}

// Rows keep the form they have until they are next written; both read the same.
export async function down(db: Kysely<unknown>): Promise<void> {
  await lockTables(db);

  await sql`
    ALTER TABLE activity
      RESET (toast_tuple_target),
      ALTER COLUMN route_shape SET STORAGE MAIN,
      ALTER COLUMN detail_track SET STORAGE MAIN,
      ALTER COLUMN track SET STORAGE MAIN
  `.execute(db);
  await sql`ALTER TABLE activity_best_effort RESET (fillfactor)`.execute(db);
  await sql`DROP INDEX activity_best_effort_type_year_idx`.execute(db);
  await sql`
    CREATE INDEX activity_best_effort_type_rank_idx
      ON activity_best_effort (type, year, year_rank, overall_rank)
  `.execute(db);
  await sql`CREATE INDEX activity_sport_trgm_idx ON activity USING GIN (sport gin_trgm_ops)`.execute(db);
  await sql`CREATE INDEX activity_user_started_at_idx ON activity (user_id, started_at DESC)`.execute(db);
  await sql`DROP INDEX notification_activity_idx`.execute(db);
}
