import { type Kysely, sql } from 'kysely';

// Matching one activity's route used to measure its whole track against every nearby track, then resample each
// candidate again, so one job took about a second in a library of a few hundred activities and grew with it. The
// start, the end, the length and the resampled shape are now stored when the track is, so a match reads four short
// columns for each candidate and finds the candidates by where they start.
export async function up(db: Kysely<unknown>): Promise<void> {
  // An upgrade runs this and the migrations up to ReduceActivityWriteCost in one transaction, so this takes the locks
  // they all need. That migration explains how.
  await sql`
    DO $$
    BEGIN
      FOR attempt IN 1..100 LOOP
        BEGIN
          LOCK TABLE activity IN ACCESS EXCLUSIVE MODE;
          LOCK TABLE activity_best_effort, activity_image, activity_image_file, activity_route_match, activity_stream,
            background_job, notification IN ACCESS EXCLUSIVE MODE NOWAIT;
          RETURN;
        EXCEPTION WHEN lock_not_available THEN
          PERFORM pg_sleep(0.1);
        END;
      END LOOP;
      LOCK TABLE activity, activity_best_effort, activity_image, activity_image_file, activity_route_match,
        activity_stream, background_job, notification IN ACCESS EXCLUSIVE MODE;
    END
    $$
  `.execute(db);

  // The same 65 points kondis_normalize_route makes, in metres, read off the line in one pass instead of 65.
  // ST_LineInterpolatePoints leaves its points unset for a line with no length, so that line keeps its two ends.
  await sql`
    CREATE FUNCTION public.kondis_route_shape(route public.geography)
    RETURNS public.geometry AS $$
      SELECT public.ST_Transform(
        CASE
          WHEN public.ST_Length(route::public.geometry) > 0 THEN
            public.ST_MakeLine(ARRAY[
              public.ST_StartPoint(route::public.geometry),
              public.ST_LineInterpolatePoints(route::public.geometry, 1 / 64.0)
            ])
          ELSE
            public.ST_MakeLine(
              public.ST_StartPoint(route::public.geometry),
              public.ST_EndPoint(route::public.geometry)
            )
        END,
        3857
      )
    $$ LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  `.execute(db);

  // The features are plain columns that a trigger fills when the track is written. As generated columns they were
  // worked out again on every update of an activity, whatever it changed, because the table's other triggers may
  // change any column: setting one timestamp took 1.7 ms instead of 0.2 ms. The embedding becomes one of them.
  await sql`
    ALTER TABLE activity
      ALTER COLUMN route_embedding DROP EXPRESSION,
      ADD COLUMN route_start public.geography(Point, 4326),
      ADD COLUMN route_end public.geography(Point, 4326),
      ADD COLUMN route_length double precision,
      ADD COLUMN route_shape public.geometry(LineString, 3857)
  `.execute(db);
  await sql`
    CREATE FUNCTION public.kondis_set_route_features() RETURNS trigger AS $$
    BEGIN
      IF NEW.track IS NULL THEN
        NEW.route_embedding := NULL;
        NEW.route_start := NULL;
        NEW.route_end := NULL;
        NEW.route_length := NULL;
        NEW.route_shape := NULL;
      ELSE
        NEW.route_embedding := public.kondis_route_embedding(NEW.track);
        NEW.route_start := public.ST_StartPoint(NEW.track::public.geometry)::public.geography;
        NEW.route_end := public.ST_EndPoint(NEW.track::public.geometry)::public.geography;
        NEW.route_length := public.ST_Length(NEW.track);
        NEW.route_shape := public.kondis_route_shape(NEW.track);
      END IF;
      RETURN NEW;
    END
    $$ LANGUAGE plpgsql
  `.execute(db);

  // Existing activities get their features here. This writes every activity that has a track once; a library of a
  // few thousand takes under a minute. The revision and the modification time describe what the user changed, so
  // their triggers stay out of it.
  await sql`ALTER TABLE activity DISABLE TRIGGER activity_revision`.execute(db);
  await sql`ALTER TABLE activity DISABLE TRIGGER activity_set_updated_at`.execute(db);
  await sql`
    UPDATE activity
    SET route_start = public.ST_StartPoint(track::public.geometry)::public.geography,
        route_end = public.ST_EndPoint(track::public.geometry)::public.geography,
        route_length = public.ST_Length(track),
        route_shape = public.kondis_route_shape(track)
    WHERE track IS NOT NULL
  `.execute(db);
  await sql`ALTER TABLE activity ENABLE TRIGGER activity_set_updated_at`.execute(db);
  await sql`ALTER TABLE activity ENABLE TRIGGER activity_revision`.execute(db);
  await sql`
    CREATE TRIGGER activity_route_features BEFORE INSERT OR UPDATE OF track ON activity
      FOR EACH ROW EXECUTE FUNCTION public.kondis_set_route_features()
  `.execute(db);
  await sql`CREATE INDEX activity_route_start_idx ON activity USING GIST (route_start)`.execute(db);

  // Removing an activity's matches from the other side, and deleting an activity, read the whole table without this.
  await sql`CREATE INDEX activity_route_match_matched_idx ON activity_route_match (matched_activity_id)`.execute(db);

  // Only route matching read these two, and it no longer does. Every insert and most updates of an activity paid
  // for keeping them.
  await sql`DROP INDEX activity_track_idx`.execute(db);
  // A database made after DropVectorChord never had this index.
  await sql`DROP INDEX IF EXISTS activity_route_embedding_idx`.execute(db);

  // Tracks and streams are large arrays of numbers. pglz spent 16 ms compressing one activity's streams, more than
  // every other part of storing them together; lz4 takes under a millisecond for a quarter more disk. Values
  // already stored stay as they are. A server built without lz4 keeps pglz.
  await sql`
    DO $$
    BEGIN
      ALTER TABLE activity_stream ALTER COLUMN data SET COMPRESSION lz4;
      ALTER TABLE activity ALTER COLUMN track SET COMPRESSION lz4;
      ALTER TABLE activity ALTER COLUMN detail_track SET COMPRESSION lz4;
    EXCEPTION WHEN feature_not_supported OR invalid_parameter_value THEN
      NULL;
    END
    $$
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    DO $$
    BEGIN
      ALTER TABLE activity_stream ALTER COLUMN data SET COMPRESSION DEFAULT;
      ALTER TABLE activity ALTER COLUMN track SET COMPRESSION DEFAULT;
      ALTER TABLE activity ALTER COLUMN detail_track SET COMPRESSION DEFAULT;
    EXCEPTION WHEN feature_not_supported OR invalid_parameter_value THEN
      NULL;
    END
    $$
  `.execute(db);
  await sql`CREATE INDEX activity_track_idx ON activity USING GIST (track)`.execute(db);
  await sql`DROP INDEX activity_route_match_matched_idx`.execute(db);
  await sql`DROP INDEX activity_route_start_idx`.execute(db);
  await sql`DROP TRIGGER activity_route_features ON activity`.execute(db);
  await sql`DROP FUNCTION public.kondis_set_route_features()`.execute(db);
  // A column cannot be made generated again, so the embedding is dropped and worked out anew.
  await sql`
    ALTER TABLE activity
      DROP COLUMN route_shape,
      DROP COLUMN route_length,
      DROP COLUMN route_end,
      DROP COLUMN route_start,
      DROP COLUMN route_embedding
  `.execute(db);
  await sql`
    ALTER TABLE activity
      ADD COLUMN route_embedding public.vector(32)
        GENERATED ALWAYS AS (public.kondis_route_embedding(track)) STORED
  `.execute(db);
  // The VectorChord index that was here is not made again: VectorChord is gone, and route matching without it only
  // sorts every nearby candidate instead of reading the nearest from an index.
  await sql`DROP FUNCTION public.kondis_route_shape(public.geography)`.execute(db);
}
