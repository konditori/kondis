import { type Kysely, sql } from 'kysely';

// VectorChord moved from 1.1.1 to 1.5.0, now built from pgsty/vchord. A database restored from a backup creates the
// extension at 1.5.0 already. One that kept its data directory through the image update still records 1.1.1, and the
// packaged update scripts bring it to the installed version. With an older package installed this changes nothing.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER EXTENSION vchord UPDATE`.execute(db);
}

// VectorChord ships no downgrade scripts, and the 1.5.0 library reads indexes the older version wrote.
export async function down(): Promise<void> {}
