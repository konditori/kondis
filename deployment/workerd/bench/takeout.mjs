// A synthetic Strava export for the import benchmark: runs and rides recorded at 1 Hz on a handful of
// repeated routes, as device .fit.gz files and phone .gpx files, a few manual entries and a few photos.
// The same seed always gives the same archive.
import { createRequire } from 'node:module';
import { deflateSync, gzipSync } from 'node:zlib';

const require = createRequire(new URL('../../../server/package.json', import.meta.url));
const { FitBaseType, FitEncoder } = require('fit-file-parser');
const { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } = require('@zip.js/zip.js');

const SEMICIRCLES_PER_DEGREE = 2 ** 31 / 180;
const METERS_PER_DEGREE = 111_320;
const HOME = { lat: 57.7, lon: 11.97 };
const MESG = { fileId: 0, session: 18, lap: 19, record: 20 };

const HEADERS = [
  'Activity ID',
  'Activity Date',
  'Activity Name',
  'Activity Type',
  'Activity Description',
  'Elapsed Time',
  'Distance',
  'Max Heart Rate',
  'Relative Effort',
  'Commute',
  'Activity Private Note',
  'Activity Gear',
  'Filename',
  'Athlete Weight',
  'Bike Weight',
  'Elapsed Time',
  'Moving Time',
  'Distance',
  'Max Speed',
  'Average Speed',
  'Elevation Gain',
  'Elevation Loss',
  'Average Heart Rate',
  'Calories',
  'Media',
];

const field = (size, baseType) => (number, value) => ({ number, size, baseType, value });
const enumField = field(1, FitBaseType.Enum);
const uint8 = field(1, FitBaseType.Uint8);
const uint16 = field(2, FitBaseType.Uint16);
const sint32 = field(4, FitBaseType.Sint32);
const uint32 = field(4, FitBaseType.Uint32);

// mulberry32
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
A closed loop of about `meters` around a centre near home. Activities of one family share the loop, so the route
matcher has matches to find, as it does in a real library.
*/
function routeFamily(rand, meters) {
  return {
    meters,
    lat: HOME.lat + (rand() - 0.5) * 0.08,
    lon: HOME.lon + (rand() - 0.5) * 0.16,
    wobble: [0.12 + rand() * 0.2, 0.05 + rand() * 0.12],
    phase: [rand() * Math.PI * 2, rand() * Math.PI * 2],
    hill: 10 + rand() * 60,
  };
}

function samples(rand, family, { speed, ride }) {
  const count = Math.round(family.meters / speed);
  const direction = rand() < 0.8 ? 1 : -1;
  const [w2, w3] = family.wobble;
  const [p2, p3] = family.phase;
  // The loop's length for a unit radius, measured, so the radius gives the wanted distance.
  const shape = (theta) => {
    const r = 1 + w2 * Math.cos(2 * theta + p2) + w3 * Math.cos(3 * theta + p3);
    return [r * Math.cos(theta), r * Math.sin(theta)];
  };
  let unit = 0;
  let previous = shape(0);
  for (let step = 1; step <= 720; step++) {
    const next = shape((step / 720) * Math.PI * 2);
    unit += Math.hypot(next[0] - previous[0], next[1] - previous[1]);
    previous = next;
  }
  const radius = family.meters / unit;
  const longitudeScale = METERS_PER_DEGREE * Math.cos((family.lat * Math.PI) / 180);
  const heartRate = 128 + rand() * 30;
  const points = [];
  let distance = 0;
  let last;
  // A receiver's error drifts a few metres over tens of seconds; it does not jump between fixes.
  const drift = [0, 0];
  for (let index = 0; index < count; index++) {
    const theta = direction * (index / (count - 1)) * Math.PI * 2;
    const [x, y] = shape(theta);
    drift[0] = drift[0] * 0.97 + (rand() - 0.5) * 2.1;
    drift[1] = drift[1] * 0.97 + (rand() - 0.5) * 2.1;
    const east = x * radius + drift[0];
    const north = y * radius + drift[1];
    if (last) {
      distance += Math.hypot(east - last[0], north - last[1]);
    }
    last = [east, north];
    points.push({
      seconds: index,
      lat: family.lat + north / METERS_PER_DEGREE,
      lon: family.lon + east / longitudeScale,
      altitude: 40 + family.hill * (0.5 + 0.5 * Math.sin(theta)) + 3 * Math.sin(theta * 7),
      heartRate: Math.round(heartRate + 12 * Math.sin(index / 180) + (rand() - 0.5) * 4),
      cadence: Math.round((ride ? 85 : 84) + (rand() - 0.5) * 6),
      power: ride ? Math.round(190 + 70 * Math.sin(index / 90) + (rand() - 0.5) * 60) : undefined,
      speed: speed * (0.92 + rand() * 0.16),
      distance,
    });
  }
  return points;
}

