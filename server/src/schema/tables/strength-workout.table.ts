import { Column, CreateDateColumn, Generated, Table, Timestamp, UpdateDateColumn } from 'src/schema/decorators';
import type { StoredWorkoutSummary, StrengthWorkoutStatus } from 'src/strength/types';

@Table('strength_workout')
export class StrengthWorkoutTable {
  /**
  Chosen by the client, so a retried start is idempotent.
  */
  @Column({ type: 'uuid' })
  id!: string;

  @Column({ type: 'uuid' })
  user_id!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ type: 'text' })
  status!: StrengthWorkoutStatus;

  @Column({ type: 'timestamp' })
  started_at!: Timestamp;

  @Column({ type: 'timestamp', nullable: true })
  ended_at!: Timestamp | null;

  @Column({ type: 'timestamp', nullable: true })
  paused_at!: Timestamp | null;

  @Column({ type: 'integer', default: 0 })
  paused_seconds!: Generated<number>;

  @Column({ type: 'timestamp', nullable: true })
  rest_started_at!: Timestamp | null;

  @Column({ type: 'timestamp', nullable: true })
  rest_ends_at!: Timestamp | null;

  @Column({ type: 'uuid', nullable: true })
  routine_id!: string | null;

  @Column({ type: 'uuid', nullable: true })
  live_activity_id!: string | null;

  @Column({ type: 'uuid', nullable: true })
  activity_id!: string | null;

  @Column({ type: 'double precision', nullable: true })
  bodyweight_kg!: number | null;

  @Column({ type: 'smallint', nullable: true })
  feeling!: number | null;

  /**
  The check-in asked when a workout is finished, each 1 to 5 or null when skipped: last night's sleep (poor to good),
  calories over the last day (deficit, balance at 3, surplus) and stress in life right now (stressful to relaxed).
  */
  @Column({ type: 'smallint', nullable: true })
  sleep!: number | null;

  @Column({ type: 'smallint', nullable: true })
  calories!: number | null;

  @Column({ type: 'smallint', nullable: true })
  stress!: number | null;

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  summary!: StoredWorkoutSummary | null;

  @Column({ type: 'integer', nullable: true })
  timezone_offset_minutes!: number | null;

  /**
  Where the workout is done, as the client sent it. Both are set or both are null.
  */
  @Column({ type: 'double precision', nullable: true })
  latitude!: number | null;

  @Column({ type: 'double precision', nullable: true })
  longitude!: number | null;

  @Column({ type: 'integer', default: 0 })
  revision!: Generated<number>;

  @CreateDateColumn()
  created_at!: Generated<Timestamp>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
