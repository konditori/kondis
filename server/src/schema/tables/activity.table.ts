import type { ColumnType, RawBuilder } from 'kysely';

import type { ActivityMapType, ActivityType } from 'src/enum';
import { Column, type Generated, type Timestamp } from 'src/schema/decorators';

type GeographyWrite = RawBuilder<unknown> | null | undefined;
type Geography = ColumnType<string | null, GeographyWrite, GeographyWrite>;

export class ActivityTable {
  @Column id!: Generated<string>;
  @Column upload_id!: string;
  @Column user_id!: string;
  @Column sport!: ActivityType;
  @Column name!: string | null;
  @Column description!: Generated<string | null>;
  @Column exclude_from_rankings!: Generated<boolean>;

  // Null follows the sport's default map type.
  @Column map_type!: Generated<ActivityMapType | null>;
  @Column tags!: Generated<string[]>;
  @Column revision!: Generated<number>;
  @Column started_at!: Timestamp;
  @Column timezone_offset_minutes!: number | null;
  @Column track!: Geography;
  @Column detail_track!: Geography;

  // Where the activity took place, as a geography Point: the first GPS fix, or where a strength workout was done.
  @Column location!: Geography;
  @Column route_embedding!: Generated<string | null>;

  // What route matching compares, stored with the track so that a match does not read the tracks themselves:
  // where the track starts and ends, how long it is, and its shape as 65 evenly spaced points in metres.
  @Column route_start!: Generated<string | null>;
  @Column route_end!: Generated<string | null>;
  @Column route_length!: Generated<number | null>;
  @Column route_shape!: Generated<string | null>;
  @Column metrics_computed_at!: Generated<Timestamp | null>;
  @Column best_efforts_computed_at!: Generated<Timestamp | null>;
  @Column route_matches_computed_at!: Generated<Timestamp | null>;
  @Column created_at!: Generated<Timestamp>;
  @Column updated_at!: Generated<Timestamp>;
}
