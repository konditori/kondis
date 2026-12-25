import { describe, expect, it } from 'vitest';

import { StreamType } from 'src/enum';
import { buildActivityAnalysis, buildRoute } from 'src/utils/activity-details';

const analyze = (time: number[], distance: number[], others: Partial<Record<StreamType, number[]>> = {}) =>
  buildActivityAnalysis([
    { type: StreamType.Time, data: time },
    { type: StreamType.Distance, data: distance },
    ...Object.entries(others).map(([type, data]) => ({ type: type as StreamType, data })),
  ])!;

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

  it('omits analysis when the activity has no aligned time and distance streams', () => {
    expect(buildActivityAnalysis([{ type: StreamType.Distance, data: [0, 1000] }])).toBeNull();
  });

  it('takes the first time each kilometre is reached when the distance is reset', () => {
    const { splits } = analyze([0, 100, 200, 300, 400], [0, 1000, 500, 1500, 2500], {
      [StreamType.Altitude]: [0, 10, 20, 30, 40],
    });

    expect(splits.map(({ startTime, endTime, elevationChange }) => [startTime, endTime, elevationChange])).toEqual([
      [0, 100, 10],
      [100, 350, 25],
      [350, 400, 5],
    ]);
  });

  it('starts the first split at the first sample when that is above 0 m', () => {
    const { splits } = analyze([5, 305, 605, 755], [4, 1000, 2000, 2500]);

    expect(splits.map(({ distance, startTime, endTime }) => [distance, startTime, endTime])).toEqual([
      [996, 5, 305],
      [1000, 305, 605],
      [500, 605, 755],
    ]);
    // Also for a recording shorter than one split.
    expect(analyze([5, 105], [4, 304]).splits).toMatchObject([{ distance: 300, startTime: 5, endTime: 105 }]);
  });

  it('skips missing samples and leaves out a split whose end was never recorded', () => {
    const { splits } = analyze([0, 100, NaN, 300, 400, 500], [0, 1000, 1500, NaN, 2500, 3500], {
      [StreamType.Heartrate]: [100, NaN, 180, 120, 140, 160],
      [StreamType.Altitude]: [5, NaN, 5, 5, 6, 7],
    });

    expect(splits).toEqual([
      { distance: 1000, elapsedTime: 100, startTime: 0, endTime: 100, avgHr: 100, elevationChange: null },
      { distance: 500, elapsedTime: 50, startTime: 450, endTime: 500, avgHr: 160, elevationChange: 0.5 },
    ]);
  });

  it('averages over every sample in the time of a split when the clock goes backwards', () => {
    const { splits } = analyze([0, 100, 50, 150, 200], [0, 500, 600, 1000, 1200], {
      [StreamType.Heartrate]: [100, 110, 120, 130, 190],
    });

    expect(splits.map(({ startTime, endTime, avgHr }) => [startTime, endTime, avgHr])).toEqual([
      [0, 150, 115],
      [150, 200, 160],
    ]);
  });

  it('splits a recording with a bad GPS point, which adds thousands of kilometres', () => {
    const seconds = Array.from({ length: 14_400 }, (_, index) => index);
    const { splits } = analyze(
      seconds,
      seconds.map((second) => second * 7 + (second < 7200 ? 0 : 13_000_000)),
      { [StreamType.Altitude]: seconds, [StreamType.Heartrate]: seconds.map(() => 140) },
    );

    expect(splits).toHaveLength(13_101);
    expect(splits.every(({ avgHr }) => avgHr === 140 || avgHr === null)).toBe(true);
    expect(splits.at(-1)).toMatchObject({ endTime: 14_399, distance: 793 });
  });

  it('makes no splits of a distance no recording can have', () => {
    expect(analyze([0, 1], [3e11, 3e11 + 1]).splits).toEqual([]);
    expect(analyze([0, 1], [0, 3e11]).splits).toEqual([]);
  });

  it('rounds what it sends to what a sensor can measure and drops a heart rate of zero', () => {
    const streams = {
      [StreamType.Altitude]: [47.39999999999998, 54.200000000000045],
      [StreamType.Heartrate]: [0, 141.6],
      [StreamType.Latitude]: [57.669549314305186, -33.86881234],
      [StreamType.Longitude]: [11.974560049999, 151.20929551],
    };
    const { profile, route } = analyze([0, 1.25], [0, 2.4999999997], streams);

    expect(profile).toEqual([
      { time: 0, distance: 0, altitude: 47.4, heartRate: null },
      { time: 1.25, distance: 2.5, altitude: 54.2, heartRate: 142 },
    ]);
    const rounded = [
      { time: 0, coordinate: [11.97456, 57.669549] },
      { time: 1.25, coordinate: [151.209296, -33.868812] },
    ];
    expect(route).toEqual(rounded);
    expect(
      buildRoute([
        { type: StreamType.Time, data: [0, 1.25] },
        { type: StreamType.Latitude, data: streams[StreamType.Latitude] },
        { type: StreamType.Longitude, data: streams[StreamType.Longitude] },
      ]),
    ).toEqual(rounded);
  });
});
