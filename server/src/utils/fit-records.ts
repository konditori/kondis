import { FitBaseType } from 'fit-file-parser';

import type { FitRecordMesg } from 'src/types';

const MESG_RECORD = 20;
// The messages left for the FIT library: session, lap and field_description.
const SUMMARY_MESSAGES = new Set([18, 19, 206]);

const FIT_SIGNATURE = 0x54_49_46_2e; // '.FIT', read as a little-endian number
const FIT_EPOCH_OFFSET_MS = 631_065_600_000;
const SEMICIRCLE_TO_DEGREES = 180 / 2 ** 31;

type RecordField = { fitName: string; name: keyof FitRecordMesg; baseType: FitBaseType; size: number };

// The fields of a record that Kondis reads, by their number in the FIT profile.
const RECORD_FIELDS = new Map<number, RecordField>([
  [0, { fitName: 'position_lat', name: 'positionLat', baseType: FitBaseType.Sint32, size: 4 }],
  [1, { fitName: 'position_long', name: 'positionLong', baseType: FitBaseType.Sint32, size: 4 }],
  [2, { fitName: 'altitude', name: 'altitude', baseType: FitBaseType.Uint16, size: 2 }],
  [3, { fitName: 'heart_rate', name: 'heartRate', baseType: FitBaseType.Uint8, size: 1 }],
  [4, { fitName: 'cadence', name: 'cadence', baseType: FitBaseType.Uint8, size: 1 }],
  [5, { fitName: 'distance', name: 'distance', baseType: FitBaseType.Uint32, size: 4 }],
  [6, { fitName: 'speed', name: 'speed', baseType: FitBaseType.Uint16, size: 2 }],
  [7, { fitName: 'power', name: 'power', baseType: FitBaseType.Uint16, size: 2 }],
  [13, { fitName: 'temperature', name: 'temperature', baseType: FitBaseType.Sint8, size: 1 }],
  [73, { fitName: 'enhanced_speed', name: 'enhancedSpeed', baseType: FitBaseType.Uint32, size: 4 }],
  [78, { fitName: 'enhanced_altitude', name: 'enhancedAltitude', baseType: FitBaseType.Uint32, size: 4 }],
  [253, { fitName: 'timestamp', name: 'timestamp', baseType: FitBaseType.Uint32, size: 4 }],
]);

const RECORD_FIELD_NAMES = new Set(Array.from(RECORD_FIELDS.values(), (field) => field.fitName));

/**
Whether a developer field of this name would replace a field Kondis reads from a record.
*/
export const isRecordFieldName = (name: string | undefined): boolean =>
  name !== undefined && RECORD_FIELD_NAMES.has(name);

// Where each field starts in a record, counted from the message's header byte.
type RecordOffsets = Partial<Record<keyof FitRecordMesg, number>>;

type Definition = {
  globalNumber: number;
  littleEndian: boolean;
  // The whole message, its header byte included.
  size: number;
  offsets: RecordOffsets;
};

// Devices use these three for the same single byte.
const canonicalBaseType = (baseType: number): number =>
  baseType === FitBaseType.Enum || baseType === FitBaseType.Byte ? FitBaseType.Uint8 : baseType;

const uint8 = (view: DataView, start: number, offset: number | undefined): number | undefined => {
  if (offset === undefined) {
    return undefined;
  }
  const value = view.getUint8(start + offset);
  return value === 0xff ? undefined : value;
};

const sint8 = (view: DataView, start: number, offset: number | undefined): number | undefined => {
  if (offset === undefined) {
    return undefined;
  }
  const value = view.getInt8(start + offset);
  return value === 0x7f ? undefined : value;
};

const uint16 = (
  view: DataView,
  start: number,
  offset: number | undefined,
  littleEndian: boolean,
): number | undefined => {
  if (offset === undefined) {
    return undefined;
  }
  const value = view.getUint16(start + offset, littleEndian);
  return value === 0xff_ff ? undefined : value;
};

const uint32 = (
  view: DataView,
  start: number,
  offset: number | undefined,
  littleEndian: boolean,
): number | undefined => {
  if (offset === undefined) {
    return undefined;
  }
  const value = view.getUint32(start + offset, littleEndian);
  return value === 0xff_ff_ff_ff ? undefined : value;
};

const degrees = (
  view: DataView,
  start: number,
  offset: number | undefined,
  littleEndian: boolean,
): number | undefined => {
  if (offset === undefined) {
    return undefined;
  }
  const value = view.getInt32(start + offset, littleEndian);
  return value === 0x7f_ff_ff_ff ? undefined : value * SEMICIRCLE_TO_DEGREES;
};

const toMeters = (altitude: number | undefined): number | undefined =>
  altitude === undefined ? undefined : altitude / 5 - 500;

const divide = (value: number | undefined, scale: number): number | undefined =>
  value === undefined ? undefined : value / scale;

