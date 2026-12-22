import { FitBaseType, FitEncoder } from 'fit-file-parser';
import { describe, expect, it } from 'vitest';

import { FIT_SEMICIRCLES_PER_DEGREE } from 'src/constants';
import { ConsoleLogger } from 'src/logger';
import { FitDecodeError, FitRepository } from 'src/repositories/fit.repository';

const MESG_FILE_ID = 0;
const MESG_SESSION = 18;
const MESG_LAP = 19;
const MESG_RECORD = 20;
const MESG_FIELD_DESCRIPTION = 206;

const enumField = (number: number, value: number) => ({ number, size: 1, baseType: FitBaseType.Enum, value });
const uint8 = (number: number, value: number) => ({ number, size: 1, baseType: FitBaseType.Uint8, value });
const sint8 = (number: number, value: number) => ({ number, size: 1, baseType: FitBaseType.Sint8, value });
const uint16 = (number: number, value: number) => ({ number, size: 2, baseType: FitBaseType.Uint16, value });
const sint32 = (number: number, value: number) => ({ number, size: 4, baseType: FitBaseType.Sint32, value });
const uint32 = (number: number, value: number) => ({ number, size: 4, baseType: FitBaseType.Uint32, value });

const startedAt = new Date('2024-03-01T06:00:00.000Z');
const endedAt = new Date('2024-03-01T07:00:00.000Z');

const timestamp = (date: Date) => uint32(253, FitEncoder.toFitTimestamp(date));

const buildFitFile = (): Buffer => {
  const encoder = new FitEncoder();

  encoder.writeMessage(MESG_FILE_ID, [
    enumField(0, 4), // type: activity
    uint16(1, 1), // manufacturer: garmin
    uint32(4, FitEncoder.toFitTimestamp(startedAt)),
  ]);

  encoder.writeMessage(MESG_RECORD, [
    timestamp(startedAt),
    sint32(0, Math.round(57.7 * FIT_SEMICIRCLES_PER_DEGREE)), // position_lat
    sint32(1, Math.round(12.47 * FIT_SEMICIRCLES_PER_DEGREE)), // position_long
    uint16(2, (179 + 500) * 5), // altitude, scale 5 offset -500
    uint8(3, 142), // heart_rate
    uint8(4, 86), // cadence
    uint32(5, 1234 * 100), // distance, scale 100
    uint16(7, 230), // power
    sint8(13, 17), // temperature
    uint32(73, 2750), // enhanced_speed, scale 1000
  ]);

  encoder.writeMessage(MESG_LAP, [
    timestamp(endedAt),
    uint32(2, FitEncoder.toFitTimestamp(startedAt)), // start_time
    uint32(7, 3600 * 1000), // total_elapsed_time
    uint32(8, 3550 * 1000), // total_timer_time
    uint32(9, 10_000 * 100), // total_distance
    uint16(13, 2800), // avg_speed
    uint8(15, 150), // avg_heart_rate
    uint8(16, 178), // max_heart_rate
    uint16(19, 240), // avg_power
  ]);

  encoder.writeMessage(MESG_SESSION, [
    timestamp(endedAt),
    uint32(2, FitEncoder.toFitTimestamp(startedAt)), // start_time
    enumField(5, 1), // sport: running
    enumField(6, 0), // sub_sport: generic
    uint32(7, 3600 * 1000), // total_elapsed_time
    uint32(8, 3550 * 1000), // total_timer_time
    uint32(9, 10_000 * 100), // total_distance
    uint16(11, 700), // total_calories
    uint16(14, 2800), // avg_speed
    uint16(15, 4500), // max_speed
    uint8(16, 150), // avg_heart_rate
    uint8(17, 178), // max_heart_rate
    uint8(18, 85), // avg_cadence
    uint8(19, 95), // max_cadence
    uint16(20, 240), // avg_power
    uint16(21, 410), // max_power
    uint16(22, 120), // total_ascent
    uint16(23, 118), // total_descent
    uint16(34, 255), // normalized_power
  ]);

  return Buffer.from(encoder.close());
};

const DEVELOPER_FIELD_NAME_SIZE = 16;

// A little-endian definition message. Each field is [number, size, base type], and each developer field is
// [number, size, developer data index].
const definition = (
  localNumber: number,
  globalNumber: number,
  fields: number[][],
  developerFields: number[][] = [],
) => [
  (developerFields.length > 0 ? 0x60 : 0x40) | localNumber,
  0, // reserved
  0, // little-endian
  globalNumber & 0xff,
  globalNumber >> 8,
  fields.length,
  ...fields.flat(),
  ...(developerFields.length > 0 ? [developerFields.length, ...developerFields.flat()] : []),
];

