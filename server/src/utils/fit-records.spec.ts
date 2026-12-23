import FitParser, { FitBaseType } from 'fit-file-parser';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { ConsoleLogger } from 'src/logger';
import { FitRepository } from 'src/repositories/fit.repository';
import type { FitMessages } from 'src/types';
import { splitFitRecords } from 'src/utils/fit-records';

const MESG_EVENT = 21;
const MESG_SESSION = 18;
const MESG_LAP = 19;
const MESG_RECORD = 20;
const MESG_FIELD_DESCRIPTION = 206;

const TIMESTAMP = 1_078_000_000;

type Field = { number: number; type: number; bytes: number[] };
type MessageOptions = { bigEndian?: boolean; local?: number; developer?: number[] };

const integer = (value: number, size: number, bigEndian: boolean): number[] => {
  const bytes = Array.from({ length: size }, (_, index) => Math.floor(value / 256 ** index) & 0xff);
  return bigEndian ? bytes.toReversed() : bytes;
};

const field = (number: number, type: number, size: number, value: number, bigEndian = false): Field => ({
  number,
  type,
  bytes: integer(value, size, bigEndian),
});

const define = (global: number, fields: Field[], { bigEndian = false, local = 0, developer }: MessageOptions = {}) => [
  (developer ? 0x60 : 0x40) | local,
  0,
  bigEndian ? 1 : 0,
  ...integer(global, 2, bigEndian),
  fields.length,
  ...fields.flatMap(({ number, type, bytes }) => [number, bytes.length, type]),
  // One developer field, number 0 of the first developer.
  ...(developer ? [1, 0, developer.length, 0] : []),
];

const data = (fields: Field[], { local = 0, developer = [] }: MessageOptions = {}) => [
  local,
  ...fields.flatMap(({ bytes }) => bytes),
  ...developer,
];

const message = (global: number, fields: Field[], options?: MessageOptions) => [
  ...define(global, fields, options),
  ...data(fields, options),
];

const fitFile = (body: number[], { headerSize = 14, dataSize = body.length, trailer = [0, 0] } = {}): Buffer => {
  const header = Buffer.alloc(headerSize);
  header.writeUInt8(headerSize, 0);
  header.writeUInt8(0x20, 1);
  header.writeUInt16LE(2132, 2);
  header.writeUInt32LE(dataSize, 4);
  header.write('.FIT', 8, 'latin1');
  return Buffer.concat([header, Buffer.from(body), Buffer.from(trailer)]);
};

const recordFields = (second: number, bigEndian = false): Field[] => [
  field(253, FitBaseType.Uint32, 4, TIMESTAMP + second, bigEndian),
  field(0, FitBaseType.Sint32, 4, 688_000_123 + second, bigEndian),
  field(1, FitBaseType.Sint32, 4, -148_000_321 - second, bigEndian),
  field(2, FitBaseType.Uint16, 2, 3395 + second, bigEndian),
  field(3, FitBaseType.Uint8, 1, 142, bigEndian),
  field(4, FitBaseType.Uint8, 1, 86, bigEndian),
  field(5, FitBaseType.Uint32, 4, 123_457 + second * 283, bigEndian),
  field(6, FitBaseType.Uint16, 2, 2833, bigEndian),
  field(7, FitBaseType.Uint16, 2, 231, bigEndian),
  field(13, FitBaseType.Sint8, 1, -7, bigEndian),
  // Vertical oscillation, which Kondis does not read.
  field(39, FitBaseType.Uint16, 2, 811, bigEndian),
  field(73, FitBaseType.Uint32, 4, 2834, bigEndian),
  field(78, FitBaseType.Uint32, 4, 3396 + second, bigEndian),
];

const lapFields = [field(253, FitBaseType.Uint32, 4, TIMESTAMP + 60), field(7, FitBaseType.Uint32, 4, 60_000)];
const sessionFields = [
  field(2, FitBaseType.Uint32, 4, TIMESTAMP),
  field(5, FitBaseType.Enum, 1, 1),
  field(9, FitBaseType.Uint32, 4, 283_000),
];
const summary = [...message(MESG_LAP, lapFields, { local: 2 }), ...message(MESG_SESSION, sessionFields, { local: 3 })];

