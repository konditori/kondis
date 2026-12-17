import { type Kysely, sql } from 'kysely';

// Where an activity took place, so even a recording without a route (one GPS fix, or a strength workout) has a
// place on the map. A recording takes its first GPS fix; a strength workout takes the position its client sends,
// which finishing the workout copies to its activity.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE activity ADD COLUMN location geography(Point, 4326)`.execute(db);

  await sql`
    ALTER TABLE strength_workout
      ADD COLUMN latitude double precision,
      ADD COLUMN longitude double precision,
      ADD CONSTRAINT strength_workout_location_check CHECK (
        (latitude IS NULL AND longitude IS NULL)
        OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
      )
  `.execute(db);

  // The first sample with a finite latitude and longitude. A track needs two points, so this also places recordings
  // that only got one fix and have no track. NaN sorts above every number and Infinity is out of range, so the range
  // checks leave out both.
  await sql`
    UPDATE activity
    SET location = first_fix.point
    FROM activity_stream latitude
    JOIN activity_stream longitude
      ON longitude.activity_id = latitude.activity_id AND longitude.type = 'longitude'
    CROSS JOIN LATERAL (
      SELECT ST_SetSRID(ST_MakePoint(fix.lon, fix.lat), 4326)::geography AS point
      FROM unnest(latitude.data, longitude.data) WITH ORDINALITY AS fix(lat, lon, index)
      WHERE fix.lat BETWEEN -90 AND 90 AND fix.lon BETWEEN -180 AND 180
      ORDER BY fix.index
      LIMIT 1
    ) AS first_fix
    WHERE latitude.type = 'latitude' AND activity.id = latitude.activity_id
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    ALTER TABLE strength_workout
      DROP CONSTRAINT strength_workout_location_check,
      DROP COLUMN latitude,
      DROP COLUMN longitude
  `.execute(db);
  await sql`ALTER TABLE activity DROP COLUMN location`.execute(db);
}