function fit(startedAt, points, { ride, lapMeters }) {
  const encoder = new FitEncoder();
  const at = (seconds) => FitEncoder.toFitTimestamp(new Date(startedAt.getTime() + seconds * 1000));
  encoder.writeMessage(MESG.fileId, [enumField(0, 4), uint16(1, 1), uint32(4, at(0))]);
  let lapStart = 0;
  const lap = (from, to) => {
    const first = points[from];
    const final = points[to];
    const seconds = final.seconds - first.seconds;
    const meters = final.distance - first.distance;
    encoder.writeMessage(MESG.lap, [
      uint32(253, at(final.seconds)),
      uint32(2, at(first.seconds)),
      uint32(7, seconds * 1000),
      uint32(8, seconds * 1000),
      uint32(9, Math.round(meters * 100)),
      uint16(13, Math.round((meters / Math.max(seconds, 1)) * 1000)),
      uint8(15, final.heartRate),
      uint8(16, final.heartRate + 6),
    ]);
  };
  for (const [index, point] of points.entries()) {
    const fields = [
      uint32(253, at(point.seconds)),
      sint32(0, Math.round(point.lat * SEMICIRCLES_PER_DEGREE)),
      sint32(1, Math.round(point.lon * SEMICIRCLES_PER_DEGREE)),
      uint16(2, Math.round((point.altitude + 500) * 5)),
      uint8(3, point.heartRate),
      uint8(4, point.cadence),
      uint32(5, Math.round(point.distance * 100)),
      uint32(73, Math.round(point.speed * 1000)),
    ];
    if (ride) {
      fields.push(uint16(7, Math.max(0, point.power)));
    }
    encoder.writeMessage(MESG.record, fields);
    if (point.distance - points[lapStart].distance >= lapMeters) {
      lap(lapStart, index);
      lapStart = index;
    }
  }
  const final = points.at(-1);
  if (lapStart < points.length - 1) {
    lap(lapStart, points.length - 1);
  }
  encoder.writeMessage(MESG.session, [
    uint32(253, at(final.seconds)),
    uint32(2, at(0)),
    enumField(5, ride ? 2 : 1),
    enumField(6, 0),
    uint32(7, final.seconds * 1000),
    uint32(8, final.seconds * 1000),
    uint32(9, Math.round(final.distance * 100)),
    uint16(11, Math.round(final.seconds / 5)),
    uint16(14, Math.round((final.distance / Math.max(final.seconds, 1)) * 1000)),
  ]);
  return Buffer.from(encoder.close());
}

function gpx(startedAt, points, name, ride) {
  const body = points
    .map((point) => {
      const time = new Date(startedAt.getTime() + point.seconds * 1000).toISOString();
      return (
        `<trkpt lat="${point.lat.toFixed(7)}" lon="${point.lon.toFixed(7)}"><ele>${point.altitude.toFixed(1)}</ele>` +
        `<time>${time}</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>${point.heartRate}</gpxtpx:hr>` +
        `<gpxtpx:cad>${point.cadence}</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>`
      );
    })
    .join('\n');
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?>\n<gpx creator="StravaGPX" version="1.1" ` +
      `xmlns="http://www.topografix.com/GPX/1/1" ` +
      `xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">\n` +
      `<metadata><time>${startedAt.toISOString()}</time></metadata>\n` +
      `<trk><name>${name}</name><type>${ride ? 'cycling' : 'running'}</type><trkseg>\n${body}\n</trkseg></trk></gpx>\n`,
  );
}

