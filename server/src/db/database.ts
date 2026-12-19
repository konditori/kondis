import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';

import type { DB } from 'src/db/schema';
import type { DatabaseConfig, KondisDatabase } from 'src/types';

let typeParsersConfigured = false;

// real[], double precision[], smallint[] and integer[].
const NUMBER_ARRAY_TYPES = [1021, 1022, 1005, 1007];

/**
Reads an array of numbers from PostgreSQL's text form. A one-dimensional array of plain numbers, which is every
array Kondis stores, is valid JSON once its braces are brackets, and the engine's own JSON reader takes a tenth of
the time node-postgres needs to walk the text character by character. Anything else goes to the general reader.
*/
export const numberArrayParser =
  (fallback: (text: string) => unknown) =>
  (text: string): unknown => {
    if (text.codePointAt(0) === 123 /* { */) {
      try {
        return JSON.parse(`[${text.slice(1, -1).replaceAll('NULL', 'null')}]`) as unknown;
      } catch {
        // Nested arrays, NaN and infinities are not JSON.
      }
    }
    return fallback(text);
  };

/**
A number array as a query parameter, written as PostgreSQL's array text in one pass. Given a plain array,
node-postgres quotes and escapes every element as if it were text, which for an activity's streams of several
thousand samples each was the larger part of sending them.
*/
export const numberArray = (values: readonly (number | null | undefined)[]): number[] => {
  const toPostgres = (): string => {
    let text = '{';
    for (let index = 0; index < values.length; index += 1) {
      const value = values[index];
      if (index > 0) {
        text += ',';
      }
      if (value === null || value === undefined) {
        text += 'NULL';
      } else if (Number.isFinite(value)) {
        text += value;
      } else {
        text += Number.isNaN(value) ? 'NaN' : value > 0 ? 'Infinity' : '-Infinity';
      }
    }
    return `${text}}`;
  };
  // node-postgres sends what `toPostgres` returns; the query builder passes the object through as a parameter.
  return { toPostgres } as unknown as number[];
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

  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
};
