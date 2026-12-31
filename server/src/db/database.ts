import { Kysely, PostgresDialect, sql } from 'kysely';
import pg from 'pg';

import type { DB } from 'src/db/schema';
import { ConsoleLogger } from 'src/logger';
import type { DatabaseConfig, KondisDatabase } from 'src/types';

let typeParsersConfigured = false;

// real[], double precision[], smallint[] and integer[].
const NUMBER_ARRAY_TYPES = [1021, 1022, 1005, 1007];

/**
Reads an array of numbers from PostgreSQL's text form. A one-dimensional array of plain numbers, which is every
array Kondis stores, is valid JSON once its braces are brackets, and the engine's own JSON reader takes a tenth of
the time node-postgres needs to walk the text character by character. NaN, which marks a sample the recording
misses, is read as a string and put back. Anything else goes to the general reader.
*/
export const numberArrayParser =
  (fallback: (text: string) => unknown) =>
  (text: string): unknown => {
    if (text.codePointAt(0) === 123 /* { */) {
      try {
        const elements = text.slice(1, -1).replaceAll('NULL', 'null');
        if (!elements.includes('NaN')) {
          return JSON.parse(`[${elements}]`) as unknown;
        }
        const values = JSON.parse(`[${elements.replaceAll('NaN', '"NaN"')}]`) as (number | 'NaN' | null)[];
        return values.map((value) => (value === 'NaN' ? NaN : value));
      } catch {
        // Nested arrays and infinities are not JSON.
      }
    }
    return fallback(text);
  };

const FLOAT8 = 701;

/**
A `double precision[]` query parameter in PostgreSQL's binary form, which node-postgres sends as it is. Given a plain
array, node-postgres quotes and escapes every element as if it were text, and PostgreSQL then reads every number
back out of that text. For an activity's streams of several thousand samples each, that was the larger part of
storing them, on both sides.

The parameter must be one PostgreSQL takes for a `double precision[]`: a column of that type, or a cast to it.
*/
export const numberArray = (values: readonly (number | null | undefined)[]): number[] => {
  const count = values.length;
  let missing = 0;
  for (let index = 0; index < count; index += 1) {
    if (values[index] === null || values[index] === undefined) {
      missing += 1;
    }
  }
  // Dimensions, a flag for nulls and the element type; then, unless it is empty, its length and first index; then
  // each element as its byte length, or -1 for null, and its value.
  const bytes = Buffer.allocUnsafe(count === 0 ? 12 : 20 + 12 * count - 8 * missing);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setInt32(0, count === 0 ? 0 : 1);
  view.setInt32(4, missing > 0 ? 1 : 0);
  view.setInt32(8, FLOAT8);
  if (count > 0) {
    view.setInt32(12, count);
    view.setInt32(16, 1);
  }
  let offset = 20;
  for (let index = 0; index < count; index += 1) {
    const value = values[index];
    if (value === null || value === undefined) {
      view.setInt32(offset, -1);
      offset += 4;
    } else {
      view.setInt32(offset, 8);
      view.setFloat64(offset + 4, value);
      offset += 12;
    }
  }
  return bytes as unknown as number[];
};

export const configureTypeParsers = (): void => {
  if (typeParsersConfigured) {
    return;
  }
  pg.types.setTypeParser(pg.types.builtins.INT8, Number);
  for (const type of NUMBER_ARRAY_TYPES) {
    pg.types.setTypeParser(type, numberArrayParser(pg.types.getTypeParser(type) as (text: string) => unknown));
  }
  typeParsersConfigured = true;
};

/**
Pass objects and arrays to jsonb columns as text; node-postgres would turn an array into a Postgres array.
*/
export const jsonb = (value: unknown) => sql<never>`${JSON.stringify(value)}::jsonb`;

export const createDatabase = (config: DatabaseConfig): KondisDatabase => {
  configureTypeParsers();

  const pool = new pg.Pool({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    max: 10,
  });
  // PostgreSQL closes idle connections when it restarts. The pool replaces them, but without a listener the error
  // would end the process.
  pool.on('error', (error) => new ConsoleLogger('Database').warn(`Lost an idle database connection: ${error.message}`));

  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
};
