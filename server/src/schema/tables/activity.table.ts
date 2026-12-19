import type { ColumnType, RawBuilder } from 'kysely';

import type { ActivityMapType, ActivityType } from 'src/enum';
import {
  Column,
  CreateDateColumn,
  Generated,
  PrimaryGeneratedColumn,
  Table,
  Timestamp,
  UpdateDateColumn,
} from 'src/schema/decorators';

type GeographyWrite = RawBuilder<unknown> | null | undefined;
type Geography = ColumnType<string | null, GeographyWrite, GeographyWrite>;

@Table('activity')
export class ActivityTable {
  @PrimaryGeneratedColumn()
  id!: Generated<string>;

  @Column({ type: 'text' })
  upload_id!: string;

  @Column({ type: 'text' })
  user_id!: string;

  @Column({ type: 'text' })
  sport!: ActivityType;

  @Column({ type: 'text', nullable: true })
  name!: string | null;

  @Column({ type: 'text', nullable: true })
  description!: Generated<string | null>;

  @Column({ type: 'boolean' })
  exclude_from_rankings!: Generated<boolean>;

  // Null follows the sport's default map type.
  @Column({ type: 'text', nullable: true })
  map_type!: Generated<ActivityMapType | null>;

  @Column({ type: 'text[]' })
  tags!: Generated<string[]>;

  @Column({ type: 'integer', default: 1 })
  revision!: Generated<number>;

  @Column({ type: 'timestamp' })
  started_at!: Timestamp;

  @Column({ type: 'integer', nullable: true })
  timezone_offset_minutes!: number | null;

  @Column({ type: 'geography', nullable: true })
  track!: Geography;

  @Column({ type: 'geography', nullable: true })
  detail_track!: Geography;

  // Where the activity took place, as a geography Point: the first GPS fix, or where a strength workout was done.
  @Column({ type: 'geography', nullable: true })
  location!: Geography;

  @Column({ type: 'vector', nullable: true })
  route_embedding!: Generated<string | null>;

  // What route matching compares, stored with the track so that a match does not read the tracks themselves:
  // where the track starts and ends, how long it is, and its shape as 65 evenly spaced points in metres.
  @Column({ type: 'geography', nullable: true })
  route_start!: Generated<string | null>;

  @Column({ type: 'geography', nullable: true })
  route_end!: Generated<string | null>;

  @Column({ type: 'double precision', nullable: true })
  route_length!: Generated<number | null>;

  @Column({ type: 'geometry', nullable: true })
  route_shape!: Generated<string | null>;

  @Column({ type: 'timestamp', nullable: true })
  metrics_computed_at!: Generated<Timestamp | null>;

  @Column({ type: 'timestamp', nullable: true })
  best_efforts_computed_at!: Generated<Timestamp | null>;

  @Column({ type: 'timestamp', nullable: true })
  route_matches_computed_at!: Generated<Timestamp | null>;

  @CreateDateColumn()
  created_at!: Generated<Timestamp>;

  @UpdateDateColumn()
  updated_at!: Generated<Timestamp>;
}
