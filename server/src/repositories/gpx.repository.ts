import type { FitLapMesg, FitMessages, FitRecordMesg, GpxDocument, GpxPoint, GpxSegment } from 'src/types';
import { haversineDistance } from 'src/utils/geo';
import { asArray, asRecord, firstObject, normalizeSport, toDate, toInteger, toNumber } from 'src/utils/parser';
import { parseXml } from 'src/utils/xml';

export class GpxDecodeError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'GpxDecodeError';
  }
}

export class GpxRepository {
  decode(contents: Buffer): FitMessages {
    const xml = contents.toString('utf8').trim();
    if (xml.length === 0) {
      throw new GpxDecodeError('File is not a valid GPX file: empty file');
    }

    let raw: unknown;
    try {
      raw = parseXml(xml);
    } catch (error) {
      throw new GpxDecodeError('File is not a valid GPX file: malformed XML', { cause: error });
    }

    const gpx = this.getDocument(raw);
    const segments = this.getSegments(gpx);
    const recordMesgs: FitRecordMesg[] = [];
    const lapMesgs: FitLapMesg[] = [];
    let carriedDistance = 0;

    for (const { points } of segments) {
      const records = this.mapSegment(points, carriedDistance);
      const distance = records.at(-1)?.distance ?? carriedDistance;
      const startTime = toDate(records[0]?.timestamp);
      for (const record of records) {
        recordMesgs.push(record);
      }
      lapMesgs.push({
        startTime,
        totalElapsedTime: this.totalElapsedTime(records, startTime),
        totalDistance: distance - carriedDistance,
      });
      carriedDistance = distance;
    }

    const startedAt = this.firstTimestamp(recordMesgs) ?? toDate(gpx.metadata?.time);

    return {
      sessionMesgs: [
        {
          sport: normalizeSport(gpx.metadata?.type ?? segments[0]?.label),
          startTime: startedAt,
          totalElapsedTime: this.totalElapsedTime(recordMesgs, startedAt),
          totalDistance: carriedDistance,
        },
      ],
      recordMesgs,
      lapMesgs,
    };
  }

  private getDocument(raw: unknown): GpxDocument {
    const root = asRecord(raw);
    const gpx = asRecord(root?.gpx) ?? asRecord(root?.GPX) ?? asRecord(root?.Gpx);

    if (!gpx) {
      throw new GpxDecodeError('File is not a valid GPX file: missing gpx root element');
    }

    return gpx as GpxDocument;
  }

  private getSegments(gpx: GpxDocument): GpxSegment[] {
    const segments: GpxSegment[] = [];

    for (const track of asArray(gpx.trk)) {
      const label = track.type?.trim() || track.name?.trim();
      const trackSegments = asArray(track.trkseg);

      if (trackSegments.length > 0) {
        for (const trackSegment of trackSegments) {
          const points = asArray(trackSegment.trkpt);
          if (points.length > 0) {
            segments.push({ points, label });
          }
        }
        continue;
      }

      const points = asArray(track.trkpt);
      if (points.length > 0) {
        segments.push({ points, label });
      }
    }

    for (const route of asArray(gpx.rte)) {
      const points = asArray(route.rtept);
      if (points.length > 0) {
        segments.push({ points, label: route.type?.trim() || route.name?.trim() });
      }
    }

    if (segments.length === 0) {
      throw new GpxDecodeError('File is not a valid GPX file: no track or route points found');
    }

    return segments;
  }

  private mapSegment(points: GpxPoint[], startingDistance: number): FitRecordMesg[] {
    const records: FitRecordMesg[] = [];
    let previous: { timestamp?: Date; lat?: number; lon?: number } | undefined;
    let totalDistance = startingDistance;

    for (const point of points) {
      const timestamp = toDate(point.time);
      const lat = toNumber(point.lat);
      const lon = toNumber(point.lon);
      const altitude = toNumber(point.ele);
      const extensions = asRecord(point.Extensions ?? point.extensions);
      const heartRate = toInteger(this.extractExtensionValue(extensions, ['hr', 'HeartRate']));
      const cadence = toInteger(this.extractExtensionValue(extensions, ['cad', 'cadence']));
      const power = toInteger(this.extractExtensionValue(extensions, ['power', 'Watts']));
      const temperature = toNumber(this.extractExtensionValue(extensions, ['atemp', 'temp', 'Temperature']));

      let distance = totalDistance;
      let speed: number | undefined;

      if (previous?.lat !== undefined && previous.lon !== undefined && lat !== undefined && lon !== undefined) {
        const step = haversineDistance(previous.lat, previous.lon, lat, lon);
        if (Number.isFinite(step)) {
          totalDistance += step;
          distance = totalDistance;

          if (previous.timestamp && timestamp) {
            const deltaTimeS = (timestamp.getTime() - previous.timestamp.getTime()) / 1000;
            if (deltaTimeS > 0) {
              speed = step / deltaTimeS;
            }
          }
        }
      }

      records.push({
        timestamp,
        positionLat: lat,
        positionLong: lon,
        altitude,
        distance,
        speed,
        heartRate,
        cadence,
        power,
        temperature,
      });
      previous = { timestamp, lat, lon };
    }

    return records;
  }

  // Heart rate and the like are in a TrackPointExtension. Strava writes power next to it, right under <extensions>.
  private extractExtensionValue(extensions: Record<string, unknown> | undefined, keys: string[]): unknown {
    const node = asRecord(extensions);
    const extension = asRecord(node?.TrackPointExtension) ?? asRecord(node?.TrackpointExtension) ?? firstObject(node);

    for (const key of keys) {
      const value = extension?.[key] ?? node?.[key];
      if (value !== undefined) {
        return value;
      }
    }

    return undefined;
  }

  private firstTimestamp(records: FitRecordMesg[]): Date | undefined {
    for (const record of records) {
      const timestamp = toDate(record.timestamp);
      if (timestamp) {
        return timestamp;
      }
    }

    return undefined;
  }

  private totalElapsedTime(records: FitRecordMesg[], startedAt: Date | undefined): number | undefined {
    if (!startedAt) {
      return undefined;
    }

    let lastTimestamp: Date | undefined;
    for (const record of records) {
      const timestamp = toDate(record.timestamp);
      if (timestamp) {
        lastTimestamp = timestamp;
      }
    }

    if (!lastTimestamp) {
      return undefined;
    }

    return Math.max(0, Math.round((lastTimestamp.getTime() - startedAt.getTime()) / 1000));
  }
}
