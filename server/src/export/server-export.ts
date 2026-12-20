import type { StorageListPage } from 'src/contracts/storage.repository';
import type { ExportPartSequence } from 'src/export/archive';
import { jsonEntry, textEntry } from 'src/export/format';
import { serverExportReadme } from 'src/export/readme';
import { SERVER_EXPORT_FILE_PREFIXES, SERVER_EXPORT_TABLES } from 'src/export/table-policy';
import type { ExportCursor, ExportProgress } from 'src/export/types';
import { exportFileData, type ExportFileSource } from 'src/export/user-takeout';
import type { ExportRepository, ExportTable } from 'src/repositories/export.repository';
import type { KondisExecutor } from 'src/types';

const MEBIBYTE = 1024 * 1024;
// Rows read per query, and the size a table's JSON Lines file is cut at. Both keep memory well inside workerd's.
const ROW_PAGE = 2000;
const TABLE_FILE_BYTES = 32 * MEBIBYTE;
const FILE_PAGE = 500;

type Repository = Pick<ExportRepository, 'inSnapshot' | 'listTables' | 'getLastMigration' | 'readTablePage'>;

export type ExportFileLister = {
  list: (prefix: string, cursor?: string, limit?: number) => Promise<StorageListPage>;
};

export type DatabaseManifest = {
  last_migration: string | null;
  tables: { name: string; rows: number; files: string[]; columns: ExportTable['columns'] }[];
  excluded: { name: string; reason: string }[];
};

const tableFile = (table: string, index: number): string => `database/${table}/${String(index).padStart(5, '0')}.jsonl`;

/**
The whole server: every table that matters as JSON Lines, read in one snapshot, then the stored files as they are.
The database section rolls over as many parts as it needs within its pass; files then fill one part per pass.
*/
export class ServerExportWriter {
  constructor(
    private readonly repository: Repository,
    private readonly files: ExportFileSource & ExportFileLister,
    private readonly progress: ExportProgress,
  ) {}

  async pass(cursor: ExportCursor, parts: ExportPartSequence): Promise<ExportCursor> {
    let position = cursor;
    if (position.section === 'database') {
      await this.repository.inSnapshot((executor) => this.writeDatabase(executor, parts));
      position = { section: 'files', prefix: 0 };
      parts.checkpoint(position);
    }
    while (position.section === 'files') {
      if (position.prefix >= SERVER_EXPORT_FILE_PREFIXES.length) {
        position = { section: 'done' };
        parts.checkpoint(position);
        break;
      }
      const page = await this.files.list(SERVER_EXPORT_FILE_PREFIXES[position.prefix], position.page, FILE_PAGE);
      for (const object of page.objects) {
        if (position.after !== undefined && object.path <= position.after) {
          continue;
        }
        const path = object.path;
        const added = await parts.add([
          {
            path: `files/${path}`,
            size: object.size,
            compress: false,
            data: exportFileData(this.files, path, object.size),
          },
        ]);
        if (!added) {
          return position;
        }
        this.progress.files = (this.progress.files ?? 0) + 1;
        this.progress.bytes = (this.progress.bytes ?? 0) + object.size;
        position = { ...position, after: path };
        parts.checkpoint(position);
      }
      position = page.cursor
        ? { section: 'files', prefix: position.prefix, page: page.cursor }
        : { section: 'files', prefix: position.prefix + 1 };
      parts.checkpoint(position);
    }
    return position;
  }

  private async writeDatabase(executor: KondisExecutor, parts: ExportPartSequence): Promise<void> {
    const tables = await this.repository.listTables(executor);
    const unknown = tables.filter((table) => !(table.name in SERVER_EXPORT_TABLES)).map((table) => table.name);
    if (unknown.length > 0) {
      throw new Error(`No export policy for table(s) ${unknown.join(', ')}; add them to SERVER_EXPORT_TABLES`);
    }
    const manifest: DatabaseManifest = {
      last_migration: (await this.repository.getLastMigration(executor)) ?? null,
      tables: [],
      excluded: [],
    };
    await parts.add([textEntry('README.md', serverExportReadme())], { roll: true });

    for (const table of tables) {
      const policy = SERVER_EXPORT_TABLES[table.name as keyof typeof SERVER_EXPORT_TABLES];
      if (policy !== 'include') {
        manifest.excluded.push({ name: table.name, reason: policy.exclude });
        continue;
      }
      const written = { name: table.name, rows: 0, files: [] as string[], columns: table.columns };
      let after: string | undefined;
      let text = '';
      const flush = async (): Promise<void> => {
        const path = tableFile(table.name, written.files.length + 1);
        written.files.push(path);
        await parts.add([textEntry(path, text)], { roll: true });
        text = '';
      };
      for (;;) {
        const rows = await this.repository.readTablePage(table, after, ROW_PAGE, executor);
        for (const row of rows) {
          text += `${row.row}\n`;
          if (text.length >= TABLE_FILE_BYTES) {
            await flush();
          }
        }
        written.rows += rows.length;
        if (rows.length < ROW_PAGE) {
          break;
        }
        after = rows.at(-1)!.ctid;
      }
      // An empty table still gets a file, so every included table is there to be loaded.
      if (text.length > 0 || written.files.length === 0) {
        await flush();
      }
      manifest.tables.push(written);
      this.progress.tables = (this.progress.tables ?? 0) + 1;
      this.progress.rows = (this.progress.rows ?? 0) + written.rows;
    }
    await parts.add([jsonEntry('database/_schema.json', manifest)], { roll: true });
  }
}
