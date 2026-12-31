import { Column } from 'src/schema/decorators';

export class ActivityMetricTable {
  @Column activity_id!: string;
  @Column elapsed_time!: number;
  @Column moving_time!: number | null;
  @Column distance!: number | null;
  @Column elevation_gain!: number | null;
  @Column elevation_loss!: number | null;
  @Column avg_speed!: number | null;
  @Column max_speed!: number | null;
  @Column avg_hr!: number | null;
  @Column max_hr!: number | null;
  @Column avg_cadence!: number | null;
  @Column max_cadence!: number | null;
  @Column avg_power!: number | null;
  @Column max_power!: number | null;
  @Column normalized_power!: number | null;
  @Column calories!: number | null;
}
