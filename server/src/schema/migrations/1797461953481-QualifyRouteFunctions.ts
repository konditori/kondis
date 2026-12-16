import { type Kysely, sql } from 'kysely';

// pg_restore runs with an empty search_path, and creating activity inlines kondis_route_embedding into its generated
// route_embedding column. With the PostGIS and vector names unqualified, that failed with `type "geometry" does not
// exist`, so no pg_dump of the database could be restored. The bodies are unchanged apart from naming public, so
// stored embeddings stay valid.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE OR REPLACE FUNCTION public.kondis_route_embedding(route public.geography)
    RETURNS public.vector(32) AS $$
      WITH samples AS (
        SELECT
          sample_index,
          public.ST_Transform(
            public.ST_LineInterpolatePoint(route::public.geometry, sample_index / 15.0),
            3857
          ) AS point
        FROM pg_catalog.generate_series(0, 15) AS sample_index
      )
      SELECT pg_catalog.array_agg(coordinate::real ORDER BY sample_index, axis)::public.vector(32)
      FROM (
        SELECT sample_index, 0 AS axis, public.ST_X(point) / 10000.0 AS coordinate FROM samples
        UNION ALL
        SELECT sample_index, 1 AS axis, public.ST_Y(point) / 10000.0 AS coordinate FROM samples
      ) AS dimensions
    $$ LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  `.execute(db);

  await sql`
    CREATE OR REPLACE FUNCTION public.kondis_normalize_route(route public.geography)
    RETURNS public.geometry AS $$
      SELECT public.ST_MakeLine(ARRAY(
        SELECT public.ST_LineInterpolatePoint(route::public.geometry, sample_index / 64.0)
        FROM pg_catalog.generate_series(0, 64) AS sample_index
        ORDER BY sample_index
      ))
    $$ LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE OR REPLACE FUNCTION kondis_route_embedding(route geography)
    RETURNS vector(32) AS $$
      WITH samples AS (
        SELECT
          sample_index,
          ST_Transform(ST_LineInterpolatePoint(route::geometry, sample_index / 15.0), 3857) AS point
        FROM generate_series(0, 15) AS sample_index
      )
      SELECT array_agg(coordinate::real ORDER BY sample_index, axis)::vector(32)
      FROM (
        SELECT sample_index, 0 AS axis, ST_X(point) / 10000.0 AS coordinate FROM samples
        UNION ALL
        SELECT sample_index, 1 AS axis, ST_Y(point) / 10000.0 AS coordinate FROM samples
      ) AS dimensions
    $$ LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  `.execute(db);

  await sql`
    CREATE OR REPLACE FUNCTION kondis_normalize_route(route geography)
    RETURNS geometry AS $$
      SELECT ST_MakeLine(ARRAY(
        SELECT ST_LineInterpolatePoint(route::geometry, sample_index / 64.0)
        FROM generate_series(0, 64) AS sample_index
        ORDER BY sample_index
      ))
    $$ LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  `.execute(db);
}
