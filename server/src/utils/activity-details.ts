import { StreamType } from 'src/enum';
import { roundOrNull } from 'src/utils/math';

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
  // Watts averaged over the seconds before the point, since raw power swings too much to read.
  power: number | null;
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
const POWER_SMOOTHING_S = 10;
const ROUTE_SAMPLE_LIMIT = 2400;
const KILOMETER = 1000;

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

const interpolateAtDistance = (time: number[], distance: number[], targetDistance: number): number | null => {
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
      afterDistance < beforeDistance ||
      targetDistance < beforeDistance ||
      targetDistance > afterDistance
    ) {
      continue;
    }
    if (afterDistance === beforeDistance) {
      return afterTime;
    }
    const ratio = (targetDistance - beforeDistance) / (afterDistance - beforeDistance);
    return beforeTime + ratio * (afterTime - beforeTime);
  }
  return null;
};

const interpolateAtTime = (time: number[], values: number[], targetTime: number): number | null => {
  for (let index = 1; index < Math.min(time.length, values.length); index++) {
    const beforeTime = time[index - 1];
    const afterTime = time[index];
    const beforeValue = values[index - 1];
    const afterValue = values[index];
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
    if (afterTime === beforeTime) {
      return afterValue;
    }
    const ratio = (targetTime - beforeTime) / (afterTime - beforeTime);
    return beforeValue + ratio * (afterValue - beforeValue);
  }
  return null;
};

const averageInTimeRange = (time: number[], values: number[], startTime: number, endTime: number): number | null => {
  const included: number[] = [];
  for (let index = 0; index < Math.min(time.length, values.length); index++) {
    if (time[index] >= startTime && time[index] <= endTime && Number.isFinite(values[index])) {
      included.push(values[index]);
    }
  }
  if (included.length === 0) {
    return null;
  }
  return Math.round(included.reduce((total, value) => total + value, 0) / included.length);
};

const buildSplits = (time: number[], distance: number[], heartrate: number[], altitude: number[]): ActivitySplit[] => {
  const finalDistance = distance.findLast((element) => Number.isFinite(element));
  if (finalDistance === undefined || !Number.isFinite(finalDistance) || finalDistance <= 0) {
    return [];
  }

  const splits: ActivitySplit[] = [];
  for (let startDistance = 0; startDistance < finalDistance; startDistance += KILOMETER) {
    const endDistance = Math.min(startDistance + KILOMETER, finalDistance);
    const startTime = interpolateAtDistance(time, distance, startDistance);
    const endTime = interpolateAtDistance(time, distance, endDistance);
    if (startTime === null || endTime === null || endTime <= startTime) {
      continue;
    }

    const startAltitude = interpolateAtTime(time, altitude, startTime);
    const endAltitude = interpolateAtTime(time, altitude, endTime);
    splits.push({
      distance: endDistance - startDistance,
      elapsedTime: endTime - startTime,
      startTime,
      endTime,
      avgHr: averageInTimeRange(time, heartrate, startTime, endTime),
      elevationChange: startAltitude === null || endAltitude === null ? null : endAltitude - startAltitude,
    });
  }
  return splits;
};

/**
Downsampled GPS points with their elapsed time, for a heatmap of where the time went.
*/
export const buildRoute = (streams: DetailStream[]): ActivityRoutePoint[] => {
  const time = stream(streams, StreamType.Time);
  const latitude = stream(streams, StreamType.Latitude);
  const longitude = stream(streams, StreamType.Longitude);
  const route: ActivityRoutePoint[] = [];
  for (let index = 0; index < time.length; index++) {
    if (Number.isFinite(time[index]) && isCoordinate(latitude[index], longitude[index])) {
      route.push({ time: time[index], coordinate: [longitude[index], latitude[index]] });
    }
  }
  return downsample(route, ROUTE_SAMPLE_LIMIT);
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
The mean of the finite samples in the trailing window that ends at each sample, or null where there are none.
*/
const trailingMean = (time: number[], values: number[], windowS: number): (number | null)[] => {
  const means: (number | null)[] = [];
  let start = 0;
  let total = 0;
  let count = 0;
  for (let index = 0; index < Math.min(time.length, values.length); index++) {
    if (Number.isFinite(values[index])) {
      total += values[index];
      count++;
    }
    while (start < index && !(time[index] - time[start] < windowS)) {
      if (Number.isFinite(values[start])) {
        total -= values[start];
        count--;
      }
      start++;
    }
    means.push(count === 0 ? null : total / count);
  }
  return means;
};

export const buildActivityAnalysis = (
  streams: DetailStream[],
  // A virtual activity leaves the route out: its coordinates are in a game world.
  { route: includeRoute = true }: { route?: boolean } = {},
): ActivityAnalysis | null => {
  const time = stream(streams, StreamType.Time);
  const distance = stream(streams, StreamType.Distance);
  if (time.length === 0 || distance.length === 0) {
    return null;
  }

  const altitude = stream(streams, StreamType.Altitude);
  const heartrate = stream(streams, StreamType.Heartrate);
  const power = trailingMean(time, stream(streams, StreamType.Power), POWER_SMOOTHING_S);
  const latitude = includeRoute ? stream(streams, StreamType.Latitude) : [];
  const longitude = includeRoute ? stream(streams, StreamType.Longitude) : [];
  const profile: ActivityProfilePoint[] = [];
  const route: ActivityRoutePoint[] = [];
  const length = Math.min(time.length, distance.length);

  for (let index = 0; index < length; index++) {
    if (!Number.isFinite(time[index]) || !Number.isFinite(distance[index])) {
      continue;
    }
    if (Number.isFinite(altitude[index])) {
      profile.push({
        time: time[index],
        distance: distance[index],
        altitude: altitude[index],
        heartRate: Number.isFinite(heartrate[index]) ? Math.round(heartrate[index]) : null,
        power: roundOrNull(power[index] ?? null),
      });
    }
    if (isCoordinate(latitude[index], longitude[index])) {
      route.push({ time: time[index], coordinate: [longitude[index], latitude[index]] });
    }
  }

  return {
    splits: buildSplits(time, distance, heartrate, altitude),
    profile: downsample(profile, PROFILE_SAMPLE_LIMIT),
    route: downsample(route, ROUTE_SAMPLE_LIMIT),
  };
};
