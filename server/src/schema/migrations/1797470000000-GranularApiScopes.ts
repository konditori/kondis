import { type Kysely, sql } from 'kysely';

// API key and OAuth scopes become finer. `activities:read` used to cover photos, best efforts and matched routes,
// which now have their own `photos:read` and `records:read`; existing credentials and pending authorization codes
// get both so they keep working. Keys can also be limited to IP addresses and CIDR ranges; an empty list allows any
// address.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE mcp_credential ADD COLUMN allowed_ips text[] NOT NULL DEFAULT '{}'`.execute(db);

  for (const table of ['mcp_credential', 'mcp_oauth_code']) {
    await sql`
      UPDATE ${sql.table(table)}
      SET scopes = scopes
        || CASE WHEN 'photos:read' = ANY(scopes) THEN '{}'::text[] ELSE '{photos:read}'::text[] END
        || CASE WHEN 'records:read' = ANY(scopes) THEN '{}'::text[] ELSE '{records:read}'::text[] END
      WHERE 'activities:read' = ANY(scopes)
    `.execute(db);
  }
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE mcp_credential DROP COLUMN allowed_ips`.execute(db);
  // The old code rejects scopes it does not know, so keep only the five it had.
  for (const table of ['mcp_credential', 'mcp_oauth_code']) {
    await sql`
      UPDATE ${sql.table(table)}
      SET scopes = ARRAY(
        SELECT scope FROM unnest(scopes) AS scope
        WHERE scope IN ('profile:read', 'activities:read', 'activities:write', 'activities:import', 'location:read')
      )
    `.execute(db);
  }
}
