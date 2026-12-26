import { StreamType } from 'src/enum';

export type DetailStream = {
  type: StreamType;
  data: number[];
};

export type ActivitySplit = {
  distance: number;
  elapsedTime: number;
  startTime: number;
  endTime: number;
  avgHr: number | null;
  elevationChange: number | null;
};

export type ActivityProfilePoint = {
  distance: number;
  time: number;
  altitude: number;
  heartRate: number | null;
};

export type ActivityRoutePoint = {
  time: number;
  coordinate: [number, number];
};

export type ActivityAnalysis = {
  splits: ActivitySplit[];
  profile: ActivityProfilePoint[];
  route: ActivityRoutePoint[];
};

const PROFILE_SAMPLE_LIMIT = 1200;
const ROUTE_SAMPLE_LIMIT = 2400;
const KILOMETER = 1000;
// No recording is this long, and one broken distance must not claim memory for millions of splits.
const MAX_SPLIT_DISTANCE = 100_000 * KILOMETER;

/**
The streams buildRoute and buildActivityAnalysis read. Without the coordinates, the analysis has an empty route.
*/
export const ROUTE_STREAMS = [StreamType.Time, StreamType.Latitude, StreamType.Longitude] as const;
export const SPLIT_AND_PROFILE_STREAMS = [
  StreamType.Time,
  StreamType.Distance,
  StreamType.Altitude,
  StreamType.Heartrate,
] as const;
export const ANALYSIS_STREAMS = [...SPLIT_AND_PROFILE_STREAMS, StreamType.Latitude, StreamType.Longitude] as const;

const stream = (streams: DetailStream[], type: StreamType): number[] =>
  streams.find((candidate) => candidate.type === type)?.data ?? [];

const downsample = <T>(points: T[], limit: number): T[] => {
  if (points.length <= limit) {
    return points;
  }

  const sampled: T[] = [];
  const step = (points.length - 1) / (limit - 1);
  for (let sample = 0; sample < limit; sample++) {
    sampled.push(points[Math.round(sample * step)]!);
  }
  return sampled;
};

// What is sent is rounded, to digits no sensor measures: a tenth of a metre for a position, a centimetre for
// distance and altitude. The rest is noise, which takes up room and hardly compresses.
export const roundCoordinate = (degrees: number): number => Math.round(degrees * 1e6) / 1e6;
const roundMeters = (meters: number): number => Math.round(meters * 100) / 100;

const roundHeartRate = (value: number | undefined): number | null => {
  const beats = Math.round(value ?? NaN);
  return beats > 0 ? beats : null;
};

/**
The value at `x` on the line from (x0, y0) to (x1, y1).
*/
const interpolate = (x: number, x0: number, x1: number, y0: number, y1: number): number =>
  x1 === x0 ? y1 : y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);

const isAscending = (values: number[]): boolean =>
  values.every((value, index) => Number.isFinite(value) && (index === 0 || value >= values[index - 1]));

/**
The first index whose value is at least `target`, in ascending values.
*/
const lowerBound = (values: number[], target: number): number => {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (values[middle] < target) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
};

/**
The number of the first whole kilometre at or after `distance`.
*/
const kilometerFrom = (distance: number): number => {
  const kilometer = Math.max(0, Math.ceil(distance / KILOMETER));
  // The division can round down to a whole number.
  return kilometer * KILOMETER < distance ? kilometer + 1 : kilometer;
};

/**
The first sample of a recording that starts inside the first kilometre but above 0 m. Many devices write their first
sample a few metres in, and nothing in such a recording passes 0.
*/
const lateStart = (time: number[], distance: number[]): { time: number; distance: number } | undefined => {
  const index = distance.findIndex((value, at) => Number.isFinite(value) && Number.isFinite(time[at]));
  return distance[index] > 0 && distance[index] < KILOMETER
    ? { time: time[index], distance: distance[index] }
    : undefined;
};

/**
When each split starts and the last one ends: the time every whole kilometre before `finalDistance`, and then
`finalDistance` itself, is first reached. `firstTime` starts the first split when no sample is at 0 m. One pass over
the recording, however many splits there are, because a single bad GPS point can add thousands of kilometres.
*/
const splitTimes = (
  time: number[],
  distance: number[],
  finalDistance: number,
  firstTime: number | undefined,
): (number | undefined)[] => {
  const splitCount = kilometerFrom(finalDistance);
  const times = Array.from<number | undefined>({ length: splitCount + 1 });
  times[0] = firstTime;
  for (let index = 1; index < Math.min(time.length, distance.length); index++) {
    const beforeDistance = distance[index - 1];
    const afterDistance = distance[index];
    const beforeTime = time[index - 1];
    const afterTime = time[index];
    if (
      !Number.isFinite(beforeDistance) ||
      !Number.isFinite(afterDistance) ||
      !Number.isFinite(beforeTime) ||
      !Number.isFinite(afterTime) ||
      afterDistance < beforeDistance
    ) {
      continue;
    }
    for (let split = kilometerFrom(beforeDistance); split < splitCount && split * KILOMETER <= afterDistance; split++) {
      times[split] ??= interpolate(split * KILOMETER, beforeDistance, afterDistance, beforeTime, afterTime);
    }
    if (finalDistance >= beforeDistance && finalDistance <= afterDistance) {
      times[splitCount] ??= interpolate(finalDistance, beforeDistance, afterDistance, beforeTime, afterTime);
    }
  }
  return times;
};

