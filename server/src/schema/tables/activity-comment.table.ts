import type { Generated, Timestamp } from 'src/schema/decorators';

export interface ActivityCommentTable {
  id: Generated<string>;
  activity_id: string;
  user_id: string;
  body: string;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
