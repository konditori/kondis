import { type Kysely, sql } from 'kysely';

// A processor takes the most urgent, then the oldest, ready job of one queue. No index gave that order: the claim
// index is keyed by state and start time first, so every claim read and sorted the whole waiting queue. This index
// holds a queue's waiting jobs in the order they are taken. The self-hosted server takes its jobs this way and no
// longer publishes them one at a time, so its publishing index goes as well.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE INDEX background_job_ready_idx
      ON background_job (queue, priority DESC, created_on)
      WHERE state IN ('created', 'retry')
  `.execute(db);
  await sql`DROP INDEX background_job_claim_idx`.execute(db);
  await sql`DROP INDEX background_job_self_hosted_dispatch_idx`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE INDEX background_job_self_hosted_dispatch_idx
      ON background_job (start_after, priority DESC, created_on)
      WHERE state IN ('created', 'retry') AND published_on IS NULL
  `.execute(db);
  await sql`
    CREATE INDEX background_job_claim_idx
      ON background_job (consumer, queue, state, start_after, priority DESC, created_on)
      WHERE state IN ('created', 'retry')
  `.execute(db);
  await sql`DROP INDEX background_job_ready_idx`.execute(db);
}
