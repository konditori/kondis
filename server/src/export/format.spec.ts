import { describe, expect, it } from 'vitest';

import { DataExportScope } from 'src/enum';
import { activityFolder, exportPartName, localTime, sampleTimestamps, slug, toCsv, toGpx } from 'src/export/format';

describe('toCsv', () => {
  it('quotes only cells that need it and ends lines with CRLF', () => {
    expect(
      toCsv(
        ['id', 'name', 'note'],
        [
          [1, 'Morning run', null],
          [2, 'Hills, "steep"', ' padded'],
          [-0.5, true, new Date('2026-12-14T06:15:00Z')],
        ],
      ),
    ).toBe(
      'id,name,note\r\n1,Morning run,\r\n2,"Hills, ""steep"""," padded"\r\n-0.5,true,2026-12-14T06:15:00.000Z\r\n',
    );
  });
});

describe('sampleTimestamps', () => {
  it('adds each offset to the start and skips the ones that are not numbers', () => {
    expect(sampleTimestamps('2026-12-14T06:15:00Z', [0, 1.5, NaN, 3600])).toEqual([
      '2026-12-14T06:15:00.000Z',
      '2026-12-14T06:15:01.500Z',
      undefined,
      '2026-12-14T07:15:00.000Z',
    ]);
    expect(sampleTimestamps(new Date())).toEqual([]);
  });
});

describe('toCsv formulas', () => {
  it('keeps text that a spreadsheet would run as a formula as text', () => {
    expect(toCsv(['name'], [['=HYPERLINK("x")'], ['+1'], ['-1'], ['@SUM(1)'], ['a=b'], [-1]])).toBe(
      'name\r\n"\'=HYPERLINK(""x"")"\r\n\'+1\r\n\'-1\r\n\'@SUM(1)\r\na=b\r\n-1\r\n',
    );
  });
});

describe('localTime', () => {
  it('shows the local wall-clock time with its offset', () => {
    expect(localTime('2026-12-14T06:15:00Z', 60)).toBe('2026-12-14T07:15:00+01:00');
    expect(localTime('2026-12-14T06:15:00Z', -210)).toBe('2026-12-14T02:45:00-03:30');
    expect(localTime('2026-12-14T06:15:00Z', null)).toBeNull();
  });
});

describe('activityFolder', () => {
  it('names a folder by local start, name and id', () => {
    expect(
      activityFolder({
        id: '1a2b3c4d-0000-4000-8000-000000000000',
        started_at: '2026-12-14T06:15:00Z',
        timezone_offset_minutes: 60,
        name: 'Löpning i Skåne!',
        sport: 'run',
      }),
    ).toBe('activities/2026/2026-12-14_0715_lopning-i-skane_1a2b3c4d');
  });

  it('falls back to the sport without a usable name', () => {
    expect(
      activityFolder({
        id: 'ffffffff-0000-4000-8000-000000000000',
        started_at: '2026-01-01T00:00:00Z',
        timezone_offset_minutes: null,
        name: '🏃',
        sport: 'trail_run',
      }),
    ).toBe('activities/2026/2026-01-01_0000_trail-run_ffffffff');
  });
});

describe('slug', () => {
  it('keeps slugs short without a trailing dash', () => {
    expect(slug('a'.repeat(39) + ' b', 40)).toBe('a'.repeat(39));
  });
});

describe('exportPartName', () => {
  it('sorts parts by number', () => {
    expect(exportPartName(DataExportScope.User, new Date('2026-12-17T15:30:00.123Z'), 2)).toBe(
      'kondis-takeout-20261217T153000Z-002.zip',
    );
    expect(exportPartName(DataExportScope.Server, new Date('2026-12-17T15:30:00Z'), 12)).toBe(
      'kondis-server-20261217T153000Z-012.zip',
    );
  });
});

describe('toGpx', () => {
  it('writes a track with time, elevation and sensor extensions', () => {
    const gpx = toGpx(
      { name: 'Run & <fun>', sport: 'run', started_at: '2026-12-14T06:15:00Z' },
      {
        time: [0, 5],
        latitude: [59.3, 59.31],
        longitude: [18, 18.01],
        altitude: [12.5, 13],
        heartrate: [120, 130.4],
        power: [200, 210],
      },
    )!;
    expect(gpx).toMatch(/xsi:schemaLocation="http:\/\/www\.topografix\.com\/GPX\/1\/1 /);
    expect(gpx).toContain('<name>Run &amp; &lt;fun&gt;</name>');
    expect(gpx).toContain(
      '<trkpt lat="59.31" lon="18.01"><ele>13</ele><time>2026-12-14T06:15:05.000Z</time><extensions><power>210</power><gpxtpx:TrackPointExtension><gpxtpx:hr>130</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>',
    );
  });

  it('has nothing to write without coordinates', () => {
    expect(
      toGpx({ name: null, sport: 'run', started_at: new Date() }, { time: [0], heartrate: [100] }),
    ).toBeUndefined();
  });
});
