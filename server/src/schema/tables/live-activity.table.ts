import type { ActivityType } from 'src/enum';
import {
  Column,
  CreateDateColumn,
  Generated,
  PrimaryGeneratedColumn,
  Table,
  Timestamp,
  UpdateDateColumn,
} from 'src/schema/decorators';
import type { LiveStrengthProgress } from 'src/strength/types';

export type LiveActivityStatus = 'recording' | 'paused' | 'ended' | 'discarded';

@Table('live_activity')
export class LiveActivityTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @Column({ type: 'text' })
  user_id!: string;

  @Column({ type: 'text' })
  client_session_id!: string;

  @Column({ type: 'text' })
  sport!: ActivityType;

  @Column({ type: 'timestamp' })
  started_at!: Timestamp;

  @Column({ type: 'text' })
  status!: LiveActivityStatus;

  @Column({ type: 'integer' })
  elapsed_seconds!: number;

  @Column({ type: 'double precision' })
  distance_meters!: number;

  @Column({ type: 'integer' })
  last_sequence!: number;

  @Column({ type: 'timestamp', nullable: true })
  last_point_at!: Timestamp | null;

  @Column({ type: 'timestamp', nullable: true })
  last_received_at!: Timestamp | null;

  @Column({ type: 'text', nullable: true })
  share_token_hash!: string | null;

  @Column({ type: 'timestamp', nullable: true })
  share_expires_at!: Timestamp | null;

  /**
  Set for strength workouts: what followers see. GPS activities leave it null.
  */
  @Column({ type: 'jsonb', nullable: true })
  progress!: Generated<LiveStrengthProgress | null>;

  @CreateDateColumn()
  created_at!: Generated<Timestamp>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