// A small PNG of noise, so no two photos share a checksum.
function png(rand, width = 640, height = 480) {
  const chunk = (name, data) => {
    const payload = Buffer.concat([Buffer.from(name), data]);
    let crc = 0xff_ff_ff_ff;
    for (const byte of payload) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) {
        crc = (crc >>> 1) ^ (crc & 1 ? 0xed_b8_83_20 : 0);
      }
    }
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const checksum = Buffer.alloc(4);
    checksum.writeUInt32BE((crc ^ 0xff_ff_ff_ff) >>> 0);
    return Buffer.concat([size, payload, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  const pixels = Buffer.alloc(height * (1 + width * 3));
  const base = [rand() * 256, rand() * 256, rand() * 256];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let channel = 0; channel < 3; channel++) {
        pixels[y * (1 + width * 3) + 1 + x * 3 + channel] = (base[channel] + x / 4 + y / 3 + rand() * 24) % 256;
      }
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels, { level: 1 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const csvRow = (fields) => fields.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(',');

const stravaDate = (date) =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);

/**
Build the archive in memory. `activities` counts every row: about 70% runs, 25% rides and 5% manual entries;
`photoEvery` gives every nth recorded activity one photo (0 for none).
*/
export async function makeTakeout({ activities = 300, seed = 1, photoEvery = 25 } = {}) {
  const rand = random(seed);
  const runRoutes = [5000, 5000, 7500, 10_000, 10_000, 12_500, 15_000, 21_100].map((meters) =>
    routeFamily(rand, meters),
  );
  const rideRoutes = [25_000, 40_000, 40_000, 60_000, 90_000].map((meters) => routeFamily(rand, meters));
  const files = new Map();
  const rows = [];
  const media = ['Media Filename,Media Caption'];
  const summary = { runs: 0, rides: 0, manual: 0, photos: 0, samples: 0, fit: 0, gpx: 0 };
  // The newest activity is a week old, and the library goes back one activity every two days or so.
  let startedAt = new Date(Date.UTC(2026, 10, 1, 6, 30));
  for (let index = 0; index < activities; index++) {
    startedAt = new Date(startedAt.getTime() - (1 + rand() * 2.5) * 86_400_000);
    const id = 9_000_000_000 + index;
    const kind = rand();
    if (kind < 0.05) {
      summary.manual++;
      rows.push(
        csvRow([
          id, stravaDate(startedAt), `Manual session ${index}`, 'Workout', '', 2700, 0, '', '', '', '', '', '',
          '', '', 2700, 2700, 0, '', '', 0, '', 132, 300, '',
        ]),
      );
      continue;
    }
    const ride = kind < 0.3;
    const families = ride ? rideRoutes : runRoutes;
    const family = families[Math.floor(rand() * families.length)];
    const speed = ride ? 6.5 + rand() * 2 : 2.6 + rand() * 0.9;
    const points = samples(rand, family, { speed, ride });
    const final = points.at(-1);
    const name = `${ride ? 'Ride' : 'Run'} ${index}`;
    const phone = rand() < 0.15;
    const filename = `activities/${id}.${phone ? 'gpx' : 'fit.gz'}`;
    files.set(
      filename,
      phone
        ? gpx(startedAt, points, name, ride)
        : gzipSync(fit(startedAt, points, { ride, lapMeters: ride ? 5000 : 1000 }), { level: 6 }),
    );
    summary[ride ? 'rides' : 'runs']++;
    summary[phone ? 'gpx' : 'fit']++;
    summary.samples += points.length;
    let photo = '';
    if (photoEvery > 0 && (summary.runs + summary.rides) % photoEvery === 0) {
      photo = `media/${id}.png`;
      files.set(photo, png(rand));
      media.push(`${photo},"Photo from ${name}"`);
      summary.photos++;
    }
    rows.push(
      csvRow([
        id, stravaDate(startedAt), name, ride ? 'Ride' : 'Run', '', final.seconds,
        (final.distance / 1000).toFixed(2), '', '', '', '', '', filename, '', '', final.seconds, final.seconds,
        final.distance.toFixed(1), '', (final.distance / final.seconds).toFixed(3), '', '', '', '', photo,
      ]),
    );
  }
  files.set('activities.csv', Buffer.from('\u{FEFF}' + [csvRow(HEADERS), ...rows].join('\r\n') + '\r\n'));
  files.set('media.csv', Buffer.from(media.join('\r\n') + '\r\n'));
  files.set(
    'profile.csv',
    Buffer.from('Athlete ID,Email Address,First Name,Last Name\r\n1,bench@example.com,Bench,Runner\r\n'),
  );

  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, level: 1 });
  for (const [name, bytes] of files) {
    await writer.add(name, new Uint8ArrayReader(bytes));
  }
  return { archive: Buffer.from(await writer.close()), summary };
}
