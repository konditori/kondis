import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { sql } from 'kysely';

import { DataExportScope } from 'src/enum';
import { EXPORT_FORMAT } from 'src/export/format';
import type { DatabaseManifest } from 'src/export/server-export';
import type { DatabaseRepository } from 'src/repositories/database.repository';
import type { KondisDatabase, KondisTransaction } from 'src/types';

// Rows sent to PostgreSQL per INSERT.
const INSERT_BATCH = 500;

export type RestoreLog = (message: string) => void;

export type RestoreResult = { tables: number; rows: number; lastMigration: string };

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

/**
The extracted server export: the directory given, or its kondis-server-export folder when given the directory the
parts were extracted into.
*/
export const findExportRoot = async (directory: string): Promise<string> => {
  const nested = join(directory, EXPORT_FORMAT[DataExportScope.Server].root);
  if (await exists(join(nested, 'manifest.json'))) {
    return nested;
  }
  if (await exists(join(directory, 'manifest.json'))) {
    return directory;
  }
  throw new Error(
    `No manifest.json in ${directory}. Extract every part of the export into one directory and pass that directory.`,
  );
};

const sha256File = async (path: string): Promise<string> => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk as Buffer);
  }
  return hash.digest('hex');
};

/**
Checks every database file against checksums.sha256, so a damaged or missing part stops the restore before it
changes anything.
*/
// pg_constraint names a table with quotes when it needs them, as in "user".
const unquote = (name: string) => name.replaceAll('"', '');

const verifyDatabaseFiles = async (root: string, schema: DatabaseManifest): Promise<void> => {
  const checksums = new Map<string, string>();
  const listing = await readFile(join(root, 'checksums.sha256'), 'utf8');
  for (const line of listing.split('\n')) {
    const separator = line.indexOf('  ');
    if (separator > 0) {
      checksums.set(line.slice(separator + 2), line.slice(0, separator));
    }
  }
  const paths = ['database/_schema.json', ...schema.tables.flatMap((table) => table.files)];
  for (const path of paths) {
    const expected = checksums.get(path);
    if (!expected) {
      throw new Error(`checksums.sha256 does not list ${path}`);
    }
    if (!(await exists(join(root, path)))) {
      throw new Error(`${path} is missing. Extract every part of the export into the same directory.`);
    }
    if ((await sha256File(join(root, path))) !== expected) {
      throw new Error(`${path} does not match its checksum; the export is damaged`);
    }
  }
};

/**
The tables in an order that inserts every row after the rows its foreign keys point at. Tables in a cycle, which
the schema does not have today, are loaded last.
*/
const loadOrder = async (transaction: KondisTransaction, tables: string[]): Promise<string[]> => {
  const result = await sql<{ child: string; parent: string }>`
    SELECT conrelid::regclass::text AS child, confrelid::regclass::text AS parent
    FROM pg_constraint
    WHERE contype = 'f' AND connamespace = 'public'::regnamespace
  `.execute(transaction);
  const included = new Set(tables);
  const parents = new Map(tables.map((table) => [table, new Set<string>()]));
  for (const { child, parent } of result.rows) {
    const from = unquote(child);
    const to = unquote(parent);
    if (included.has(from) && included.has(to) && from !== to) {
      parents.get(from)!.add(to);
    }
  }
  const ordered: string[] = [];
  const placed = new Set<string>();
  let progressed = true;
  while (progressed && ordered.length < tables.length) {
    progressed = false;
    for (const table of tables) {
      if (placed.has(table) || [...parents.get(table)!].some((parent) => !placed.has(parent))) {
        continue;
      }

      ordered.push(table);
      placed.add(table);
      progressed = true;
    }
  }
  return [...ordered, ...tables.filter((table) => !placed.has(table))];
};

// Only a line feed ends a line. node:readline also splits at U+2028 and U+2029, which JSON text holds as they are.
async function* readLines(path: string): AsyncGenerator<string> {
  let line = '';
  for await (const chunk of createReadStream(path, 'utf8')) {
    const pieces = (chunk as string).split('\n');
    for (const piece of pieces.slice(0, -1)) {
      yield line + piece;
      line = '';
    }
    line += pieces.at(-1)!;
  }
  if (line) {
    yield line;
  }
}

