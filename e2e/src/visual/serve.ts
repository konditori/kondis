/* eslint-disable unicorn/no-null -- Match nullable API fields in fixtures. */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '../../..');

// The landing page previews show a small feed built from the demo environment's GPS routes.
// Avatars come from the test-assets submodule when it is checked out.
type Point = readonly [latitude: number, longitude: number, altitude: number];

const routesModule = resolve(root, 'server/src/demo/demo-routes.ts');
const landingMedia = resolve(root, 'test/test-assets/demo/v1');

const athletes = {
  john: { id: 'landing-john', firstName: 'John', lastName: 'Doe', avatar: 'john-doe.jpg' },
  sofia: { id: 'landing-sofia', firstName: 'Sofia', lastName: 'Berg', avatar: 'sofia-berg.jpg' },
  marcus: { id: 'landing-marcus', firstName: 'Marcus', lastName: 'Lee', avatar: 'marcus-lee.jpg' },
};

const specs = [
  {
    id: 'landing-djurgarden',
    route: 'djurgarden',
    athlete: athletes.john,
    sport: 'run',
    name: 'Djurgården x2',
    description: 'Catching the early morning in the green areas of Stockholm ☀️',
    tags: [],
    startedAt: '2026-08-29T03:42:00Z',
    elapsedTime: 4480,
    avgHr: 151,
    calories: 812,
    likeCount: 2,
    commentCount: 3,
    topBestEfforts: [{ type: '10k', value: 2640, overallRank: 2, yearRank: 1 }],
  },
  {
    id: 'landing-island-ride',
    route: 'lidingo',
    athlete: athletes.sofia,
    sport: 'ride',
    name: 'Island ride',
    description: 'Cold afternoon but beautiful sunset.',
    tags: ['commute'],
    startedAt: '2026-08-27T15:05:00Z',
    elapsedTime: 6720,
    avgHr: 143,
    calories: 1124,
    likeCount: 2,
    commentCount: 1,
    topBestEfforts: [],
  },
  {
    id: 'landing-munksjon',
    route: 'munksjon',
    athlete: athletes.marcus,
    sport: 'run',
    name: 'Munksjön 5k',
    description: 'Round the lake we go',
    tags: ['workout'],
    startedAt: '2026-08-25T16:20:00Z',
    elapsedTime: 2040,
    avgHr: 158,
    calories: 594,
    likeCount: 2,
    commentCount: 1,
    topBestEfforts: [],
  },
];

