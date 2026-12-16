import { FitBaseType, FitEncoder } from 'fit-file-parser';

import { FIT_SEMICIRCLES_PER_DEGREE } from 'src/constants';
import { ActivityType, StreamType } from 'src/enum';
import type {
  FitDeviceMesg,
  FitLapMesg,
  FitMessages,
  FitRecordMesg,
  ParsedActivity,
  ParsedActivityStructure,
  ParsedLap,
  ParsedStream,
} from 'src/types';
import { toActivityType } from 'src/utils/activity';
import {
  computeElevationChange,
  computeMovingTime,
  computeNormalizedPower,
  inferSampleInterval,
} from 'src/utils/activity-metrics';
import { haversineDistance } from 'src/utils/geo';
import { int, lastFinite, max, mean, num, roundOrNull } from 'src/utils/math';

const SEMICIRCLE_TO_DEGREES = 180 / 2 ** 31;

// FIT timestamps count seconds from 1989-12-31T00:00:00Z
const FIT_EPOCH_OFFSET_S = 631_065_600;

export type FitField = {
  number: number;
  size: number;
  baseType: FitBaseType;
  value: number;
};

export const fitField = (number: number, baseType: FitBaseType, value: number): FitField => ({
  number,
  size: baseType === FitBaseType.Uint32 || baseType === FitBaseType.Sint32 ? 4 : baseType >= 128 ? 2 : 1,
  baseType,
  value,
});

export const fitScaledField = (number: number, baseType: FitBaseType, value: number, scale: number): FitField =>
  fitField(number, baseType, Math.round(value * scale));

export const fitTimestamp = (date: Date): number => FitEncoder.toFitTimestamp(date);

export const toSemicircles = (degrees: number): number => Math.round(degrees * FIT_SEMICIRCLES_PER_DEGREE);

export type FitSport = { sport: number; subSport: number };

const FIT_SPORT_BY_ACTIVITY: Record<ActivityType, FitSport> = {
  alpine_ski: { sport: 13, subSport: 0 },
  backcountry_ski: { sport: 13, subSport: 37 },
  badminton: { sport: 0, subSport: 0 },
  basketball: { sport: 6, subSport: 0 },
  canoeing: { sport: 19, subSport: 0 },
  cricket: { sport: 0, subSport: 0 },
  cross_country_ski: { sport: 12, subSport: 0 },
  crossfit: { sport: 4, subSport: 23 },
  dance: { sport: 4, subSport: 23 },
  e_bike_ride: { sport: 21, subSport: 0 },
  elliptical: { sport: 4, subSport: 15 },
  e_mountain_bike_ride: { sport: 21, subSport: 8 },
  golf: { sport: 25, subSport: 0 },
  gravel_ride: { sport: 2, subSport: 11 },
  handcycle: { sport: 2, subSport: 12 },
  high_intensity_interval_training: { sport: 4, subSport: 26 },
  hike: { sport: 17, subSport: 0 },
  ice_skate: { sport: 0, subSport: 0 },
  inline_skate: { sport: 27, subSport: 0 },
  kayaking: { sport: 19, subSport: 0 },
  kitesurf: { sport: 35, subSport: 0 },
  mountain_bike_ride: { sport: 2, subSport: 8 },
  padel: { sport: 8, subSport: 0 },
  physical_therapy: { sport: 4, subSport: 23 },
  pickleball: { sport: 8, subSport: 0 },
  pilates: { sport: 4, subSport: 23 },
  racquetball: { sport: 8, subSport: 0 },
  ride: { sport: 2, subSport: 7 },
  rock_climbing: { sport: 28, subSport: 0 },
  roller_ski: { sport: 12, subSport: 0 },
  rowing: { sport: 15, subSport: 0 },
  run: { sport: 1, subSport: 0 },
  sail: { sport: 29, subSport: 0 },
  skateboard: { sport: 0, subSport: 0 },
  snowboard: { sport: 14, subSport: 0 },
  snowshoe: { sport: 39, subSport: 0 },
  soccer: { sport: 7, subSport: 0 },
  squash: { sport: 8, subSport: 0 },
  stair_stepper: { sport: 4, subSport: 16 },
  stand_up_paddling: { sport: 33, subSport: 0 },
  surfing: { sport: 34, subSport: 0 },
  swim: { sport: 5, subSport: 0 },
  table_tennis: { sport: 8, subSport: 0 },
  tennis: { sport: 8, subSport: 0 },
  trail_run: { sport: 1, subSport: 3 },
  velomobile: { sport: 2, subSport: 7 },
  // 58 is virtual_activity, which toActivityType reads back as the same virtual sport.
  virtual_ride: { sport: 2, subSport: 58 },
  virtual_row: { sport: 15, subSport: 58 },
  virtual_run: { sport: 1, subSport: 58 },
  volleyball: { sport: 0, subSport: 0 },
  walk: { sport: 11, subSport: 0 },
  weight_training: { sport: 4, subSport: 20 },
  wheelchair: { sport: 38, subSport: 0 },
  windsurf: { sport: 0, subSport: 0 },
  workout: { sport: 4, subSport: 23 },
  yoga: { sport: 4, subSport: 23 },
  other: { sport: 0, subSport: 0 },
};

