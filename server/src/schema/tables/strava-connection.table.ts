import { Column, CreateDateColumn, Generated, Table, Timestamp, UpdateDateColumn } from 'src/schema/decorators';

@Table('strava_connection')
export class StravaConnectionTable {
  @Column({ type: 'uuid' })
  user_id!: string;

  // The user's own Strava API application.
  @Column({ type: 'text', nullable: true })
  client_id!: Generated<string | null>;

  @Column({ type: 'text', nullable: true })
  client_secret!: Generated<string | null>;

  // Set once the user has approved that application on Strava.
  @Column({ type: 'text', nullable: true })
  access_token!: Generated<string | null>;

  @Column({ type: 'text', nullable: true })
  refresh_token!: Generated<string | null>;

  @Column({ type: 'timestamp', nullable: true })
  token_expires_at!: Generated<Timestamp | null>;

  @Column({ type: 'text', nullable: true })
  athlete_name!: Generated<string | null>;

  // The state sent with an authorization request that has not come back yet.
  @Column({ type: 'text', nullable: true })
  oauth_state!: Generated<string | null>;

  @Column({ type: 'timestamp', nullable: true })
  oauth_state_expires_at!: Generated<Timestamp | null>;

  // The value of Strava's _strava4_session cookie, for users without an API application.
  @Column({ type: 'text', nullable: true })
  session_cookie!: Generated<string | null>;

  @CreateDateColumn()
  created_at!: Generated<Timestamp>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
