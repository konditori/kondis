import { describe, expect, it } from 'vitest';

import { FitBaseType } from 'fit-file-parser';
import { ActivityType, StreamType } from 'src/enum';
import { ConsoleLogger } from 'src/logger';
import { FitRepository } from 'src/repositories/fit.repository';
import type { FitMessages, ParsedActivity } from 'src/types';
import { computeRunningBestEfforts } from 'src/utils/best-effort';
import {
  fitField,
  FitParseError,
  fitScaledField,
  fitSport,
  fitTimestamp,
  parseFitMessages,
  parseFitStructure,
  recordingDevice,
  toSemicircles,
} from 'src/utils/fit';
import { buildVirtualRideFit, FIT_MANUFACTURER, FIT_SPORT, FIT_SUB_SPORT, WATOPIA } from 'test/utils/virtual-ride-fit';

const decodeFit = (contents: Buffer) => new FitRepository(new ConsoleLogger()).decode(contents);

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
    [ActivityType.VirtualRide, { sport: 2, subSport: 58 }],
    [ActivityType.VirtualRun, { sport: 1, subSport: 58 }],
    [ActivityType.VirtualRow, { sport: 15, subSport: 58 }],
  ])('maps %s to FIT sport values', (activityType, expected) => {
    expect(fitSport(activityType)).toEqual(expected);
  });

  it('defines a mapping for every activity type', () => {
    for (const activityType of Object.values(ActivityType)) {
      expect(fitSport(activityType)).toEqual({
        sport: expect.any(Number),
        subSport: expect.any(Number),
      });
    }
  });
});

describe('FIT sport round trip', () => {
  it.each([ActivityType.VirtualRide, ActivityType.VirtualRun, ActivityType.VirtualRow, ActivityType.Ride])(
    'reads %s back from the FIT sport it writes',
    (activityType) => {
      const { sport, subSport } = fitSport(activityType);
      const file = buildVirtualRideFit({ sport, subSport, manufacturer: FIT_MANUFACTURER.garmin });

      expect(parseFitStructure(decodeFit(file)).sport).toBe(activityType);
    },
  );

  it.each([
    [FIT_SPORT.cycling, FIT_SUB_SPORT.indoorCycling, ActivityType.Ride],
    [FIT_SPORT.running, FIT_SUB_SPORT.treadmill, ActivityType.Run],
    [FIT_SPORT.rowing, FIT_SUB_SPORT.indoorRowing, ActivityType.Rowing],
  ])('reads FIT sport %s with indoor sub-sport %s as %s', (sport, subSport, expected) => {
    const file = buildVirtualRideFit({ sport, subSport, manufacturer: FIT_MANUFACTURER.garmin });

    expect(parseFitStructure(decodeFit(file)).sport).toBe(expected);
  });

  it('reads a Zwift ride without the virtual sub-sport as a virtual ride', () => {
    const file = buildVirtualRideFit({ subSport: FIT_SUB_SPORT.generic, manufacturer: FIT_MANUFACTURER.zwift });

    expect(parseFitStructure(decodeFit(file)).sport).toBe(ActivityType.VirtualRide);
  });
});

describe('recordingDevice', () => {
  it.each([
    ['a Zwift file', { fileIdMesgs: [{ manufacturer: 'zwift', product: 1 }] }, 'Zwift'],
    [
      'a product name that leaves out the manufacturer',
      { fileIdMesgs: [{ manufacturer: 'garmin', product: 3843, productName: 'Edge 540' }] },
      'Garmin Edge 540',
    ],
    [
      'a product name that already has the manufacturer',
      { fileIdMesgs: [{ manufacturer: 'zwift', productName: 'Zwift Companion' }] },
      'Zwift Companion',
    ],
    ['a self-hosted server', { fileIdMesgs: [{ manufacturer: 'development', productName: 'zluggish' }] }, 'zluggish'],
    ['a manufacturer the FIT profile spells oddly', { fileIdMesgs: [{ manufacturer: 'wahoo_fitness' }] }, 'Wahoo'],
    ['a multi-word manufacturer', { fileIdMesgs: [{ manufacturer: 'the_hurt_box' }] }, 'The Hurt Box'],
    [
      "the creator's device_info when file_id has no name",
      {
        fileIdMesgs: [{ manufacturer: 'development' }],
        deviceInfoMesgs: [
          { deviceIndex: 1, productName: 'HRM-Pro' },
          { deviceIndex: 'creator', productName: 'zluggish' },
        ],
      },
      'zluggish',
    ],
    ['text with control characters', { fileIdMesgs: [{ productName: '  Zwift\u{0}\u{0} ' }] }, 'Zwift'],
  ])('names %s', (_, messages, expected) => {
    expect(recordingDevice(messages)).toBe(expected);
  });

  it.each([
    ['an unknown manufacturer number', { fileIdMesgs: [{ manufacturer: 9999, product: 1 }] }],
    ['a development build without a name', { fileIdMesgs: [{ manufacturer: 'development' }] }],
    ['a file without file_id', {}],
  ])('gives no name for %s', (_, messages) => {
    expect(recordingDevice(messages)).toBeNull();
  });

  it('caps a long product name', () => {
    expect(recordingDevice({ fileIdMesgs: [{ productName: 'x'.repeat(500) }] })).toHaveLength(80);
  });
});

describe('a virtual ride FIT file', () => {
  const parsed = parseFitMessages(decodeFit(buildVirtualRideFit({ durationS: 600 })));

  it('is a virtual ride recorded by Zwift', () => {
    expect(parsed.sport).toBe(ActivityType.VirtualRide);
    expect(parsed.recordingDevice).toBe('Zwift');
  });

  it('keeps the game-world coordinates in its streams', () => {
    expect(findStream(parsed, StreamType.Latitude)?.[0]).toBeCloseTo(WATOPIA.latitude, 2);
    expect(findStream(parsed, StreamType.Longitude)?.[0]).toBeCloseTo(WATOPIA.longitude + 0.009, 2);
  });

  it('has the distance, power and cadence a cyclist expects without a speed stream', () => {
    expect(findStream(parsed, StreamType.Speed)).toBeUndefined();
    expect(parsed).toMatchObject({
      distance: 6000,
      movingTime: 600,
      avgSpeed: 10,
      maxSpeed: null,
      // 361 seconds at 250 W and 240 at 150 W
      avgPower: 210,
      maxPower: 250,
      avgCadence: 90,
      maxCadence: 90,
      avgHr: 140,
    });
    expect(parsed.normalizedPower).toBeGreaterThan(parsed.avgPower!);
    expect(parsed.normalizedPower).toBeLessThan(250);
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

  it('creates fields with FIT byte sizes and scaled values', () => {
    expect(fitField(2, FitBaseType.Uint16, 12)).toEqual({
      number: 2,
      size: 2,
      baseType: FitBaseType.Uint16,
      value: 12,
    });
    expect(fitField(253, FitBaseType.Uint32, 12)).toMatchObject({ size: 4 });
    expect(fitScaledField(6, FitBaseType.Uint16, 2.3456, 1000)).toMatchObject({ value: 2346 });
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
