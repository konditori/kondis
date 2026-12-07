import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE strength_import (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      status text NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'completed', 'failed')),
      total integer NOT NULL CHECK (total >= 0),
      processed integer NOT NULL DEFAULT 0 CHECK (processed >= 0),
      duplicates integer NOT NULL DEFAULT 0 CHECK (duplicates >= 0),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE TRIGGER strength_import_set_updated_at BEFORE UPDATE ON strength_import
      FOR EACH ROW EXECUTE FUNCTION kondis_set_updated_at()
  `.execute(db);
  await sql`CREATE INDEX strength_import_user_created_at_idx ON strength_import (user_id, created_at DESC)`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE strength_import`.execute(db);
}
