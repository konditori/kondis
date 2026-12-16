import { describe, expect, it } from 'vitest';

import { StreamType } from 'src/enum';
import { buildActivityAnalysis } from 'src/utils/activity-details';

describe('buildActivityAnalysis', () => {
  it('creates interpolated kilometre splits with heart rate and elevation', () => {
    const analysis = buildActivityAnalysis([
      { type: StreamType.Time, data: [0, 60, 120, 180] },
      { type: StreamType.Distance, data: [0, 500, 1000, 1500] },
      { type: StreamType.Altitude, data: [10, 15, 20, 25] },
      { type: StreamType.Heartrate, data: [100, 110, 120, 130] },
      { type: StreamType.Latitude, data: [57.7, 57.71, 57.72, 57.73] },
      { type: StreamType.Longitude, data: [11.9, 11.91, 11.92, 11.93] },
    ]);

    expect(analysis?.splits).toEqual([
      { distance: 1000, elapsedTime: 120, startTime: 0, endTime: 120, avgHr: 110, elevationChange: 10 },
      { distance: 500, elapsedTime: 60, startTime: 120, endTime: 180, avgHr: 125, elevationChange: 5 },
    ]);
    expect(analysis?.profile).toHaveLength(4);
    expect(analysis?.route).toHaveLength(4);
  });

  it('leaves the route out when asked, keeping splits and profile', () => {
    const analysis = buildActivityAnalysis(
      [
        { type: StreamType.Time, data: [0, 60, 120] },
        { type: StreamType.Distance, data: [0, 500, 1000] },
        { type: StreamType.Altitude, data: [10, 15, 20] },
        { type: StreamType.Latitude, data: [-11.64, -11.63, -11.62] },
        { type: StreamType.Longitude, data: [166.95, 166.96, 166.97] },
      ],
      { route: false },
    );

    expect(analysis?.route).toEqual([]);
    expect(analysis?.splits).toHaveLength(1);
    expect(analysis?.profile).toHaveLength(3);
  });

  it('smooths power over the last ten seconds of each profile point', () => {
    const seconds = Array.from({ length: 21 }, (_, second) => second);
    const analysis = buildActivityAnalysis([
      { type: StreamType.Time, data: seconds },
      { type: StreamType.Distance, data: seconds.map((second) => second * 10) },
      { type: StreamType.Altitude, data: seconds.map(() => 50) },
      { type: StreamType.Power, data: seconds.map((second) => (second < 10 ? 100 : second === 15 ? NaN : 300)) },
    ]);

    expect(analysis?.profile.map(({ power }) => power)).toEqual([
      ...Array.from({ length: 10 }, () => 100),
      // Seconds 1-10, then 2-11 and so on, skipping the missing sample at 15.
      120,
      140,
      160,
      180,
      200,
      211,
      233,
      256,
      278,
      300,
      300,
    ]);
  });

  it('gives null power where the activity has no power samples', () => {
    const analysis = buildActivityAnalysis([
      { type: StreamType.Time, data: [0, 1] },
      { type: StreamType.Distance, data: [0, 10] },
      { type: StreamType.Altitude, data: [5, 5] },
    ]);

    expect(analysis?.profile.map(({ power }) => power)).toEqual([null, null]);
  });

  it('omits analysis when the activity has no aligned time and distance streams', () => {
    expect(buildActivityAnalysis([{ type: StreamType.Distance, data: [0, 1000] }])).toBeNull();
  });
});
