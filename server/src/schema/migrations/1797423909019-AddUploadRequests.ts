import { type Kysely, sql } from 'kysely';

// One row per POST /upload/activity. A request points at the upload that holds its bytes, which is a new upload or,
// for a byte-identical file, the one that already existed. Sync clients find their request again by external_id.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE upload ADD COLUMN source text CHECK (char_length(source) BETWEEN 1 AND 64)`.execute(db);

  await sql`
    CREATE TABLE upload_request (
      id uuid PRIMARY KEY,
      user_id uuid NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
      upload_id uuid REFERENCES upload (id) ON DELETE SET NULL,
      external_id text CHECK (char_length(external_id) BETWEEN 1 AND 255),
      source text CHECK (char_length(source) BETWEEN 1 AND 64),
      original_name text NOT NULL,
      byte_size bigint NOT NULL,
      status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'accepted', 'duplicate', 'failed')),
      error text,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX upload_request_user_external_id_idx ON upload_request (user_id, external_id)
      WHERE external_id IS NOT NULL
  `.execute(db);
  await sql`CREATE INDEX upload_request_upload_idx ON upload_request (upload_id)`.execute(db);
  await sql`
    CREATE TRIGGER upload_request_set_updated_at BEFORE UPDATE ON upload_request
      FOR EACH ROW EXECUTE FUNCTION kondis_set_updated_at()
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE upload_request`.execute(db);
  await sql`ALTER TABLE upload DROP COLUMN source`.execute(db);
}