// With ascending times the two below start at the sample they need and stop after the last one; otherwise they have
// to look at every sample.
const interpolateAtTime = (time: number[], values: number[], targetTime: number, ascending: boolean): number | null => {
  const length = Math.min(time.length, values.length);
  for (let index = ascending ? Math.max(1, lowerBound(time, targetTime)) : 1; index < length; index++) {
    const beforeTime = time[index - 1];
    const afterTime = time[index];
    const beforeValue = values[index - 1];
    const afterValue = values[index];
    if (ascending && beforeTime > targetTime) {
      break;
    }
    if (
      !Number.isFinite(beforeTime) ||
      !Number.isFinite(afterTime) ||
      !Number.isFinite(beforeValue) ||
      !Number.isFinite(afterValue) ||
      targetTime < beforeTime ||
      targetTime > afterTime
    ) {
      continue;
    }
    return interpolate(targetTime, beforeTime, afterTime, beforeValue, afterValue);
  }
  return null;
};

const averageHeartRate = (
  time: number[],
  heartrate: number[],
  startTime: number,
  endTime: number,
  ascending: boolean,
): number | null => {
  const length = Math.min(time.length, heartrate.length);
  let total = 0;
  let count = 0;
  for (let index = ascending ? lowerBound(time, startTime) : 0; index < length; index++) {
    if (ascending && time[index] > endTime) {
      break;
    }
    if (time[index] >= startTime && time[index] <= endTime && Number.isFinite(heartrate[index])) {
      total += heartrate[index];
      count += 1;
    }
  }
  return count === 0 ? null : roundHeartRate(total / count);
};

const buildSplits = (time: number[], distance: number[], heartrate: number[], altitude: number[]): ActivitySplit[] => {
  const finalDistance = distance.findLast((element) => Number.isFinite(element));
  if (finalDistance === undefined || finalDistance <= 0 || finalDistance > MAX_SPLIT_DISTANCE) {
    return [];
  }

  const ascending = isAscending(time);
  const start = lateStart(time, distance);
  const times = splitTimes(time, distance, finalDistance, start?.time);
  const splits: ActivitySplit[] = [];
  for (let split = 0; split < times.length - 1; split++) {
    const startTime = times[split];
    const endTime = times[split + 1];
    if (startTime === undefined || endTime === undefined || endTime <= startTime) {
      continue;
    }

    const startDistance = split * KILOMETER;
    const startAltitude = interpolateAtTime(time, altitude, startTime, ascending);
    const endAltitude = interpolateAtTime(time, altitude, endTime, ascending);
    splits.push({
      distance: Math.min(startDistance + KILOMETER, finalDistance) - Math.max(startDistance, start?.distance ?? 0),
      elapsedTime: endTime - startTime,
      startTime,
      endTime,
      avgHr: averageHeartRate(time, heartrate, startTime, endTime, ascending),
      elevationChange: startAltitude === null || endAltitude === null ? null : endAltitude - startAltitude,
    });
  }
  return splits;
};

const isCoordinate = (latitude: number | undefined, longitude: number | undefined): boolean =>
  latitude !== undefined &&
  longitude !== undefined &&
  Number.isFinite(latitude) &&
  Number.isFinite(longitude) &&
  latitude >= -90 &&
  latitude <= 90 &&
  longitude >= -180 &&
  longitude <= 180;

/**
Downsampled GPS points with their elapsed time, for a heatmap of where the time went.
*/
export const buildRoute = (streams: DetailStream[]): ActivityRoutePoint[] => {
  const time = stream(streams, StreamType.Time);
  const latitude = stream(streams, StreamType.Latitude);
  const longitude = stream(streams, StreamType.Longitude);
  const samples: number[] = [];
  for (let index = 0; index < time.length; index++) {
    if (Number.isFinite(time[index]) && isCoordinate(latitude[index], longitude[index])) {
      samples.push(index);
    }
  }
  return routeAt(samples, time, latitude, longitude);
};

const routeAt = (samples: number[], time: number[], latitude: number[], longitude: number[]): ActivityRoutePoint[] =>
  downsample(samples, ROUTE_SAMPLE_LIMIT).map((index) => ({
    time: time[index],
    coordinate: [roundCoordinate(longitude[index]), roundCoordinate(latitude[index])],
  }));

export const buildActivityAnalysis = (streams: DetailStream[]): ActivityAnalysis | null => {
  const time = stream(streams, StreamType.Time);
  const distance = stream(streams, StreamType.Distance);
  if (time.length === 0 || distance.length === 0) {
    return null;
  }

  const altitude = stream(streams, StreamType.Altitude);
  const heartrate = stream(streams, StreamType.Heartrate);
  const latitude = stream(streams, StreamType.Latitude);
  const longitude = stream(streams, StreamType.Longitude);
  const profile: number[] = [];
  const route: number[] = [];
  const length = Math.min(time.length, distance.length);

  for (let index = 0; index < length; index++) {
    if (!Number.isFinite(time[index]) || !Number.isFinite(distance[index])) {
      continue;
    }
    if (Number.isFinite(altitude[index])) {
      profile.push(index);
    }
    if (isCoordinate(latitude[index], longitude[index])) {
      route.push(index);
    }
  }

  return {
    splits: buildSplits(time, distance, heartrate, altitude),
    profile: downsample(profile, PROFILE_SAMPLE_LIMIT).map((index) => ({
      time: time[index],
      distance: roundMeters(distance[index]),
      altitude: roundMeters(altitude[index]),
      heartRate: roundHeartRate(heartrate[index]),
    })),
    route: routeAt(route, time, latitude, longitude),
  };
};
