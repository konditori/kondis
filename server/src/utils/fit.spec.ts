import { describe, expect, it } from 'vitest';

import { ActivityType, StreamType } from 'src/enum';
import type { FitMessages, ParsedActivity } from 'src/types';
import { computeRunningBestEfforts } from 'src/utils/best-effort';
import { FitParseError, fitSport, fitTimestamp, parseFitMessages, toSemicircles } from 'src/utils/fit';

const START = new Date('2015-06-22T08:00:00.000Z');
const at = (offsetS: number) => new Date(START.getTime() + offsetS * 1000);

// ~58.67N, ~11.73E in semicircles, which is how FIT stores position.
const LAT_SEMICIRCLES = 700_000_000;
const LON_SEMICIRCLES = 140_000_000;

const findStream = (activity: ParsedActivity, type: StreamType): number[] | undefined =>
  activity.streams.find((stream) => stream.type === type)?.data;

describe('fitSport', () => {
  it.each([
    [ActivityType.Run, { sport: 1, subSport: 0 }],
    [ActivityType.TrailRun, { sport: 1, subSport: 3 }],
    [ActivityType.Ride, { sport: 2, subSport: 7 }],
    [ActivityType.GravelRide, { sport: 2, subSport: 11 }],
    [ActivityType.Swim, { sport: 5, subSport: 0 }],
    [ActivityType.WeightTraining, { sport: 4, subSport: 20 }],
    [ActivityType.VirtualRun, { sport: 1, subSport: 1 }],
  ])('maps %s to FIT sport values', (activityType, expected) => {
    expect(fitSport(activityType)).toEqual(expected);
  });
});

describe('FIT encoding helpers', () => {
  it('encodes timestamps from the FIT epoch', () => {
    expect(fitTimestamp(new Date('1989-12-31T00:00:00.000Z'))).toBe(0);
    expect(fitTimestamp(new Date('1990-01-01T00:00:00.000Z'))).toBe(86_400);
  });

  it.each([
    [0, 0],
    [59.329199, 707_824_915],
    [-122.4194, -1_460_520_332],
  ])('converts %s degrees to FIT semicircles', (degrees, expected) => {
    expect(toSemicircles(degrees)).toBe(expected);
  });
});

