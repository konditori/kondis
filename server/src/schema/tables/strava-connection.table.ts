import type { Generated, Timestamp } from 'src/schema/decorators';

export interface StravaConnectionTable {
  user_id: string;

  // The user's own Strava API application.
  client_id: Generated<string | null>;
  client_secret: Generated<string | null>;

  // Set once the user has approved that application on Strava.
  access_token: Generated<string | null>;
  refresh_token: Generated<string | null>;
  token_expires_at: Generated<Timestamp | null>;
  athlete_name: Generated<string | null>;

  // The state sent with an authorization request that has not come back yet.
  oauth_state: Generated<string | null>;
  oauth_state_expires_at: Generated<Timestamp | null>;

  // The value of Strava's _strava4_session cookie, for users without an API application.
  session_cookie: Generated<string | null>;
  created_at: Generated<Timestamp>;
  updated_at: Generated<Timestamp>;
}