const insertBatch = async (
  transaction: KondisTransaction,
  table: string,
  columns: string[],
  rows: string[],
): Promise<void> => {
  const list = sql.join(columns.map((column) => sql.ref(column)));
  await sql`
    INSERT INTO ${sql.table(table)} (${list}) OVERRIDING SYSTEM VALUE
    SELECT ${list} FROM jsonb_populate_recordset(NULL::${sql.table(table)}, ${`[${rows.join(',')}]`}::jsonb)
  `.execute(transaction);
};

/**
Loads a server export into an empty database: migrates it to the export's version, replaces the contents of every
exported table in one transaction, then migrates to the newest version this build knows.
*/
export const restoreServerExport = async (
  db: KondisDatabase,
  migrations: Pick<DatabaseRepository, 'migrateTo' | 'runMigrations' | 'listMigrations'>,
  directory: string,
  log: RestoreLog = console.log,
): Promise<RestoreResult> => {
  const root = await findExportRoot(directory);
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8')) as {
    format?: string;
    format_version?: number;
  };
  const expected = EXPORT_FORMAT[DataExportScope.Server];
  if (manifest.format !== expected.format) {
    throw new Error(`This is a ${manifest.format ?? 'unknown'} export, not a server export`);
  }
  if (manifest.format_version !== expected.version) {
    throw new Error(
      `Server export format ${manifest.format_version} is not supported; this build reads ${expected.version}`,
    );
  }
  const schema = JSON.parse(await readFile(join(root, 'database/_schema.json'), 'utf8')) as DatabaseManifest;
  if (!schema.last_migration) {
    throw new Error('The export does not say which migration its database was at');
  }
  const known = await migrations.listMigrations();
  if (!known.includes(schema.last_migration)) {
    throw new Error(
      `The export comes from a newer Kondis (migration ${schema.last_migration}). Restore it with that version or newer.`,
    );
  }

  log('Checking the export against its checksums');
  await verifyDatabaseFiles(root, schema);

  const users = await sql<{ present: boolean }>`
    SELECT to_regclass('public."user"') IS NOT NULL AS present
  `.execute(db);
  if (users.rows[0]?.present) {
    const count = await sql<{ count: string }>`SELECT count(*) AS count FROM "user"`.execute(db);
    if (Number(count.rows[0]?.count) > 0) {
      throw new Error('The database already has accounts. Restore into an empty database.');
    }
  }

  log(`Migrating the database to ${schema.last_migration}`);
  await migrations.migrateTo(schema.last_migration);

  let rows = 0;
  await db.transaction().execute(async (transaction) => {
    const names = schema.tables.map((table) => table.name);
    // Migrations seed some tables, such as the built-in exercises; the export holds their full contents.
    await sql`TRUNCATE ${sql.join(names.map((name) => sql.table(name)))} CASCADE`.execute(transaction);
    const byName = new Map(schema.tables.map((table) => [table.name, table]));
    for (const name of await loadOrder(transaction, names)) {
      const table = byName.get(name)!;
      const columns = table.columns.filter((column) => !column.generated).map((column) => column.name);
      let batch: string[] = [];
      let loaded = 0;
      for (const file of table.files) {
        for await (const line of readLines(join(root, file))) {
          batch.push(line);
          if (batch.length >= INSERT_BATCH) {
            await insertBatch(transaction, name, columns, batch);
            loaded += batch.length;
            batch = [];
          }
        }
      }
      if (batch.length > 0) {
        await insertBatch(transaction, name, columns, batch);
        loaded += batch.length;
      }
      if (loaded !== table.rows) {
        throw new Error(`${name} has ${loaded} rows in its files but the export lists ${table.rows}`);
      }
      rows += loaded;
      log(`Loaded ${loaded} row(s) into ${name}`);
    }

    // Sequences restart after the highest value loaded, so new rows do not collide with restored ones.
    await sql`
      DO $$
      DECLARE item record;
      BEGIN
        FOR item IN
          SELECT s.oid::regclass AS sequence, t.oid::regclass AS tbl, a.attname AS col
          FROM pg_class s
          JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
          JOIN pg_class t ON t.oid = d.refobjid
          JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
          WHERE s.relkind = 'S' AND s.relnamespace = 'public'::regnamespace
        LOOP
          EXECUTE format(
            'SELECT setval(%s, coalesce((SELECT max(%I) FROM %s), 0) + 1, false)',
            quote_literal(item.sequence::text), item.col, item.tbl
          );
        END LOOP;
      END $$
    `.execute(transaction);
  });

  log('Applying newer migrations');
  await migrations.runMigrations();
  return { tables: schema.tables.length, rows, lastMigration: schema.last_migration };
};
