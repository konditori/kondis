import { type Kysely, sql } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('background_queue_pause')
    .addColumn('queue', 'text', (column) => column.primaryKey())
    .execute();
  await sql`
    CREATE INDEX background_job_self_hosted_dispatch_idx
      ON background_job (start_after, priority DESC, created_on)
      WHERE state IN ('created', 'retry') AND published_on IS NULL
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropIndex('background_job_self_hosted_dispatch_idx').execute();
  await db.schema.dropTable('background_queue_pause').execute();
}