function haversine(a: Point, b: Point) {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const dLat = radians(b[0] - a[0]);
  const dLon = radians(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a[0])) * Math.cos(radians(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

async function landingFeed(mediaBaseUrl: string) {
  const routes = (await import(pathToFileURL(routesModule).href)) as Record<string, readonly Point[]>;
  return specs.map((spec) => {
    const points = routes[spec.route];
    let distance = 0;
    let elevationGain = 0;
    let elevationLoss = 0;
    for (let index = 1; index < points.length; index++) {
      distance += haversine(points[index - 1], points[index]);
      const climb = points[index][2] - points[index - 1][2];
      if (climb > 0) {
        elevationGain += climb;
      } else {
        elevationLoss -= climb;
      }
    }
    const movingTime = Math.round(spec.elapsedTime * 0.97);
    const { avatar, ...athlete } = spec.athlete;
    return {
      id: spec.id,
      userId: athlete.id,
      athlete: {
        ...athlete,
        avatarUrl: existsSync(resolve(landingMedia, 'avatars', avatar)) ? `${mediaBaseUrl}/avatars/${avatar}` : null,
      },
      sport: spec.sport,
      name: spec.name,
      description: spec.description,
      excludeFromRankings: false,
      tags: spec.tags,
      startedAt: spec.startedAt,
      timezoneOffsetMinutes: 120,
      metrics: {
        elapsedTime: spec.elapsedTime,
        movingTime,
        distance,
        elevationGain,
        elevationLoss,
        avgSpeed: distance / movingTime,
        avgHr: spec.avgHr,
        calories: spec.calories,
      },
      createdAt: spec.startedAt,
      updatedAt: spec.startedAt,
      track: { type: 'LineString', coordinates: points.map(([latitude, longitude]) => [longitude, latitude]) },
      images: [],
      likeCount: spec.likeCount,
      commentCount: spec.commentCount,
      viewerLiked: false,
      achievementCount: spec.topBestEfforts.length,
      topBestEfforts: spec.topBestEfforts,
      bestEfforts: [],
      analysis: null,
      matchedRouteCount: 0,
    };
  });
}

const user = {
  id: 'visual-user',
  email: 'runner@example.invalid',
  firstName: 'Alex',
  lastName: 'Runner',
  role: 'admin',
  avatarUrl: null,
};
const route: [number, number][] = Array.from({ length: 60 }, (_, index) => [
  18.06 + Math.sin(index / 10) * 0.01,
  59.33 + index * 0.0002,
]);
const activity = {
  id: 'visual-run',
  userId: user.id,
  athlete: user,
  sport: 'run',
  name: 'Morning run',
  description: 'An easy loop by the water before breakfast.',
  excludeFromRankings: false,
  tags: ['long_run'],
  startedAt: '2026-09-20T07:00:00Z',
  timezoneOffsetMinutes: 120,
  metrics: {
    elapsedTime: 2100,
    movingTime: 2050,
    distance: 6800,
    elevationGain: 64,
    elevationLoss: 60,
    avgSpeed: 3.31,
    avgHr: 148,
    calories: 425,
  },
  createdAt: '2026-09-20T07:00:00Z',
  updatedAt: '2026-09-20T07:00:00Z',
  track: { type: 'LineString', coordinates: route },
  images: [],
  likeCount: 3,
  commentCount: 0,
  viewerLiked: false,
  achievementCount: 0,
  topBestEfforts: [],
  bestEfforts: [],
  analysis: null,
  matchedRouteCount: 0,
};
const types = [
  { type: 'run', averageMetric: 'pace', showAveragePower: false, bestEffortGroup: 'run' },
  { type: 'ride', averageMetric: 'speed', showAveragePower: true, bestEffortGroup: 'ride' },
];
const strengthSummary = (name: string, weightKg: number, recordCount: number) => ({
  workoutId: `workout-${name}`,
  durationSeconds: 3900,
  exerciseCount: 5,
  workingSets: 17,
  reps: 102,
  volumeKg: 8420,
  recordCount,
  topSets: [
    { exerciseId: 'squat', exerciseName: 'Squat', weightKg: weightKg - 20, reps: 5 },
    { exerciseId: 'deadlift', exerciseName: 'Deadlift', weightKg, reps: 3 },
  ],
  records: Array.from({ length: recordCount }, () => ({
    exerciseId: 'deadlift',
    exerciseName: 'Deadlift',
    kind: 'heaviest',
    value: weightKg,
    previousValue: weightKg - 5,
    weightKg,
    reps: 3,
  })),
  exercises: [],
  year: 2026,
  weightUnit: 'kg',
});
// A month and a half of mixed training for the You page.
const profileActivities = [
  {
    day: '2026-12-14T06:40:00Z',
    sport: 'run',
    name: 'Morning run',
    distance: 10_200,
    time: 3130,
    speed: 3.26,
    records: 2,
  },
  {
    day: '2026-12-12T16:05:00Z',
    sport: 'weight_training',
    name: 'Pull day',
    strength: strengthSummary('pull', 160, 1),
  },
  { day: '2026-12-11T07:30:00Z', sport: 'ride', name: 'Commute', distance: 14_800, time: 2282, speed: 6.48 },
  { day: '2026-12-09T17:10:00Z', sport: 'weight_training', name: 'Leg day', strength: strengthSummary('legs', 150, 0) },
  {
    day: '2026-12-07T08:00:00Z',
    sport: 'run',
    name: 'Long run along the water',
    distance: 21_400,
    time: 7020,
    speed: 3.05,
  },
  {
    day: '2026-11-29T09:00:00Z',
    sport: 'ride',
    name: 'Island loop',
    distance: 62_300,
    time: 8640,
    speed: 7.21,
    records: 1,
  },
  { day: '2026-11-26T06:45:00Z', sport: 'run', name: null, distance: 6800, time: 2050, speed: 3.31 },
].map((entry, index) => ({
  ...activity,
  id: `profile-${index}`,
  sport: entry.sport,
  name: entry.name,
  tags: [],
  startedAt: entry.day,
  timezoneOffsetMinutes: 60,
  track: null,
  achievementCount: entry.records ?? 0,
  metrics:
    'distance' in entry
      ? {
          ...activity.metrics,
          distance: entry.distance,
          movingTime: entry.time,
          elapsedTime: entry.time,
          avgSpeed: entry.speed,
        }
      : { ...activity.metrics, distance: null, movingTime: 3900, elapsedTime: 3900, avgSpeed: null },
  strength: 'strength' in entry ? entry.strength : undefined,
}));
const profileTotals = {
  months: [
    { month: '2026-12', sport: 'ride', count: 1, distance: 14_800, movingTime: 2282, volumeKg: 0 },
    { month: '2026-12', sport: 'run', count: 2, distance: 31_600, movingTime: 10_150, volumeKg: 0 },
    { month: '2026-12', sport: 'weight_training', count: 2, distance: 0, movingTime: 7800, volumeKg: 16_840 },
    { month: '2026-11', sport: 'ride', count: 1, distance: 62_300, movingTime: 8640, volumeKg: 0 },
    { month: '2026-11', sport: 'run', count: 1, distance: 6800, movingTime: 2050, volumeKg: 0 },
  ],
};
const profileLift = (id: string, name: string, estimate: number, weightKg: number, reps: number) => ({
  exercise: {
    id,
    key: null,
    name,
    equipment: 'barbell',
    measure: 'weight_reps',
    category: 'legs',
    unilateral: false,
    custom: false,
    archived: false,
  },
  e1rm: { value: estimate, weightKg, reps, workoutId: 'workout-legs', achievedAt: '2026-12-09T17:40:00Z' },
  heaviest: { value: weightKg, weightKg, reps, workoutId: 'workout-legs', achievedAt: '2026-12-09T17:40:00Z' },
  lastTrainedAt: '2026-12-12T16:05:00Z',
});
const profileRecords = {
  run5k: { activityId: 'profile-0', activityName: 'Morning run', startedAt: '2026-12-14T06:40:00Z', value: 1342 },
  longestRide: {
    activityId: 'profile-5',
    activityName: 'Island loop',
    startedAt: '2026-11-29T09:00:00Z',
    value: 62_300,
  },
  lifts: [profileLift('deadlift', 'Deadlift', 175, 160, 3), profileLift('squat', 'Squat', 152, 130, 5)],
};
// Best efforts that span years with a long gap, as an imported history does: 2010 to 2015, then 2026.
// A seeded generator keeps every run of the suite the same.
const random = (() => {
  let seed = 7;
  return () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return (seed - 1) / 2_147_483_646;
  };
})();
const historyDays = [
  ...Array.from({ length: 46 }, (_, index) => Date.UTC(2010, 3, 4) + Math.round(index * 43.7) * 86_400_000),
  ...Array.from({ length: 30 }, (_, index) => Date.UTC(2026, 2, 2) + Math.round(index * 9.4) * 86_400_000),
];
function ranks(values: number[], dates: number[], better: (a: number, b: number) => number) {
  const order = values.map((value, index) => ({ value, index })).toSorted((a, b) => better(a.value, b.value));
  const overall = new Map(order.map(({ index }, rank) => [index, rank + 1]));
  const seen = new Map<number, number>();
  const year = new Map<number, number>();
  for (const { index } of order) {
    const key = new Date(dates[index]).getUTCFullYear();
    seen.set(key, (seen.get(key) ?? 0) + 1);
    year.set(index, seen.get(key) ?? 1);
  }
  return { overall, year };
}
const runValues = historyDays.map((_, index) =>
  Math.round(index < 46 ? 1640 - index * 4.2 + random() * 110 : 1560 - (index - 46) * 2.5 + random() * 90),
);
const runRanks = ranks(runValues, historyDays, (a, b) => a - b);
const runHistory = {
  sport: 'run',
  type: '5k',
  valueKind: 'duration',
  higherIsBetter: false,
  distance: 5000,
  duration: null,
  options: ['1k', '1_mile', '5k', '10k', 'half_marathon'].map((type) => ({ type, valueKind: 'duration' })),
  efforts: historyDays.map((day, index) => ({
    activityId: `history-run-${index}`,
    activityName: index % 5 === 0 ? 'Parkrun' : 'Morning run',
    sport: 'run',
    startedAt: new Date(day).toISOString(),
    elapsedTime: runValues[index],
    value: runValues[index],
    overallRank: runRanks.overall.get(index) ?? 99,
    year: new Date(day).getUTCFullYear(),
    yearRank: runRanks.year.get(index) ?? 99,
  })),
};
const squatWeights = historyDays.map((_, index) =>
  index < 46 ? 40 + Math.min(index * 2.5, 67.5) - (random() < 0.3 ? 25 : 0) : 70 + (index - 46) * 1 - random() * 15,
);
const squatSessions = historyDays
  .map((day, index) => {
    const weightKg = Math.round(squatWeights[index] / 2.5) * 2.5;
    return {
      exerciseId: 'back-squat',
      workoutId: `squat-workout-${index}`,
      startedAt: new Date(day).toISOString(),
      sets: [
        { kind: 'warmup', weightKg: 20, reps: 8 },
        { kind: 'working', weightKg, reps: 5 },
        { kind: 'working', weightKg, reps: 5 },
        { kind: 'working', weightKg: weightKg - 10, reps: 8 },
      ].map((set) => ({
        ...set,
        enteredUnit: 'kg',
        durationSeconds: null,
        distanceM: null,
        rpe: null,
        rir: null,
        failed: false,
      })),
      workoutName: index % 2 === 0 ? 'Leg day' : 'Full body',
      activityId: `squat-activity-${index}`,
      records: [],
    };
  })
  .toReversed();
const squatSeries = squatSessions
  .map((session) => {
    const weightKg = session.sets[1].weightKg;
    return {
      workoutId: session.workoutId,
      activityId: session.activityId,
      startedAt: session.startedAt,
      e1rm: Math.round(weightKg * (1 + 5 / 30) * 10) / 10,
      weightKg,
      reps: 5,
    };
  })
  .toReversed();
const squatBest = squatSeries.toSorted((a, b) => b.e1rm - a.e1rm || a.startedAt.localeCompare(b.startedAt))[0];
const squatLift = (point: (typeof squatSeries)[number], reps = 5) => ({
  weightKg: point.weightKg,
  reps,
  workoutId: point.workoutId,
  activityId: point.activityId,
  achievedAt: point.startedAt,
});
const squatDetail = {
  exercise: {
    id: 'back-squat',
    key: null,
    name: 'Back squat',
    equipment: 'barbell',
    measure: 'weight_reps',
    category: 'legs',
    unilateral: false,
    custom: false,
    archived: false,
    useCount: squatSessions.length,
    preference: null,
  },
  bests: { exerciseId: 'back-squat', e1rm: squatBest.e1rm, heaviestKg: squatBest.weightKg, repsByWeight: [] },
  records: [],
  sessions: squatSessions,
  e1rmSeries: squatSeries,
  heaviest: squatLift(squatBest),
  bestE1rm: { ...squatLift(squatBest), e1rm: squatBest.e1rm },
  repMaxes: [squatLift(squatBest)],
};
// A loop run every other week from 2023 to 2026, getting faster with the odd slow day, opened from a run in
// 2024 so the chart opens in the middle of the history rather than on the latest.
const routeRuns = Array.from({ length: 96 }, (_, index) => {
  const avgSpeed = Math.round((2.95 + index * 0.005 + Math.sin(index * 2.3) * 0.12) * 1000) / 1000;
  const startedAt = new Date(Date.UTC(2023, 2, 5, 7) + index * 14 * 86_400_000).toISOString();
  return {
    ...activity,
    id: `route-run-${index}`,
    name: index % 4 === 0 ? 'Loop by the water' : 'Morning run',
    startedAt,
    createdAt: startedAt,
    updatedAt: startedAt,
    metrics: {
      ...activity.metrics,
      avgSpeed,
      movingTime: Math.round(activity.metrics.distance / avgSpeed),
      elapsedTime: Math.round(activity.metrics.distance / avgSpeed) + 40,
    },
  };
});
const routeSource = routeRuns[30];
const servers: ReturnType<typeof createServer>[] = [];
function listen(port: number, handler: import('node:http').RequestListener) {
  const server = createServer(handler);
  servers.push(server);
  server.listen(port, '127.0.0.1');
}
listen(2410, (request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const path = url.pathname.replace(/^\/api\/v1/, '');
  const fixture = request.headers.authorization?.replace('Bearer ', '') ?? 'normal';
  let body: unknown = [];
  switch (path) {
    case '/auth/me': {
      body = user;
      break;
    }
    case '/auth/setup': {
      body = { setupRequired: false, registrationEnabled: true };
      break;
    }
    case '/strength/workouts/active': {
      body = { active: null };
      break;
    }
    case '/strength/workouts': {
      body = { workouts: [{ id: 'visual-workout', name: 'Evening workout' }], nextCursor: null };
      break;
    }
    case '/strength/routines': {
      body = [
        { id: 'visual-push', name: 'Push day' },
        { id: 'visual-legs', name: 'Leg day' },
      ];
      break;
    }
    case '/exports': {
      body = { exports: [] };
      break;
    }
    case '/activities/types': {
      body = types;
      break;
    }
    case '/photo.svg': {
      response
        .writeHead(200, { 'content-type': 'image/svg+xml' })
        .end(
          '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><rect width="800" height="500" fill="#d8d4ce"/><path d="M0 500 250 150 450 350 650 100 800 500" fill="#a9430e"/></svg>',
        );
      return;
    }
    case '/activities/visual-photos': {
      body = {
        ...activity,
        id: 'visual-photos',
        images: [1, 2, 3].map((id) => ({
          id: `photo-${id}`,
          caption: `Sample route photo ${id}`,
          sortOrder: id - 1,
          preview: 'http://127.0.0.1:2410/photo.svg',
          original: 'http://127.0.0.1:2410/photo.svg',
          thumbnail: null,
          width: 800,
          height: 500,
        })),
      };
      break;
    }
    case '/video.mp4': {
      // The visual suite checks the player and its poster, not playback: an empty file is enough.
      response.writeHead(200, { 'content-type': 'video/mp4', 'content-length': '0' }).end();
      return;
    }
    case '/activities/visual-video': {
      body = {
        ...activity,
        id: 'visual-video',
        images: [
          {
            id: 'video-1',
            kind: 'video',
            caption: null,
            sortOrder: 0,
            status: 'ready',
            durationMs: 83_000,
            progress: null,
            error: null,
            preview: 'http://127.0.0.1:2410/photo.svg',
            thumbnail: 'http://127.0.0.1:2410/photo.svg',
            original: 'http://127.0.0.1:2410/video.mp4',
            video: 'http://127.0.0.1:2410/video.mp4',
            width: 800,
            height: 500,
          },
          {
            id: 'photo-1',
            kind: 'image',
            caption: 'Sample route photo 1',
            sortOrder: 1,
            status: 'ready',
            preview: 'http://127.0.0.1:2410/photo.svg',
            original: 'http://127.0.0.1:2410/photo.svg',
            thumbnail: null,
            width: 800,
            height: 500,
          },
        ],
      };
      break;
    }
    case '/activities/visual-run': {
      body = activity;
      break;
    }
    case '/feed': {
      if (fixture === 'landing') {
        void landingFeed('http://127.0.0.1:2410/landing-media').then((activities) =>
          response
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ activities, nextCursor: null, total: activities.length })),
        );
        return;
      }
      if (fixture === 'unavailable') {
        response.writeHead(503).end();
        return;
      }
      const count = fixture === 'long-feed' ? 200 : fixture === 'empty' ? 0 : 2;
      body = {
        activities: Array.from({ length: count }, (_, index) => ({
          ...activity,
          id: index ? `visual-${index}` : activity.id,
          name: index ? 'Evening ride' : activity.name,
          sport: index ? 'ride' : 'run',
          tags: index ? [] : activity.tags,
        })),
        nextCursor: null,
        total: count,
      };

      break;
    }
    case '/jobs': {
      const counts = (active: number, queued: number, failed: number) => ({
        jobCounts: { active, queued, deferred: 0, ready: queued, failed, total: active + queued + failed + 40 },
        queueStatus: { paused: false },
      });
      body = {
        activityParsing: counts(3, 12, 0),
        activityEnrichment: counts(1, 4, 2),
        activityRanking: counts(0, 0, 0),
        backgroundTask: counts(0, 0, 0),
        imageProcessing: counts(0, 0, 1),
        storage: counts(0, 0, 0),
        jobs: counts(0, 0, 0),
      };
      break;
    }
    case '/jobs/history': {
      const now = Date.now();
      const names = [
        ['ActivityParse', 'activityParsing'],
        ['ActivityMetricCompute', 'activityEnrichment'],
        ['ActivityBestEffortCompute', 'activityEnrichment'],
        ['ActivityImageGenerateThumbnails', 'imageProcessing'],
        ['TemporaryFileCleanup', 'storage'],
      ] as const;
      const jobs = Array.from({ length: 40 }, (_, index) => {
        const [name, queue] = names[index % names.length];
        const startedAt = new Date(now - index * 7000 - (index % 3) * 2000).toISOString();
        const status = index < 3 ? 'running' : index === 7 || index === 19 ? 'failed' : 'succeeded';
        return {
          id: `job-${index}`,
          name,
          activityId: queue === 'storage' ? null : 'visual-run',
          queue,
          status,
          createdAt: startedAt,
          startedAt,
          finishedAt: status === 'running' ? null : startedAt,
          durationMs: status === 'running' ? null : 180 + ((index * 137) % 2400),
          attempt: status === 'failed' ? 2 : 1,
          error: status === 'failed' ? 'Timed out reading the uploaded file after 30 s.' : null,
        };
      });
      body = { jobs, total: 312 };
      break;
    }
    case '/people': {
      const relation = (following: boolean, outgoingRequest = false) => ({
        following,
        incomingRequest: false,
        outgoingRequest,
        blockedByViewer: false,
        blockedViewer: false,
      });
      body = [
        {
          user: { id: 'person-sofia', firstName: 'Sofia', lastName: 'Berg', avatarUrl: null },
          relation: relation(true),
        },
        {
          user: { id: 'person-marcus', firstName: 'Marcus', lastName: 'Lee', avatarUrl: null },
          relation: relation(false, true),
        },
        { user: { id: 'person-john', firstName: 'John', lastName: 'Doe', avatarUrl: null }, relation: relation(false) },
      ];
      break;
    }
    case '/activities/best-efforts/run/5k': {
      body = runHistory;
      break;
    }
    case `/activities/${routeSource.id}/matched-routes`: {
      body = { sourceActivityId: routeSource.id, activities: routeRuns.toReversed() };
      break;
    }
    case '/strength/exercises/back-squat': {
      body = squatDetail;
      break;
    }
    case '/strength/preferences': {
      body = {
        barKg: 20,
        collarKg: 0,
        plates: [25, 20, 15, 10, 5, 2.5, 1.25].map((weightKg) => ({ weightKg, count: 4 })),
      };
      break;
    }
    case '/strength/bests': {
      body = [{ exercise: squatDetail.exercise, heaviest: squatDetail.heaviest }];
      break;
    }
    case '/notifications': {
      body = { notifications: [], unreadCount: 0, nextCursor: null };
      break;
    }
    case `/people/${user.id}`: {
      body = {
        user: { id: user.id, firstName: user.firstName, lastName: user.lastName, avatarUrl: null },
        relation: {
          following: false,
          incomingRequest: false,
          outgoingRequest: false,
          blockedByViewer: false,
          blockedViewer: false,
        },
      };
      break;
    }
    case `/people/${user.id}/activities`: {
      body = { activities: profileActivities, nextCursor: null, total: profileActivities.length };
      break;
    }
    case `/people/${user.id}/activities/totals`: {
      body = profileTotals;
      break;
    }
    case `/people/${user.id}/records`: {
      body = profileRecords;
      break;
    }
    default: {
      if (url.pathname.startsWith('/landing-media/')) {
        const file = resolve(landingMedia, `.${decodeURIComponent(url.pathname.slice('/landing-media'.length))}`);
        if (!file.startsWith(landingMedia + sep)) {
          response.writeHead(403).end();
          return;
        }
        void readFile(file)
          .then((data) => response.writeHead(200, { 'content-type': 'image/jpeg' }).end(data))
          .catch(() => response.writeHead(404).end());
        return;
      }
      if (path.endsWith('/comments')) {
        body = { comments: [], nextCursor: null };
      } else if (path.endsWith('/like')) {
        body = { liked: true, likeCount: 4 };
      }
    }
  }
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
});
const mime: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};
for (const [port, site] of [
  [2412, 'kondis.org'],
  [2413, 'docs.kondis.org'],
  [2414, 'api.kondis.org'],
  [2415, 'developers.kondis.org'],
] as const) {
  const directory = resolve(root, 'sites', site, 'build');
  listen(port, (request, response) => {
    void (async () => {
      const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
      let file = resolve(directory, `.${pathname}`);
      if (!file.startsWith(directory + sep) && file !== directory) {
        response.writeHead(403).end();
        return;
      }
      if (!extname(file)) {
        file = resolve(file, 'index.html');
      }
      try {
        const data = await readFile(file);
        response.writeHead(200, { 'content-type': mime[extname(file)] ?? 'application/octet-stream' }).end(data);
      } catch {
        response.writeHead(404).end('Not found');
      }
    })();
  });
}
const web = spawn(process.execPath, ['web/build'], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    HOST: '127.0.0.1',
    PORT: '2411',
    ORIGIN: 'http://127.0.0.1:2411',
    KONDIS_API_URL: 'http://127.0.0.1:2410',
  },
});
function shutdown() {
  web.kill('SIGTERM');
  for (const server of servers) {
    server.close();
  }
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
web.once('exit', (code) => {
  shutdown();
  process.exitCode = code ?? 1;
});
