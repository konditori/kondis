import { type Kysely, sql } from 'kysely';

// Metric or imperial for the whole account, so every device shows the same units.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE "user" ADD COLUMN unit_system text NOT NULL DEFAULT 'metric' CHECK (unit_system IN ('metric', 'imperial'))`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE "user" DROP COLUMN unit_system`.execute(db);
}
