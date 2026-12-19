import { sql } from 'kysely';

import { commentAuthorId, eventActivityId, followerBroadcastOwner, type WebsocketEvent } from 'src/realtime/protocol';
import type { KondisDatabase } from 'src/types';

/**
The users who may receive an event that goes to an audience: the owner of its activity (or the broadcasting user)
and the followers who are not in a block relation with the owner. A comment event that carries the comment body
also leaves out everyone in a block relation with its author, matching the filter on the REST comment list.

One statement, so that a publisher pays one round trip for it on the connection it already has.
*/
export const resolveEventAudience = async (db: KondisDatabase, event: WebsocketEvent): Promise<string[]> => {
  const broadcaster = followerBroadcastOwner(event);
  const activityId = eventActivityId(event);
  if (!broadcaster && !activityId) {
    return [];
  }
  const owner = broadcaster
    ? sql`SELECT ${broadcaster}::uuid AS id`
    : sql`SELECT user_id AS id FROM activity WHERE id = ${activityId}::uuid`;
  const author = commentAuthorId(event) ?? null;
  const { rows } = await sql<{ id: string }>`
    WITH owner AS (${owner}),
    audience AS (
      SELECT id FROM owner
      UNION
      SELECT follow.follower_id
      FROM user_follow follow
      JOIN owner ON owner.id = follow.followee_id
      WHERE NOT EXISTS (
        SELECT 1 FROM user_block block
        WHERE (block.blocker_id = follow.follower_id AND block.blocked_id = owner.id)
          OR (block.blocker_id = owner.id AND block.blocked_id = follow.follower_id)
      )
    )
    SELECT audience.id
    FROM audience
    WHERE audience.id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM user_block block
        WHERE (block.blocker_id = audience.id AND block.blocked_id = ${author}::uuid)
          OR (block.blocker_id = ${author}::uuid AND block.blocked_id = audience.id)
      )
  `.execute(db);
  return rows.map(({ id }) => id);
};
