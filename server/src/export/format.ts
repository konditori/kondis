import { DataExportScope } from 'src/enum';
import type { ExportEntry } from 'src/export/types';

/**
The format identifiers a manifest carries. A reader checks `format` and refuses a `format_version` it does not know;
additions that old readers can ignore keep the version, anything else bumps it.
*/
export const EXPORT_FORMAT = {
  [DataExportScope.User]: { format: 'kondis-takeout', version: 1, root: 'kondis-takeout', prefix: 'kondis-takeout' },
  [DataExportScope.Server]: {
    format: 'kondis-server-export',
    version: 1,
    root: 'kondis-server-export',
    prefix: 'kondis-server',
  },
} as const satisfies Record<DataExportScope, { format: string; version: number; root: string; prefix: string }>;

const GIBIBYTE = 1024 ** 3;

// The part sizes offered, as Google Takeout offers them: smaller parts suit FAT32 drives and flaky downloads.
export const EXPORT_PART_SIZES = [1 * GIBIBYTE, 2 * GIBIBYTE, 4 * GIBIBYTE] as const;
export const DEFAULT_EXPORT_PART_SIZE = 2 * GIBIBYTE;

// How long a finished export can be downloaded before it is deleted.
export const EXPORT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const encoder = new TextEncoder();

export const textEntry = (path: string, text: string, modified?: Date): ExportEntry => {
  const data = encoder.encode(text);
  return { path, size: data.length, data, compress: true, modified };
};

export const jsonEntry = (path: string, value: unknown, modified?: Date): ExportEntry =>
  textEntry(path, `${JSON.stringify(value, undefined, 2)}\n`, modified);

export const jsonlEntry = (path: string, rows: Iterable<unknown>, modified?: Date): ExportEntry => {
  let text = '';
  for (const row of rows) {
    text += `${JSON.stringify(row)}\n`;
  }
  return textEntry(path, text, modified);
};

type CsvValue = string | number | boolean | Date | null | undefined;

const csvCell = (value: CsvValue): string => {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'number') {
    return String(value);
  }
  const raw = value instanceof Date ? value.toISOString() : String(value);
  // A spreadsheet would run a text that starts like this as a formula, and other people choose some of these names.
  const text = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(text) || text !== text.trim() ? `"${text.replaceAll('"', '""')}"` : text;
};

/**
RFC 4180 CSV with a header row and CRLF line ends, which spreadsheets and CSV libraries all read.
*/
export const toCsv = (columns: readonly string[], rows: Iterable<readonly CsvValue[]>): string => {
  let text = `${columns.map((column) => csvCell(column)).join(',')}\r\n`;
  for (const row of rows) {
    text += `${row.map((value) => csvCell(value)).join(',')}\r\n`;
  }
  return text;
};

export const csvEntry = (
  path: string,
  columns: readonly string[],
  rows: Iterable<readonly CsvValue[]>,
  modified?: Date,
): ExportEntry => textEntry(path, toCsv(columns, rows), modified);

export const toDate = (value: Date | string): Date => (value instanceof Date ? value : new Date(value));

export const isoOrNull = (value: Date | string | null | undefined): string | null =>
  value === null || value === undefined ? null : toDate(value).toISOString();

/**
The wall-clock time an activity started where it was recorded, as ISO 8601 with its UTC offset, or null when the
offset is unknown.
*/
export const localTime = (startedAt: Date | string, offsetMinutes: number | null): string | null => {
  if (offsetMinutes === null) {
    return null;
  }
  const local = new Date(toDate(startedAt).getTime() + offsetMinutes * 60_000).toISOString().slice(0, 19);
  const sign = offsetMinutes < 0 ? '-' : '+';
  const absolute = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, '0');
  const minutes = String(absolute % 60).padStart(2, '0');
  return `${local}${sign}${hours}:${minutes}`;
};

/**
A lower-case ASCII slug of at most `maximum` characters for a folder name, or '' when nothing usable is left.
*/
export const slug = (value: string | null | undefined, maximum = 40): string =>
  (value ?? '')
    .normalize('NFKD')
    .replaceAll(/[\u{300}-\u{36F}]/gu, '')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, maximum)
    .replaceAll(/-+$/g, '');

/**
An activity's folder, `activities/2026/2026-12-14_0715_morning-run_1a2b3c4d`: sorted by when it started in local
time, readable, and told apart from others of the same minute and name by the id's first eight characters.
*/
export const activityFolder = (activity: {
  id: string;
  started_at: Date | string;
  timezone_offset_minutes: number | null;
  name: string | null;
  sport: string;
}): string => {
  const local = localTime(activity.started_at, activity.timezone_offset_minutes ?? 0)!;
  const date = local.slice(0, 10);
  const time = local.slice(11, 16).replace(':', '');
  const name = slug(activity.name) || slug(activity.sport) || 'activity';
  return `activities/${date.slice(0, 4)}/${date}_${time}_${name}_${activity.id.replaceAll('-', '').slice(0, 8)}`;
};