describe('parseFitMessages', () => {
  it('prefers device session summaries over stream-derived values', () => {
    const messages: FitMessages = {
      sessionMesgs: [
        {
          sport: 'running',
          subSport: 'road',
          startTime: START,
          totalElapsedTime: 3600,
          totalTimerTime: 3500,
          totalDistance: 10_000,
          totalAscent: 120,
          totalDescent: 110,
          avgSpeed: 2.8,
          maxSpeed: 4.1,
          avgHeartRate: 150,
          maxHeartRate: 175,
          totalCalories: 700,
        },
      ],
      recordMesgs: [
        { timestamp: at(0), altitude: 10, heartRate: 120 },
        { timestamp: at(1), altitude: 40, heartRate: 130 },
      ],
    };

    const parsed = parseFitMessages(messages);

    expect(parsed.sport).toBe('run');
    expect(parsed.startedAt.toISOString()).toBe(START.toISOString());
    expect(parsed.elapsedTime).toBe(3600);
    expect(parsed.movingTime).toBe(3500);
    expect(parsed.distance).toBe(10_000);
    expect(parsed.calories).toBe(700);
    expect(parsed.avgHr).toBe(150);
    expect(parsed.elevationGain).toBe(120);
  });

  describe('with several sessions', () => {
    const leg = (sport: string, from: number, seconds: number, distance: number, rest: object = {}) => ({
      sport,
      startTime: at(from),
      totalElapsedTime: seconds,
      totalTimerTime: seconds - 10,
      totalDistance: distance,
      totalCalories: distance / 10,
      avgHeartRate: 100,
      maxHeartRate: 110,
      ...rest,
    });
    const triathlon: FitMessages = {
      sessionMesgs: [
        leg('swimming', 0, 600, 750),
        leg('transition', 600, 60, 50),
        leg('cycling', 660, 1800, 20_000, { totalAscent: 100, totalDescent: 90 }),
        leg('running', 2460, 1200, 5000, { totalAscent: 20, totalDescent: 25 }),
      ],
      recordMesgs: [
        { timestamp: at(0), distance: 0, heartRate: 120 },
        { timestamp: at(600), distance: 750, heartRate: 130 },
        { timestamp: at(660), distance: 800, heartRate: 140 },
        { timestamp: at(2460), distance: 20_800, heartRate: 150 },
        { timestamp: at(3660), distance: 25_800, heartRate: 180 },
      ],
    };

    it('makes one activity with the totals of the whole race', () => {
      expect(parseFitMessages(triathlon)).toMatchObject({
        sport: 'other',
        startedAt: START,
        elapsedTime: 3660,
        movingTime: 3620,
        distance: 25_800,
        elevationGain: 120,
        elevationLoss: 115,
        avgSpeed: 25_800 / 3620,
        avgHr: 144,
        maxHr: 180,
        calories: 2580,
      });
    });

    it('goes on counting distance when the device starts again at zero for a leg', () => {
      const distances = [0, 749.5, 749, 0, 50, 0, 20_000];
      const parsed = parseFitMessages({
        ...triathlon,
        recordMesgs: distances.map((distance, index) => ({ timestamp: at(index), distance })),
      });

      expect(findStream(parsed, StreamType.Distance)).toEqual([0, 749.5, 749, 749, 799, 799, 20_799]);
    });

    it('keeps the sport when every leg has the same', () => {
      const sessionMesgs = [leg('cycling', 0, 600, 5000), leg('cycling', 900, 600, 5000)];

      expect(parseFitMessages({ sessionMesgs })).toMatchObject({ sport: 'ride', elapsedTime: 1500, distance: 10_000 });
    });

    it('counts a session that was written twice once', () => {
      const session = leg('running', 0, 1200, 5000);

      expect(parseFitMessages({ sessionMesgs: [session, session] })).toEqual(
        parseFitMessages({ sessionMesgs: [session] }),
      );
    });
  });

  it('converts position from semicircles to degrees', () => {
    const parsed = parseFitMessages({
      recordMesgs: [
        { timestamp: at(0), positionLat: LAT_SEMICIRCLES, positionLong: LON_SEMICIRCLES },
        { timestamp: at(1), positionLat: LAT_SEMICIRCLES, positionLong: LON_SEMICIRCLES },
      ],
    });

    expect(findStream(parsed, StreamType.Latitude)?.[0]).toBeCloseTo(58.673, 2);
    expect(findStream(parsed, StreamType.Longitude)?.[0]).toBeCloseTo(11.735, 2);
  });

  it('leaves already-converted degrees untouched', () => {
    const parsed = parseFitMessages({
      recordMesgs: [
        { timestamp: at(0), positionLat: 58.673, positionLong: 11.735 },
        { timestamp: at(1), positionLat: 58.674, positionLong: 11.736 },
      ],
    });

    expect(findStream(parsed, StreamType.Latitude)?.[0]).toBeCloseTo(58.673, 3);
  });

  it('derives a cumulative distance stream from positions when FIT records omit distance', () => {
    const parsed = parseFitMessages({
      sessionMesgs: [{ startTime: START, totalElapsedTime: 100, totalDistance: 1000 }],
      recordMesgs: [
        { timestamp: at(0), positionLat: 0, positionLong: 0 },
        { timestamp: at(50), positionLat: 0, positionLong: 0.0045 },
        { timestamp: at(100), positionLat: 0, positionLong: 0.009 },
      ],
    });

    const distance = findStream(parsed, StreamType.Distance);
    expect(distance).toHaveLength(3);
    expect(distance?.[0]).toBe(0);
    expect(distance?.[1]).toBeCloseTo(500, 5);
    expect(distance?.[2]).toBeCloseTo(1000, 5);
    expect(computeRunningBestEfforts(distance!, findStream(parsed, StreamType.Time)!).map(({ type }) => type)).toEqual([
      '400m',
      '1k',
      'half_mile',
    ]);
  });

  it('keeps a device-recorded distance stream instead of deriving one from positions', () => {
    const parsed = parseFitMessages({
      sessionMesgs: [{ startTime: START, totalElapsedTime: 100, totalDistance: 250 }],
      recordMesgs: [
        { timestamp: at(0), positionLat: 0, positionLong: 0, distance: 0 },
        { timestamp: at(100), positionLat: 0, positionLong: 0.002, distance: 200 },
      ],
    });

    expect(findStream(parsed, StreamType.Distance)).toEqual([0, 200]);
  });

  it('derives summary values from streams when there is no session message', () => {
    const parsed = parseFitMessages({
      recordMesgs: [
        { timestamp: at(0), altitude: 100, distance: 0, speed: 0, heartRate: 100 },
        { timestamp: at(30), altitude: 110, distance: 3, speed: 3, heartRate: 140 },
        { timestamp: at(60), altitude: 105, distance: 6, speed: 3, heartRate: 160 },
      ],
    });

    expect(parsed.sport).toBe('other');
    expect(parsed.startedAt.toISOString()).toBe(START.toISOString());
    expect(parsed.elapsedTime).toBe(60);
    expect(parsed.distance).toBe(6);
    expect(parsed.elevationGain).toBe(5);
    expect(parsed.elevationLoss).toBe(0);
    expect(parsed.avgHr).toBe(133);
    expect(parsed.maxHr).toBe(160);
  });

  it('treats zero heart-rate values as missing sensor data', () => {
    const parsed = parseFitMessages({
      sessionMesgs: [{ startTime: START, totalElapsedTime: 60, avgHeartRate: 0, maxHeartRate: 0 }],
      recordMesgs: [
        { timestamp: at(0), heartRate: 0 },
        { timestamp: at(60), heartRate: 0 },
      ],
    });

    expect(findStream(parsed, StreamType.Heartrate)).toBeUndefined();
    expect(parsed.avgHr).toBeNull();
    expect(parsed.maxHr).toBeNull();
  });

  it('derives average speed from distance and time when the device recorded neither', () => {
    const parsed = parseFitMessages({
      sessionMesgs: [{ startTime: START, totalElapsedTime: 100, totalTimerTime: 100, totalDistance: 250 }],
      recordMesgs: [{ timestamp: at(0) }, { timestamp: at(100) }],
    });

    expect(parsed.avgSpeed).toBeCloseTo(2.5, 5);
  });

  it('builds a time stream in seconds relative to the start', () => {
    const parsed = parseFitMessages({
      recordMesgs: [{ timestamp: at(0) }, { timestamp: at(1) }, { timestamp: at(10) }],
    });

    expect(findStream(parsed, StreamType.Time)).toEqual([0, 1, 10]);
  });

  it('keeps streams index-aligned by padding gaps with NaN', () => {
    const parsed = parseFitMessages({
      recordMesgs: [
        { timestamp: at(0), heartRate: 120, power: 200 },
        { timestamp: at(1), heartRate: 130 },
        { timestamp: at(2), heartRate: 140, power: 210 },
      ],
    });

    const power = findStream(parsed, StreamType.Power);
    const heartrate = findStream(parsed, StreamType.Heartrate);

    expect(power).toHaveLength(3);
    expect(heartrate).toHaveLength(3);
    expect(power?.[0]).toBe(200);
    expect(Number.isNaN(power?.[1] as number)).toBe(true);
    expect(power?.[2]).toBe(210);
  });

  it('omits streams that have no samples at all', () => {
    const parsed = parseFitMessages({
      recordMesgs: [{ timestamp: at(0), heartRate: 120 }],
    });

    expect(findStream(parsed, StreamType.Heartrate)).toBeDefined();
    expect(findStream(parsed, StreamType.Power)).toBeUndefined();
    expect(findStream(parsed, StreamType.Latitude)).toBeUndefined();
  });

  it('accepts raw FIT epoch seconds as well as Date objects', () => {
    const fitSeconds = START.getTime() / 1000 - 631_065_600;
    const parsed = parseFitMessages({ recordMesgs: [{ timestamp: fitSeconds }] });

    expect(parsed.startedAt.toISOString()).toBe(START.toISOString());
  });

  it('maps laps with a zero-based index', () => {
    const parsed = parseFitMessages({
      sessionMesgs: [{ startTime: START, totalElapsedTime: 3600 }],
      lapMesgs: [
        { startTime: START, totalElapsedTime: 1800, totalDistance: 5000, avgHeartRate: 148 },
        { startTime: at(1800), totalElapsedTime: 1800, totalDistance: 5000, avgHeartRate: 155 },
      ],
    });

    expect(parsed.laps).toHaveLength(2);
    expect(parsed.laps[0].index).toBe(0);
    expect(parsed.laps[1].index).toBe(1);
    expect(parsed.laps[1].avgHr).toBe(155);
    expect(parsed.laps[1].distanceM).toBe(5000);
  });

  it('rejects a file with no usable timestamp', () => {
    expect(() => parseFitMessages({ recordMesgs: [{ heartRate: 120 }] })).toThrow(FitParseError);
    expect(() => parseFitMessages({})).toThrow(FitParseError);
  });
});