const fieldDescription = (name: string) =>
  message(
    MESG_FIELD_DESCRIPTION,
    [
      field(0, FitBaseType.Uint8, 1, 0),
      field(1, FitBaseType.Uint8, 1, 0),
      field(2, FitBaseType.Uint8, 1, FitBaseType.Uint8),
      { number: 3, type: FitBaseType.String, bytes: [...Buffer.from(name), 0] },
    ],
    { local: 4 },
  );

const decode = (contents: Uint8Array): FitMessages | string => {
  try {
    return new FitRepository(new ConsoleLogger({ logLevels: [] })).decode(contents);
  } catch (error) {
    return (error as Error).message;
  }
};

const camelCase = (name: string) => name.replaceAll(/_([a-z0-9])/g, (_, character: string) => character.toUpperCase());

const renamed = (messages: object[]) =>
  messages.map((entry) => Object.fromEntries(Object.entries(entry).map(([name, value]) => [camelCase(name), value])));

const RECORD_FIELD_NAMES = [
  'timestamp',
  'position_lat',
  'position_long',
  'altitude',
  'enhanced_altitude',
  'distance',
  'speed',
  'enhanced_speed',
  'heart_rate',
  'cadence',
  'power',
  'temperature',
];

// What a file holds when the library decodes all of it.
const decodeWithLibrary = (contents: Uint8Array): unknown => {
  const parser = new FitParser({ force: true, mode: 'list' });
  let result: unknown;
  try {
    parser.parse(Uint8Array.from(contents).buffer, (error, parsed) => {
      result = parsed
        ? {
            sessionMesgs: renamed(parsed.sessions ?? []),
            recordMesgs: renamed(
              (parsed.records ?? []).map((record) =>
                Object.fromEntries(
                  RECORD_FIELD_NAMES.map((name) => [name, (record as unknown as Record<string, unknown>)[name]]),
                ),
              ),
            ),
            lapMesgs: renamed(parsed.laps ?? []),
          }
        : expect.stringContaining(error ?? '');
    });
  } catch {
    result = 'FIT decoding failed';
  }
  return result;
};

const demoDirectory = join(import.meta.dirname, '../../demo/fit');