const toDate = (timestamp: number | undefined): Date | undefined =>
  timestamp === undefined ? undefined : new Date(timestamp * 1000 + FIT_EPOCH_OFFSET_MS);

const readRecord = (view: DataView, start: number, { littleEndian, offsets }: Definition): FitRecordMesg => ({
  timestamp: toDate(uint32(view, start, offsets.timestamp, littleEndian)),
  positionLat: degrees(view, start, offsets.positionLat, littleEndian),
  positionLong: degrees(view, start, offsets.positionLong, littleEndian),
  altitude: toMeters(uint16(view, start, offsets.altitude, littleEndian)),
  enhancedAltitude: toMeters(uint32(view, start, offsets.enhancedAltitude, littleEndian)),
  distance: divide(uint32(view, start, offsets.distance, littleEndian), 100),
  speed: divide(uint16(view, start, offsets.speed, littleEndian), 1000),
  enhancedSpeed: divide(uint32(view, start, offsets.enhancedSpeed, littleEndian), 1000),
  heartRate: uint8(view, start, offsets.heartRate),
  cadence: uint8(view, start, offsets.cadence),
  power: uint16(view, start, offsets.power, littleEndian),
  temperature: sint8(view, start, offsets.temperature),
});

export type SplitFit = {
  records: FitRecordMesg[];
  /**
  The same file with only the sessions, the laps and the developer field descriptions they may refer to.
  */
  summary: Uint8Array<ArrayBuffer>;
};

/**
Reads the records of a FIT file, and leaves its sessions and laps for the FIT library to decode.

A file holds one record per second with up to some thirty fields. The library formats all of them, which was most
of the time spent on an upload, while Kondis reads twelve. Whatever is unusual is left to the library: this returns
undefined for a file that is damaged, that has compressed timestamps, or that defines a record field twice.
*/
export function splitFitRecords(contents: Uint8Array): SplitFit | undefined {
  const view = new DataView(contents.buffer, contents.byteOffset, contents.byteLength);
  const headerSize = contents[0];
  if (
    (headerSize !== 12 && headerSize !== 14) ||
    contents.length < headerSize ||
    view.getUint32(8, true) !== FIT_SIGNATURE
  ) {
    return undefined;
  }
  const end = headerSize + view.getUint32(4, true);
  if (end > contents.length) {
    return undefined;
  }

  const records: FitRecordMesg[] = [];
  const summary = new Uint8Array(end);
  summary.set(contents.subarray(0, headerSize));
  let summarySize = headerSize;

  // The current definition of each of the sixteen local message types.
  const definitions: (Definition | undefined)[] = Array.from({ length: 16 });
  let position = headerSize;
  while (position < end) {
    const header = contents[position];
    if (header & 0x80) {
      return undefined;
    }

    let next: number;
    let globalNumber: number;
    if (header & 0x40) {
      if (position + 6 > end) {
        return undefined;
      }
      const littleEndian = contents[position + 2] === 0;
      globalNumber = view.getUint16(position + 3, littleEndian);
      const fieldsEnd = position + 6 + contents[position + 5] * 3;
      next = fieldsEnd;
      if (header & 0x20) {
        if (fieldsEnd >= end) {
          return undefined;
        }
        next = fieldsEnd + 1 + contents[fieldsEnd] * 3;
      }
      if (next > end) {
        return undefined;
      }

      let size = 1;
      const offsets: RecordOffsets = {};
      for (let index = position + 6; index < fieldsEnd; index += 3) {
        const field = globalNumber === MESG_RECORD ? RECORD_FIELDS.get(contents[index]) : undefined;
        const fieldSize = contents[index + 1];
        if (field) {
          if (offsets[field.name] !== undefined) {
            return undefined;
          }
          // A field of another type than the profile's is not read. One that holds several values counts as its first.
          if (
            canonicalBaseType(contents[index + 2]) === field.baseType &&
            fieldSize > 0 &&
            fieldSize % field.size === 0
          ) {
            offsets[field.name] = size;
          }
        }
        size += fieldSize;
      }
      for (let index = fieldsEnd + 1; index < next; index += 3) {
        size += contents[index + 1];
      }
      definitions[header & 0x0f] = { globalNumber, littleEndian, size, offsets };
    } else {
      const definition = definitions[header & 0x0f];
      if (!definition) {
        return undefined;
      }
      globalNumber = definition.globalNumber;
      next = position + definition.size;
      if (next > end) {
        return undefined;
      }
      if (globalNumber === MESG_RECORD) {
        records.push(readRecord(view, position, definition));
      }
    }

    if (SUMMARY_MESSAGES.has(globalNumber)) {
      summary.set(contents.subarray(position, next), summarySize);
      summarySize += next - position;
    }
    position = next;
  }

  new DataView(summary.buffer).setUint32(4, summarySize - headerSize, true);
  return { records, summary: summary.slice(0, summarySize) };
}
