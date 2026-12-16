import { FitBaseType, FitEncoder } from 'fit-file-parser';

import { FIT_SEMICIRCLES_PER_DEGREE } from 'src/constants';

/**
A small synthetic FIT file shaped like a Zwift ride: coordinates in a game world (Watopia sits in the
Pacific near the Solomon Islands), virtual altitude and distance, and power, cadence and heart rate,
but no speed field. Built in code so the tests need no binary asset.
*/

const MESG_FILE_ID = 0;
const MESG_SESSION = 18;
const MESG_RECORD = 20;
const MESG_DEVICE_INFO = 23;

// FIT profile values.
export const FIT_SPORT = { running: 1, cycling: 2, rowing: 15 } as const;
export const FIT_SUB_SPORT = { generic: 0, treadmill: 1, indoorCycling: 6, indoorRowing: 14, virtualActivity: 58 };
export const FIT_MANUFACTURER = { garmin: 1, development: 255, zwift: 260 } as const;

export const WATOPIA = { latitude: -11.64, longitude: 166.95 };

const field = (number: number, baseType: FitBaseType, size: number, value: number | Uint8Array) => ({
  number,
  baseType,
  size,
  value,
});
const enumField = (number: number, value: number) => field(number, FitBaseType.Enum, 1, value);
const uint8 = (number: number, value: number) => field(number, FitBaseType.Uint8, 1, value);
const uint16 = (number: number, value: number) => field(number, FitBaseType.Uint16, 2, value);
const uint32 = (number: number, value: number) => field(number, FitBaseType.Uint32, 4, value);
const sint32 = (number: number, value: number) => field(number, FitBaseType.Sint32, 4, value);
const string = (number: number, value: string) => {
  const bytes = FitEncoder.string(value);
  return field(number, FitBaseType.String, bytes.length, bytes);
};
const timestamp = (date: Date) => uint32(253, FitEncoder.toFitTimestamp(date));
const semicircles = (degrees: number) => Math.round(degrees * FIT_SEMICIRCLES_PER_DEGREE);

export type VirtualRideFitOptions = {
  startedAt?: Date;
  durationS?: number;
  sport?: number;
  subSport?: number;
  manufacturer?: number;
  productName?: string;
  // A second loop's offset in degrees, to draw a different route.
  routeOffset?: number;
};

export type VirtualRideSample = { power: number; cadence: number; heartRate: number; distance: number };

// One lap of a 2 km loop at 36 km/h, with two-minute intervals at 250 W and 150 W.
export const virtualRideSample = (second: number): VirtualRideSample => ({
  power: Math.floor(second / 120) % 2 === 0 ? 250 : 150,
  cadence: 90,
  heartRate: 130 + Math.round((second / 60) * 2),
  distance: second * 10,
});

export const buildVirtualRideFit = ({
  startedAt = new Date('2026-11-02T17:00:00.000Z'),
  durationS = 600,
  sport = FIT_SPORT.cycling,
  subSport = FIT_SUB_SPORT.virtualActivity,
  manufacturer = FIT_MANUFACTURER.zwift,
  productName,
  routeOffset = 0,
}: VirtualRideFitOptions = {}): Buffer => {
  const encoder = new FitEncoder();
  const at = (second: number) => new Date(startedAt.getTime() + second * 1000);

  encoder.writeMessage(MESG_FILE_ID, [
    enumField(0, 4), // type: activity
    uint16(1, manufacturer),
    uint16(2, 1), // product
    uint32(4, FitEncoder.toFitTimestamp(startedAt)), // time_created
    ...(productName ? [string(8, productName)] : []),
  ]);
  encoder.writeMessage(MESG_DEVICE_INFO, [
    timestamp(startedAt),
    uint8(0, 0), // device_index: creator
    uint16(2, manufacturer),
  ]);

  const radius = 0.009;
  for (let second = 0; second <= durationS; second++) {
    const sample = virtualRideSample(second);
    const angle = (sample.distance / 2000) * 2 * Math.PI;
    encoder.writeMessage(MESG_RECORD, [
      timestamp(at(second)),
      sint32(0, semicircles(WATOPIA.latitude + routeOffset + radius * Math.sin(angle))), // position_lat
      sint32(1, semicircles(WATOPIA.longitude + routeOffset + radius * Math.cos(angle))), // position_long
      uint16(2, Math.round((20 + 15 * Math.sin(angle) + 500) * 5)), // altitude, scale 5 offset 500
      uint8(3, sample.heartRate), // heart_rate
      uint8(4, sample.cadence), // cadence
      uint32(5, sample.distance * 100), // distance, scale 100
      uint16(7, sample.power), // power
    ]);
  }

  // Zwift writes the totals but leaves power and speed for the reader to work out from the records.
  encoder.writeMessage(MESG_SESSION, [
    timestamp(at(durationS)),
    uint32(2, FitEncoder.toFitTimestamp(startedAt)), // start_time
    enumField(5, sport),
    enumField(6, subSport),
    uint32(7, durationS * 1000), // total_elapsed_time, scale 1000
    uint32(8, durationS * 1000), // total_timer_time, scale 1000
    uint32(9, virtualRideSample(durationS).distance * 100), // total_distance, scale 100
  ]);

  return Buffer.from(encoder.close());
};
