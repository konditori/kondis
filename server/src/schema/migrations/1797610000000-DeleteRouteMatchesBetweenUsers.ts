import { type Kysely, sql } from 'kysely';

// Routes used to be matched between the activities of everyone on the server. Nobody was shown a match with someone
// else's activity, but the number of matches on an activity's page counted them. Now an activity matches only those of
// the same user, and the pairs of two different users go. This deletes nothing else: not the activities, not the
// matches among a user's own, nor the one each activity has with itself.
export async function up(db: Kysely<unknown>): Promise<void> {
  // The previous server still answers while this runs. Changing or deleting an activity removes its matches in an order
  // of its own, which could end in a deadlock with the delete below. So this waits for those who are writing matches and
  // holds up new ones, but not those who read them. It leaves the lock that route matching takes alone: a matching job
  // that has it may wait for a table that an earlier migration in the same transaction has locked.
  await sql`LOCK TABLE activity_route_match IN SHARE ROW EXCLUSIVE MODE`.execute(db);
  await sql`
    DELETE FROM activity_route_match AS stored
    USING activity AS source, activity AS matched
    WHERE source.id = stored.activity_id
      AND matched.id = stored.matched_activity_id
      AND source.user_id <> matched.user_id
  `.execute(db);

  // Until it is replaced, the previous server goes on matching the activities of different users. Such a pair is removed
  // by the statement that stores it, so that the job it belongs to still succeeds and stores the rest. Once for each
  // statement and not for each row: matching a route again proposes all its pairs, which mostly are stored already.
  await sql`
    CREATE FUNCTION public.kondis_remove_route_matches_between_users() RETURNS trigger AS $$
    BEGIN
      DELETE FROM public.activity_route_match AS stored
      USING inserted, public.activity AS source, public.activity AS matched
      WHERE stored.activity_id = inserted.activity_id
        AND stored.matched_activity_id = inserted.matched_activity_id
        AND source.id = inserted.activity_id
        AND matched.id = inserted.matched_activity_id
        AND source.user_id <> matched.user_id;
      RETURN NULL;
    END
    $$ LANGUAGE plpgsql
  `.execute(db);
  await sql`
    CREATE TRIGGER activity_route_match_same_user AFTER INSERT ON activity_route_match
      REFERENCING NEW TABLE AS inserted
      FOR EACH STATEMENT EXECUTE FUNCTION public.kondis_remove_route_matches_between_users()
  `.execute(db);
}

/**
The deleted pairs were not kept, so this cannot put them back. They follow from the activities: the previous server
finds those of an activity again when it next matches its route.
*/
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TRIGGER activity_route_match_same_user ON activity_route_match`.execute(db);
  await sql`DROP FUNCTION public.kondis_remove_route_matches_between_users()`.execute(db);
}