export const fitSport = (activityType: ActivityType): FitSport => FIT_SPORT_BY_ACTIVITY[activityType];

export class FitParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FitParseError';
  }
}

export const toDate = (value?: Date | number | null): Date | null => {
  if (value === undefined || value === null) {
    return null;
  }
  if (value instanceof Date) {
    // Missing sample, return as NaN
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (!Number.isFinite(value)) {
    return null;
  }
  if (value > 1e12) {
    return new Date(value);
  }
  if (value > 1e9) {
    return new Date(value * 1000);
  }
  return new Date((value + FIT_EPOCH_OFFSET_S) * 1000);
};

export const toDegrees = (value?: number | null): number | null => {
  // Some .FIT converters pre-convert semicircles to degrees, but any value
  // outside the valid degree range must still be in semicircles
  const parsed = num(value);
  if (parsed === null) {
    return null;
  }
  return Math.abs(parsed) > 180 ? parsed * SEMICIRCLE_TO_DEGREES : parsed;
};

export const toName = (value?: string | number | null): string | null => {
  if (value === undefined || value === null) {
    return null;
  }
  return typeof value === 'string' ? value : String(value);
};

const heartRate = (value?: number | null): number | null => {
  const parsed = int(value);
  return parsed !== null && parsed > 0 ? parsed : null;
};

const EXTRACTORS: { type: StreamType; extract: (record: FitRecordMesg) => number | null }[] = [
  { type: StreamType.Latitude, extract: (record) => toDegrees(record.positionLat) },
  { type: StreamType.Longitude, extract: (record) => toDegrees(record.positionLong) },
  { type: StreamType.Altitude, extract: (record) => num(record.enhancedAltitude ?? record.altitude) },
  { type: StreamType.Distance, extract: (record) => num(record.distance) },
  { type: StreamType.Speed, extract: (record) => num(record.enhancedSpeed ?? record.speed) },
  { type: StreamType.Heartrate, extract: (record) => heartRate(record.heartRate) },
  { type: StreamType.Cadence, extract: (record) => int(record.cadence) },
  { type: StreamType.Power, extract: (record) => int(record.power) },
  { type: StreamType.Temperature, extract: (record) => num(record.temperature) },
];

const hasAnySample = (data: number[]): boolean => data.some((value) => Number.isFinite(value));

const isValidPosition = (latitude: number, longitude: number): boolean =>
  Number.isFinite(latitude) &&
  Number.isFinite(longitude) &&
  latitude >= -90 &&
  latitude <= 90 &&
  longitude >= -180 &&
  longitude <= 180;

const deriveDistanceFromPosition = (
  latitude: number[],
  longitude: number[],
  sessionDistance: number | null,
): number[] | undefined => {
  let previous: { latitude: number; longitude: number } | undefined;
  let totalDistance = 0;
  const distance = latitude.map((currentLatitude, index) => {
    const currentLongitude = longitude[index];
    if (!isValidPosition(currentLatitude, currentLongitude)) {
      return NaN;
    }

    if (previous) {
      totalDistance += haversineDistance(previous.latitude, previous.longitude, currentLatitude, currentLongitude);
    }
    previous = { latitude: currentLatitude, longitude: currentLongitude };
    return totalDistance;
  });

  if (!Number.isFinite(totalDistance) || totalDistance <= 0) {
    return;
  }

  // Device summaries are usually more accurate than a distance reconstructed from rounded
  // coordinates. Reconcile small GPS drift while refusing to stretch a partial or corrupt track.
  const reconciliationRatio = sessionDistance === null ? 1 : sessionDistance / totalDistance;
  const scale = reconciliationRatio >= 0.8 && reconciliationRatio <= 1.25 ? reconciliationRatio : 1;
  return distance.map((value) => (Number.isFinite(value) ? value * scale : NaN));
};

export const buildStreams = (records: FitRecordMesg[], startedAt: Date): ParsedStream[] => {
  const streams: ParsedStream[] = [];

  const time = records.map((record) => {
    const timestamp = toDate(record.timestamp);
    return timestamp === null ? NaN : (timestamp.getTime() - startedAt.getTime()) / 1000;
  });
  if (hasAnySample(time)) {
    streams.push({ type: StreamType.Time, data: time });
  }

  for (const { type, extract } of EXTRACTORS) {
    const data = records.map((record) => extract(record) ?? NaN);
    if (hasAnySample(data)) {
      streams.push({ type, data });
    }
  }

  return streams;
};

export const mapLap = (lap: FitLapMesg, index: number): ParsedLap => ({
  index,
  startedAt: toDate(lap.startTime),
  elapsedTimeS: int(lap.totalElapsedTime),
  movingTimeS: int(lap.totalTimerTime),
  distanceM: num(lap.totalDistance),
  avgHr: heartRate(lap.avgHeartRate),
  maxHr: heartRate(lap.maxHeartRate),
  avgPower: int(lap.avgPower),
  avgSpeedMps: num(lap.enhancedAvgSpeed ?? lap.avgSpeed),
});

const DEVICE_LABEL_MAX_LENGTH = 80;

// Profile names that read badly when only their first letters are capitalized.
const MANUFACTURER_LABELS: Record<string, string> = {
  concept2: 'Concept2',
  coros: 'COROS',
  wahoo_fitness: 'Wahoo',
};

// Manufacturer values that say nothing about the device.
const ANONYMOUS_MANUFACTURERS = new Set(['development', 'unknown', 'invalid']);

const cleanLabel = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  // FIT strings are NUL-padded, and a file is free to put any text here.
  const cleaned = value
    .replaceAll(/\p{Cc}/gu, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
  return cleaned === '' ? null : cleaned.slice(0, DEVICE_LABEL_MAX_LENGTH);
};

const manufacturerLabel = (manufacturer: FitDeviceMesg['manufacturer']): string | null => {
  // A number is a manufacturer the FIT profile does not know, so it cannot be named.
  if (typeof manufacturer !== 'string' || ANONYMOUS_MANUFACTURERS.has(manufacturer)) {
    return null;
  }
  return (
    MANUFACTURER_LABELS[manufacturer] ??
    cleanLabel(
      manufacturer
        .split('_')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' '),
    )
  );
};

