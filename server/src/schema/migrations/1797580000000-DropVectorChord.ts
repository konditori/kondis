import { type Kysely, sql } from 'kysely';

// VectorChord gave one index, on route_embedding, and PrecomputeRouteMatchFeatures dropped it: route matching finds
// its candidates by where they start, and only sorts those few by embedding. The vector type and the <-> operator
// come from pgvector, which stays. Without VectorChord, the database needs only PostGIS, pgvector and pg_trgm.
// Without CASCADE, this stops rather than drop an index someone has made with it since.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`DROP EXTENSION IF EXISTS vchord`.execute(db);
}

// Only where the VectorChord library is installed, which the database image has until every server has moved on.
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE EXTENSION IF NOT EXISTS vchord`.execute(db);
}