// The file name of part `index`, kondis-takeout-20261217T153000Z-001.zip, sorted the way the parts go.
export const exportPartName = (scope: DataExportScope, createdAt: Date, index: number): string => {
  const stamp = createdAt
    .toISOString()
    .replaceAll(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
  return `${EXPORT_FORMAT[scope].prefix}-${stamp}-${String(index).padStart(3, '0')}.zip`;
};

const xml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export type GpxStreams = {
  time?: number[];
  latitude?: number[];
  longitude?: number[];
  altitude?: number[];
  heartrate?: number[];
  cadence?: number[];
  power?: number[];
  temperature?: number[];
};

const finite = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value);

/**
When each sample was recorded, as ISO 8601, from the seconds since the start in the time stream.
*/
export const sampleTimestamps = (startedAt: Date | string, time: readonly number[] = []): (string | undefined)[] => {
  const start = toDate(startedAt).getTime();
  return time.map((offset) => (finite(offset) ? new Date(start + offset * 1000).toISOString() : undefined));
};

/**
A GPX 1.1 track of an activity's samples, with heart rate, cadence and temperature in Garmin's TrackPointExtension
and power in a <power> element, the way Strava and Garmin write them. Undefined without coordinates. `timestamps`
are those of `streams.time`, for a caller that has them already.
*/
export const toGpx = (
  activity: { name: string | null; sport: string; started_at: Date | string; description?: string | null },
  streams: GpxStreams,
  timestamps = sampleTimestamps(activity.started_at, streams.time),
): string | undefined => {
  const { latitude, longitude } = streams;
  if (!latitude?.length || !longitude?.length) {
    return undefined;
  }
  const points: string[] = [];
  for (let index = 0; index < Math.min(latitude.length, longitude.length); index += 1) {
    const lat = latitude[index];
    const lon = longitude[index];
    if (!finite(lat) || !finite(lon) || (lat === 0 && lon === 0)) {
      continue;
    }
    let point = `<trkpt lat="${lat}" lon="${lon}">`;
    const altitude = streams.altitude?.[index];
    if (finite(altitude)) {
      point += `<ele>${altitude}</ele>`;
    }
    const timestamp = timestamps[index];
    if (timestamp) {
      point += `<time>${timestamp}</time>`;
    }
    const heartrate = streams.heartrate?.[index];
    const cadence = streams.cadence?.[index];
    const temperature = streams.temperature?.[index];
    const power = streams.power?.[index];
    if (finite(heartrate) || finite(cadence) || finite(temperature) || finite(power)) {
      point += '<extensions>';
      if (finite(power)) {
        point += `<power>${Math.round(power)}</power>`;
      }
      if (finite(heartrate) || finite(cadence) || finite(temperature)) {
        point += '<gpxtpx:TrackPointExtension>';
        if (finite(temperature)) {
          point += `<gpxtpx:atemp>${temperature}</gpxtpx:atemp>`;
        }
        if (finite(heartrate)) {
          point += `<gpxtpx:hr>${Math.round(heartrate)}</gpxtpx:hr>`;
        }
        if (finite(cadence)) {
          point += `<gpxtpx:cad>${Math.round(cadence)}</gpxtpx:cad>`;
        }
        point += '</gpxtpx:TrackPointExtension>';
      }
      point += '</extensions>';
    }
    points.push(`${point}</trkpt>`);
  }
  if (points.length === 0) {
    return undefined;
  }
  const name = activity.name ?? activity.sport;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Kondis" xmlns="http://www.topografix.com/GPX/1/1"',
    ' xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"',
    ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"',
    // The first part is the name of the namespace, exactly as in xmlns above.
    // eslint-disable-next-line unicorn/prefer-https
    ' xsi:schemaLocation="http://www.topografix.com/GPX/1/1 https://www.topografix.com/GPX/1/1/gpx.xsd">',
    `<metadata><name>${xml(name)}</name><time>${toDate(activity.started_at).toISOString()}</time></metadata>`,
    `<trk><name>${xml(name)}</name>${activity.description ? `<desc>${xml(activity.description)}</desc>` : ''}<type>${xml(activity.sport)}</type><trkseg>`,
    ...points,
    '</trkseg></trk>',
    '</gpx>',
    '',
  ].join('\n');
};