const isCreator = (device: FitDeviceMesg): boolean => device.deviceIndex === 0 || device.deviceIndex === 'creator';

/**
A short label for what recorded a FIT file, from its file_id message and the creator's device_info.
The product name wins, with the manufacturer in front when the name leaves it out: "Garmin Edge 540",
"Zwift", or a self-hosted server's own name. Null when the file names neither.
*/
export const recordingDevice = (messages: FitMessages): string | null => {
  const fileId = messages.fileIdMesgs?.[0];
  const creator = messages.deviceInfoMesgs?.find((device) => isCreator(device));
  const product = cleanLabel(fileId?.productName) ?? cleanLabel(creator?.productName);
  const manufacturer = manufacturerLabel(fileId?.manufacturer) ?? manufacturerLabel(creator?.manufacturer);
  if (product && manufacturer && !product.toLowerCase().includes(manufacturer.toLowerCase())) {
    return `${manufacturer} ${product}`.slice(0, DEVICE_LABEL_MAX_LENGTH);
  }
  return product ?? manufacturer;
};

const manufacturerName = (messages: FitMessages): string | null => {
  const manufacturer = messages.fileIdMesgs?.[0]?.manufacturer;
  return typeof manufacturer === 'string' ? manufacturer : null;
};

export const parseFitStructure = (messages: FitMessages): ParsedActivityStructure => {
  const session = messages.sessionMesgs?.[0];
  const records = messages.recordMesgs ?? [];

  const startedAt = toDate(session?.startTime) ?? toDate(records[0]?.timestamp);
  if (startedAt === null) {
    throw new FitParseError('FIT file contains no session start time and no timestamped records');
  }

  const streams = buildStreams(records, startedAt);
  const streamData = (type: StreamType): number[] => streams.find((stream) => stream.type === type)?.data ?? [];
  const sessionDistance = num(session?.totalDistance);
  const distance = streamData(StreamType.Distance);
  if (!hasAnySample(distance)) {
    const derivedDistance = deriveDistanceFromPosition(
      streamData(StreamType.Latitude),
      streamData(StreamType.Longitude),
      sessionDistance,
    );
    if (derivedDistance) {
      streams.push({ type: StreamType.Distance, data: derivedDistance });
    }
  }

  return {
    sport: toActivityType(toName(session?.sport), toName(session?.subSport), manufacturerName(messages)),
    name: null,
    recordingDevice: recordingDevice(messages),
    startedAt,
    timezoneOffset: null,
    streams,
    laps: (messages.lapMesgs ?? []).map((lap, index) => mapLap(lap, index)),
  };
};

