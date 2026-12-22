import FitParser from 'fit-file-parser';
import { ConsoleLogger } from 'src/logger';
import type { FitMessages, FitRecordMesg } from 'src/types';

export class FitDecodeError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'FitDecodeError';
  }
}

const NOT_A_FIT_FILE = [
  'File too small to be a FIT file',
  'File to small to be a FIT file',
  'Incorrect header size',
  "Missing '.FIT' in header",
];

type ParsedFit = Awaited<ReturnType<FitParser['parseAsync']>>;

type DecodedRecord = {
  timestamp?: Date | number;
  position_lat?: number;
  position_long?: number;
  altitude?: number;
  enhanced_altitude?: number;
  distance?: number;
  speed?: number;
  enhanced_speed?: number;
  heart_rate?: number;
  cadence?: number;
  power?: number;
  temperature?: number;
};

// A file holds thousands of records of some thirty fields, of which these are read. Naming them here, rather than
// renaming every field of each record, takes a quarter off the time to decode a file.
const toRecordMessage = (record: DecodedRecord): FitRecordMesg => ({
  timestamp: record.timestamp,
  positionLat: record.position_lat,
  positionLong: record.position_long,
  altitude: record.altitude,
  enhancedAltitude: record.enhanced_altitude,
  distance: record.distance,
  speed: record.speed,
  enhancedSpeed: record.enhanced_speed,
  heartRate: record.heart_rate,
  cadence: record.cadence,
  power: record.power,
  temperature: record.temperature,
});

export class FitRepository {
  private readonly fitParser = new FitParser({
    force: true, // Keep partially corrupt files, for example when a device battery dies while recording
    speedUnit: 'm/s',
    lengthUnit: 'm',
    temperatureUnit: 'celsius',
    mode: 'list',
  });

  constructor(private readonly logger: ConsoleLogger) {
    this.logger.setContext(FitRepository.name);
  }

  decode(contents: Uint8Array): FitMessages {
    let decoded: ParsedFit | undefined;
    let failure: string | undefined;

    try {
      const input = new Uint8Array(contents.byteLength);
      input.set(contents);
      this.fitParser.parse(input.buffer as ArrayBuffer, (error, data) => {
        failure = error;
        decoded = data;
      });
    } catch (error) {
      throw new FitDecodeError('FIT decoding failed', { cause: error });
    }

    if (failure !== undefined) {
      const message = failure ?? 'unknown FIT parser error';
      const isNotAFitFile = NOT_A_FIT_FILE.some((candidate) => message.includes(candidate));
      throw new FitDecodeError(
        isNotAFitFile ? `File is not a valid FIT file: ${message}` : `FIT decoding failed: ${message}`,
      );
    }

    if (decoded === undefined) {
      throw new FitDecodeError('FIT decoding produced no messages');
    }

    // Field names come from the file (developer fields name themselves), so the memo must not outlive this decode.
    const camelCaseKeys = new Map<string, string>();
    return {
      sessionMesgs: this.camelCaseMessages(decoded.sessions, camelCaseKeys),
      recordMesgs: decoded.records?.map((record) => toRecordMessage(record as DecodedRecord)) ?? [],
      lapMesgs: this.camelCaseMessages(decoded.laps, camelCaseKeys),
    };
  }

  private camelCaseKey(key: string): string {
    return key.replaceAll(/_([a-z0-9])/g, (_, character: string) => character.toUpperCase());
  }

  private toCamelCase(key: string, camelCaseKeys: Map<string, string>): string {
    let cached = camelCaseKeys.get(key);
    if (cached === undefined) {
      cached = this.camelCaseKey(key);
      camelCaseKeys.set(key, cached);
    }
    return cached;
  }

  private camelCaseMessages<T>(messages: object[] | undefined, camelCaseKeys: Map<string, string>): T[] {
    return (messages ?? []).map((message) => {
      const renamed: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(message)) {
        renamed[this.toCamelCase(key, camelCaseKeys)] = value;
      }
      return renamed as T;
    });
  }
}
