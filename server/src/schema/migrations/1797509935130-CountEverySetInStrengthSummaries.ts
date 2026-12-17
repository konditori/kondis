import { type Kysely, sql } from 'kysely';

/**
Stored summaries left warm-ups and failed sets out of the totals. Sets now count every set checked off, and
the weight lifted and reps take in warm-ups and failed sets too. Working sets keep warm-ups out but take failed
sets in. Top sets do not change: a failed set is never one.
*/
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    UPDATE strength_workout workout
    SET summary = workout.summary || (
      SELECT jsonb_build_object(
        'setCount', count(*),
        'workingSets', count(*) FILTER (WHERE lift_set.reps > 0 AND lift_set.kind <> 'warmup'),
        'reps', coalesce(sum(lift_set.reps) FILTER (WHERE lift_set.reps > 0), 0),
        -- Weight goes to whole grams first, as the summary in code does.
        'volumeKg', coalesce(
          sum(round(coalesce(lift_set.weight_kg, 0) * 1000) * lift_set.reps) FILTER (WHERE lift_set.reps > 0),
          0
        ) / 1000
      )
      FROM strength_block block
      JOIN strength_set lift_set ON lift_set.block_id = block.id
      WHERE block.workout_id = workout.id AND lift_set.completed_at IS NOT NULL
    )
    WHERE workout.summary IS NOT NULL
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    UPDATE strength_workout workout
    SET summary = (workout.summary - 'setCount') || (
      SELECT jsonb_build_object(
        'workingSets', count(*),
        'reps', coalesce(sum(lift_set.reps), 0),
        'volumeKg', coalesce(sum(round(coalesce(lift_set.weight_kg, 0) * 1000) * lift_set.reps), 0) / 1000
      )
      FROM strength_block block
      JOIN strength_set lift_set ON lift_set.block_id = block.id
      WHERE block.workout_id = workout.id
        AND lift_set.completed_at IS NOT NULL
        AND lift_set.kind <> 'warmup'
        AND NOT lift_set.failed
        AND lift_set.reps > 0
    )
    WHERE workout.summary IS NOT NULL
  `.execute(db);
}