export const parseFitMessages = (messages: FitMessages): ParsedActivity => {
  const session = messages.sessionMesgs?.[0];
  const structure = parseFitStructure(messages);
  const streamData = (type: StreamType): number[] =>
    structure.streams.find((stream) => stream.type === type)?.data ?? [];

  const time = streamData(StreamType.Time);
  const altitude = streamData(StreamType.Altitude);
  const speed = streamData(StreamType.Speed);
  const power = streamData(StreamType.Power);
  const heartrate = streamData(StreamType.Heartrate);
  const cadence = streamData(StreamType.Cadence);
  const distance = streamData(StreamType.Distance);
  const sessionDistance = num(session?.totalDistance);

  const sampleIntervalS = inferSampleInterval(time);
  const elevation = computeElevationChange(altitude, { sampleIntervalS, smoothingWindowS: 90 });
  const finalTime = lastFinite(time);

  const elapsedTimeS = int(session?.totalElapsedTime) ?? (finalTime === undefined ? 0 : Math.round(finalTime));
  const movingTimeS = int(session?.totalTimerTime) ?? computeMovingTime(speed, time);
  const distanceM = sessionDistance ?? lastFinite(distance) ?? null;

  // Older devices record neither an average speed nor a speed stream, but distance and time
  // are nearly always present
  const derivedAvgSpeedMps =
    distanceM !== null && movingTimeS !== null && movingTimeS > 0 ? distanceM / movingTimeS : null;

  // If there is a session summary, use that. Otherwise derive this data from the streams.
  return {
    ...structure,
    elapsedTime: elapsedTimeS,
    movingTime: movingTimeS,
    distance: distanceM,
    elevationGain: num(session?.totalAscent) ?? (altitude.length > 0 ? elevation.gainM : null),
    elevationLoss: num(session?.totalDescent) ?? (altitude.length > 0 ? elevation.lossM : null),
    avgSpeed: num(session?.enhancedAvgSpeed ?? session?.avgSpeed) ?? mean(speed) ?? derivedAvgSpeedMps,
    maxSpeed: num(session?.enhancedMaxSpeed ?? session?.maxSpeed) ?? max(speed),
    avgHr: heartRate(session?.avgHeartRate) ?? roundOrNull(mean(heartrate)),
    maxHr: heartRate(session?.maxHeartRate) ?? roundOrNull(max(heartrate)),
    avgCadence: int(session?.avgCadence) ?? roundOrNull(mean(cadence)),
    maxCadence: int(session?.maxCadence) ?? roundOrNull(max(cadence)),
    avgPower: int(session?.avgPower) ?? roundOrNull(mean(power)),
    maxPower: int(session?.maxPower) ?? roundOrNull(max(power)),
    normalizedPower: int(session?.normalizedPower) ?? computeNormalizedPower(power, sampleIntervalS),
    calories: int(session?.totalCalories),
  };
};