describe('splitFitRecords', () => {
  it.each<[string, Buffer]>([
    [
      'every field Kondis reads',
      fitFile([
        ...define(MESG_RECORD, recordFields(0)),
        ...data(recordFields(0)),
        ...data(recordFields(1)),
        ...summary,
        ...data(recordFields(2)),
      ]),
    ],
    ['a twelve-byte header', fitFile([...message(MESG_RECORD, recordFields(0)), ...summary], { headerSize: 12 })],
    ['big-endian values', fitFile(message(MESG_RECORD, recordFields(3, true), { bigEndian: true }))],
    ['records only', fitFile(message(MESG_RECORD, recordFields(0)))],
    ['no messages', fitFile([])],
    ['no CRC', fitFile(message(MESG_RECORD, recordFields(0)), { trailer: [] })],
    [
      'invalid values',
      fitFile([
        ...message(
          MESG_RECORD,
          recordFields(0).map(({ number, type, bytes }) => {
            const signed = type === FitBaseType.Sint8 || type === FitBaseType.Sint32;
            return {
              number,
              type,
              bytes: bytes.map((_, index) => (signed && index === bytes.length - 1 ? 0x7f : 0xff)),
            };
          }),
        ),
        ...summary,
      ]),
    ],
    [
      'fields of another type or size than the profile has',
      fitFile(
        message(MESG_RECORD, [
          field(253, FitBaseType.Uint32, 4, TIMESTAMP),
          field(2, FitBaseType.Uint32, 4, 3000),
          field(3, FitBaseType.Byte, 1, 141),
          field(4, FitBaseType.Enum, 1, 88),
          field(5, FitBaseType.Uint32, 3, 1000),
          field(6, FitBaseType.Sint16, 2, 1000),
          field(7, 0x04, 2, 230),
          field(13, FitBaseType.Uint8, 1, 200),
          { number: 73, type: FitBaseType.Uint32, bytes: [1, 2, 0, 0, 3, 4, 0, 0] },
          { number: 78, type: FitBaseType.Uint32, bytes: [] },
        ]),
      ),
    ],
    [
      'a local message type that changes meaning',
      fitFile([
        ...message(MESG_RECORD, recordFields(0)),
        ...message(MESG_LAP, lapFields),
        ...message(MESG_EVENT, [field(3, FitBaseType.Uint32, 4, 9)]),
        ...message(MESG_RECORD, recordFields(1).slice(0, 4)),
        ...message(MESG_SESSION, sessionFields),
      ]),
    ],
    [
      'developer fields',
      fitFile([
        ...fieldDescription('Power'),
        ...message(MESG_RECORD, recordFields(0), { local: 1, developer: [9] }),
        ...message(MESG_SESSION, sessionFields, { local: 3, developer: [7] }),
      ]),
    ],
  ])('reads a file with %s as the library does', (_label, contents) => {
    expect(splitFitRecords(contents)).toBeDefined();
    expect(decode(contents)).toStrictEqual(decodeWithLibrary(contents));
  });

  it.each(readdirSync(demoDirectory).filter((name) => name.endsWith('.fit')))(
    'reads the demo file %s as the library does',
    (name) => {
      const contents = readFileSync(join(demoDirectory, name));

      expect(splitFitRecords(contents)?.records.length).toBeGreaterThan(0);
      expect(decode(contents)).toStrictEqual(decodeWithLibrary(contents));
    },
  );

  it.each<[string, Buffer]>([
    [
      'compressed timestamps',
      fitFile([
        ...message(MESG_RECORD, recordFields(0)),
        ...define(MESG_RECORD, recordFields(1).slice(4, 6), { local: 1 }),
        0xa0 | ((TIMESTAMP + 1) & 0x1f),
        143,
        87,
        ...summary,
      ]),
    ],
    ['a message without a definition', fitFile([...summary, 5, 1, 2, 3])],
    [
      'a message without a definition, but a first message type',
      fitFile([...message(MESG_RECORD, recordFields(0)), 5]),
    ],
    [
      'a record field defined twice',
      fitFile(
        message(MESG_RECORD, [field(3, FitBaseType.Uint8, 1, 120), field(3, FitBaseType.Uint8, 1, 0xff), ...lapFields]),
      ),
    ],
    ['a last message cut short', fitFile(message(MESG_RECORD, recordFields(0)).slice(0, -3))],
    ['a last definition cut short', fitFile([...summary, ...define(MESG_RECORD, recordFields(0)).slice(0, 12)])],
    ['a last definition cut short in its first bytes', fitFile([...summary, 0x40, 0])],
    ['less data than its header says', fitFile(summary, { dataSize: summary.length + 3 })],
    ['another signature', Buffer.from(fitFile(summary)).fill('.FAT', 8, 12, 'latin1')],
    ['a header cut short', fitFile([]).subarray(0, 13)],
  ])('leaves a file with %s to the library', (_label, contents) => {
    expect(splitFitRecords(contents)).toBeUndefined();
    expect(decode(contents)).toEqual(decodeWithLibrary(contents));
  });

  it('lets a developer field replace the record field it is named after, as the library does', () => {
    const contents = fitFile([
      ...fieldDescription('power'),
      ...message(MESG_RECORD, recordFields(0), { local: 1, developer: [99] }),
    ]);

    expect(decode(contents)).toMatchObject({ recordMesgs: [{ power: 99, heartRate: 142 }] });
    expect(decode(contents)).toStrictEqual(decodeWithLibrary(contents));
  });

  it('reads damaged files as the library does', () => {
    const intact = fitFile([
      ...fieldDescription('Form Power'),
      ...message(MESG_RECORD, recordFields(0), { local: 1, developer: [9] }),
      ...message(MESG_RECORD, recordFields(1, true), { bigEndian: true }),
      ...data(recordFields(2, true)),
      ...summary,
    ]);
    let state = 1;
    const random = (limit: number) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
      return Math.floor((state / 2 ** 32) * limit);
    };

    let split = 0;
    for (let round = 0; round < 150; round += 1) {
      const contents = Buffer.from(intact);
      for (let count = 1 + random(3); count > 0; count -= 1) {
        contents[14 + random(contents.length - 14)] = random(256);
      }
      split += splitFitRecords(contents) ? 1 : 0;
      expect(decode(contents)).toEqual(decodeWithLibrary(contents));
    }
    expect(split).toBeGreaterThan(30);
    expect(split).toBeLessThan(150);
  });
});