// FitEncoder cannot write developer fields, so this file is assembled by hand. Each record carries one developer
// field whose name comes from the field_description sent just before it. The CRCs are left at zero, which the
// parser accepts in force mode.
const buildFitFileWithDeveloperFields = (names: string[]): Buffer => {
  const data = [
    // Local 0: field_description with developer_data_index, field_definition_number, fit_base_type and field_name.
    ...definition(0, MESG_FIELD_DESCRIPTION, [
      [0, 1, FitBaseType.Uint8],
      [1, 1, FitBaseType.Uint8],
      [2, 1, FitBaseType.Uint8],
      [3, DEVELOPER_FIELD_NAME_SIZE, FitBaseType.String],
    ]),
    // Local 1: record with no profile fields and one developer field.
    ...definition(1, MESG_RECORD, [], [[0, 1, 0]]),
  ];
  for (const [index, name] of names.entries()) {
    const nameBytes = Buffer.alloc(DEVELOPER_FIELD_NAME_SIZE);
    nameBytes.write(name, 'latin1');
    // Local 0 describes developer field 0 as a uint8 called `name`, then local 1 is a record holding `index` in it.
    data.push(0, 0, 0, FitBaseType.Uint8, ...nameBytes, 1, index);
  }

  const header = Buffer.alloc(14);
  header.writeUInt8(14, 0);
  header.writeUInt8(0x20, 1);
  header.writeUInt16LE(2132, 2);
  header.writeUInt32LE(data.length, 4);
  header.write('.FIT', 8, 'latin1');
  return Buffer.concat([header, Buffer.from(data), Buffer.alloc(2)]);
};

// How many entries the repository holds in Maps and Sets that live between decodes.
const retainedEntryCount = (repository: FitRepository) =>
  Object.values(repository).reduce(
    (count: number, value: unknown) => count + (value instanceof Map || value instanceof Set ? value.size : 0),
    0,
  );

const makeRepository = () => new FitRepository(new ConsoleLogger({ logLevels: [] }));

const decode = (contents: Buffer) => makeRepository().decode(contents);

describe('FitRepository', () => {
  describe('decode', () => {
    it('exposes session fields under their camelCase names', () => {
      const session = decode(buildFitFile()).sessionMesgs?.[0];

      expect(session).toMatchObject({
        sport: 'running',
        subSport: 'generic',
        totalElapsedTime: 3600,
        totalTimerTime: 3550,
        totalDistance: 10_000,
        totalCalories: 700,
        avgSpeed: 2.8,
        maxSpeed: 4.5,
        avgHeartRate: 150,
        maxHeartRate: 178,
        avgCadence: 85,
        maxCadence: 95,
        avgPower: 240,
        maxPower: 410,
        totalAscent: 120,
        totalDescent: 118,
        normalizedPower: 255,
      });
      expect(session?.startTime).toEqual(startedAt);
    });

    it('exposes record fields under their camelCase names', () => {
      const records = decode(buildFitFile()).recordMesgs;

      expect(records).toHaveLength(1);
      expect(records?.[0]).toMatchObject({
        altitude: 179,
        heartRate: 142,
        cadence: 86,
        distance: 1234,
        power: 230,
        temperature: 17,
        enhancedSpeed: 2.75,
      });
      expect(records?.[0].timestamp).toEqual(startedAt);
    });

    it('exposes lap fields under their camelCase names', () => {
      const laps = decode(buildFitFile()).lapMesgs;

      expect(laps).toHaveLength(1);
      expect(laps?.[0]).toMatchObject({
        totalElapsedTime: 3600,
        totalTimerTime: 3550,
        totalDistance: 10_000,
        avgSpeed: 2.8,
        avgHeartRate: 150,
        maxHeartRate: 178,
        avgPower: 240,
      });
    });

    it('reports position in degrees rather than semicircles', () => {
      const record = decode(buildFitFile()).recordMesgs?.[0];

      expect(record?.positionLat).toBeCloseTo(57.7, 5);
      expect(record?.positionLong).toBeCloseTo(12.47, 5);
    });

    it('keeps the readable part of a file with a corrupt trailing CRC', () => {
      const corrupted = buildFitFile();
      corrupted[corrupted.length - 1] ^= 0xff;

      expect(decode(corrupted).recordMesgs).toHaveLength(1);
    });

    it('leaves out developer fields, which a file names itself', () => {
      const records = decode(buildFitFileWithDeveloperFields(['core_temp', 'muscle_oxygen'])).recordMesgs;

      expect(records).toHaveLength(2);
      for (const record of records ?? []) {
        expect(Object.keys(record)).not.toContain('coreTemp');
        expect(Object.keys(record)).not.toContain('core_temp');
      }
    });

    it('keeps no field names from a file once its decode is done', () => {
      const repository = makeRepository();

      repository.decode(buildFitFileWithDeveloperFields(['first_upload_a', 'first_upload_b']));
      repository.decode(buildFitFileWithDeveloperFields(['second_upload_a', 'second_upload_b']));
      repository.decode(buildFitFile());

      expect(retainedEntryCount(repository)).toBe(0);
    });

    it.each([
      ['an empty buffer', Buffer.alloc(0)],
      ['a buffer too short to hold a header', Buffer.from([1, 2, 3])],
      ['a buffer with no FIT header', Buffer.alloc(1024, 7)],
    ])('rejects %s', (_label, contents) => {
      expect(() => decode(contents)).toThrow(FitDecodeError);
      expect(() => decode(contents)).toThrow(/not a valid FIT file/);
    });
  });
});
