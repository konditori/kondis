import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createWorkerInvocationComposition, type WorkerInvocationComposition } from 'src/composition.worker';
import { runEffect } from 'src/effect';
import { ActivityType, JobName, JobStatus, QueueName } from 'src/enum';
import type { Principal } from 'src/mcp/context';
import type { R2BucketBinding } from 'src/repositories/cloudflare/r2-storage.repository';
import { ManualActivitySchema } from 'src/services/operation.service';
import type { KondisDatabase } from 'src/types';

import { createMediumFactory } from 'test/medium.factory';
import { createMediumTestDatabase, getTestDatabaseUrl, resetMediumTestDatabase } from 'test/medium/test-db';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 17, minute)).toISOString();
const ms = (minute: number) => Date.parse(at(minute));

/*
The Worker's database pool holds a single connection (src/db/worker-postgres.ts). Inside a transaction that
connection is taken, so any query sent outside the transaction waits for it forever: the request never answers
and its backend sits `idle in transaction`. The Node server's pool of ten hides this, so these flows run through
the Worker's own composition and pool. A regression shows up as a timeout here.
*/
const DEADLOCK_TIMEOUT_MS = 10_000;

const GPX = (day: number) =>
  Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1"><trk><type>running</type><trkseg>
${Array.from({ length: 60 }, (_, i) => `<trkpt lat="${57.7 + i * 0.001}" lon="12.47"><time>${new Date(Date.UTC(2026, 4, day, 8, 0, i * 30)).toISOString()}</time></trkpt>`).join('\n')}
</trkseg></trk></gpx>`);

// The part of a bucket that a parse uses.
const memoryBucket = () => {
  const files = new Map<string, Buffer>();
  const bucket = {
    get: (key: string) => {
      const file = files.get(key);
      return Promise.resolve(
        file ? { size: file.length, uploaded: new Date(), body: new Response(new Uint8Array(file)).body } : null,
      );
    },
  } as unknown as R2BucketBinding;
  return { bucket, files };
};

describe('Worker composition on its single database connection', () => {
  let db: KondisDatabase;
  let worker: WorkerInvocationComposition;
  let factory: ReturnType<typeof createMediumFactory>;

  // A lifter with their own squat.
  const newLifter = async () => {
    const user = await factory.newUser();
    const { id: squat } = await db
      .insertInto('exercise')
      .values({ user_id: user.id, name: 'Squat', equipment: 'barbell', measure: 'weight_reps', category: 'legs' })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { user, squat };
  };

  beforeAll(() => {
    db = createMediumTestDatabase();
    factory = createMediumFactory(db);
    worker = createWorkerInvocationComposition({
      KONDIS_DATABASE_URL: getTestDatabaseUrl(),
      KONDIS_REGISTRATION_ENABLED: 'true',
    });
  });

  beforeEach(async () => {
    await resetMediumTestDatabase(db);
  });

  afterAll(async () => {
    await worker?.close();
    await db?.destroy();
  });

  it('starts, edits, finishes, corrects and discards strength workouts', { timeout: DEADLOCK_TIMEOUT_MS }, async () => {
    const strength = worker.strengthService;
    const { user, squat } = await newLifter();
    const id = crypto.randomUUID();
    const blockId = crypto.randomUUID();
    const setId = crypto.randomUUID();

    const started = await strength.start(user.id, { id, startedAt: at(0), timezoneOffsetMinutes: 60, name: 'Legs' });
    expect(started.workout).toMatchObject({ id, status: 'active' });

    await strength.applyOps(user.id, id, [
      {
        opId: crypto.randomUUID(),
        at: at(0),
        type: 'block.upsert',
        id: blockId,
        exerciseId: squat,
        position: 1,
        supersetKey: null,
        restSeconds: null,
        note: null,
      },
      {
        opId: crypto.randomUUID(),
        at: at(1),
        type: 'set.upsert',
        id: setId,
        blockId,
        position: 1,
        kind: 'working',
        weightKg: 100,
        enteredUnit: 'kg',
        reps: 5,
        durationSeconds: null,
        distanceM: null,
        rpe: null,
        rir: null,
        failed: false,
        completedAt: at(1),
        targetWeightKg: null,
        targetReps: null,
      },
    ]);
    const finished = await strength.finish(user.id, id, { endedAt: at(30) });
    expect(finished.workout).toMatchObject({ status: 'finished', summary: { workingSets: 1 } });

    const set = finished.workout.blocks[0]!.sets[0]!;
    const corrected = await strength.editFinished(user.id, id, {
      revision: finished.workout.revision,
      name: 'Corrected legs',
      notes: null,
      ops: [{ ...set, type: 'set.upsert', opId: crypto.randomUUID(), at: at(40), blockId, weightKg: 90 }],
    });
    expect(corrected.workout).toMatchObject({ name: 'Corrected legs', summary: { volumeKg: 450 } });
    await expect(strength.handleRecordsRecompute({ userId: user.id })).resolves.toBe(JobStatus.Success);

    const abandoned = crypto.randomUUID();
    await strength.start(user.id, { id: abandoned, startedAt: at(60), timezoneOffsetMinutes: null });
    await strength.discard(user.id, abandoned);
    await expect(strength.getActive(user.id)).resolves.toEqual({ active: null });
  });

  it('starts a workout from a routine', { timeout: DEADLOCK_TIMEOUT_MS }, async () => {
    const strength = worker.strengthService;
    const { user, squat } = await newLifter();
    const routine = await strength.createRoutine(user.id, {
      name: 'Squat day',
      notes: null,
      position: 0,
      plan: {
        blocks: [
          {
            exerciseId: squat,
            supersetKey: null,
            restSeconds: 180,
            note: null,
            sets: [{ kind: 'working', targetReps: 5, targetWeightKg: 100, targetRpe: null }],
          },
        ],
      },
    });

    const started = await strength.start(user.id, {
      id: crypto.randomUUID(),
      startedAt: at(0),
      timezoneOffsetMinutes: null,
      routineId: routine.id,
    });

    expect(started.workout).toMatchObject({ name: 'Squat day', blocks: [{ exerciseId: squat }] });
  });

  it('imports a StrengthLog export', { timeout: DEADLOCK_TIMEOUT_MS }, async () => {
    const strength = worker.strengthService;
    const user = await factory.newUser();
    const csv = [
      'workout,start,end,exercise,specialset,weight,reps,warmup,fail,checked,setComment,workoutComment,form',
      `Baseline,${ms(0)},${ms(30)},Squat,,100,5,false,false,${ms(20)},,,`,
      `Baseline,${ms(0)},${ms(30)},Seated Axle Press,,50,5,false,false,${ms(25)},,,`,
    ].join('\r\n');
    const importId = crypto.randomUUID();
    await db.insertInto('strength_import').values({ id: importId, user_id: user.id, total: 1 }).execute();

    await expect(strength.handleStrengthLogImport({ userId: user.id, importId, csv })).resolves.toBe(JobStatus.Success);
    await expect(strength.listWorkouts(user.id, undefined, 10)).resolves.toMatchObject({
      workouts: [{ name: 'Baseline' }],
    });
  });

  it('creates, edits and deletes activities, directly and through MCP', { timeout: DEADLOCK_TIMEOUT_MS }, async () => {
    const user = await factory.newUser();
    const principal: Principal = {
      userId: user.id,
      credentialId: null,
      scopes: new Set(['activities:read', 'activities:write']),
    };
    const manual = ManualActivitySchema.parse({
      idempotencyKey: crypto.randomUUID(),
      name: 'Morning run',
      sport: ActivityType.Run,
      startedAt: '2026-03-29T08:00:00Z',
      elapsedTime: 1800,
      distance: 5000,
    });

    const created = await worker.mcpOperationService.create(principal, manual);
    const before = await db
      .selectFrom('activity')
      .select('revision')
      .where('id', '=', created.activityId!)
      .executeTakeFirstOrThrow();
    await worker.mcpOperationService.update(principal, {
      id: created.activityId!,
      revision: before.revision,
      idempotencyKey: crypto.randomUUID(),
      name: 'Easy run',
    });
    await expect(
      worker.activityService.updateById(created.activityId!, user.id, { name: 'Recovery run' }),
    ).resolves.toMatchObject({ name: 'Recovery run' });
    await expect(worker.activityService.handleActivityDelete({ id: created.activityId! })).resolves.toBe(
      JobStatus.Success,
    );
  });

  it('registers an account and creates an API key', { timeout: DEADLOCK_TIMEOUT_MS }, async () => {
    const registered = await worker.authService.register(
      `single-connection-${crypto.randomUUID()}@example.com`,
      'Single',
      'Connection',
      'correct horse battery staple',
    );
    expect(registered.accessToken).toEqual(expect.any(String));

    await expect(
      worker.apiKeyService.create(registered.user.id, { name: 'Test', scopes: ['activities:read'], expiresInDays: 1 }),
    ).resolves.toMatchObject({ secret: expect.stringMatching(/^kondis_/) });
  });

  // A server with many processes gives each one connection for its four parse slots (src/cloudflare/queue-runs.ts).
  it('parses, matches and ranks with several jobs taking turns', { timeout: 2 * DEADLOCK_TIMEOUT_MS }, async () => {
    const { bucket, files } = memoryBucket();
    const server = createWorkerInvocationComposition({
      KONDIS_DATABASE_URL: getTestDatabaseUrl(),
      STORAGE_BUCKET: bucket,
      // What makes it a self-hosted server, which takes its jobs from the database. No job here has a photo.
      IMAGE_PROCESSOR: { fetch: () => Promise.reject(new Error('unexpected')) },
    });
    try {
      const user = await factory.newUser();
      const uploads: string[] = [];
      for (let day = 1; day <= 8; day += 1) {
        const contents = GPX(day);
        const storagePath = `activities/${day}.gpx`;
        files.set(storagePath, contents);
        const { upload } = await db.transaction().execute((transaction) =>
          server.activityUploadService.registerInTransaction(
            {
              checksum: `checksum-${day}`,
              original_name: `${day}.gpx`,
              byte_size: contents.length,
              storage_path: storagePath,
              user_id: user.id,
            },
            transaction,
          ),
        );
        uploads.push(upload.id);
      }
      await server.jobProducer.queue({
        name: JobName.ActivityManualCreate,
        data: {
          id: crypto.randomUUID(),
          userId: user.id,
          activitySport: ActivityType.Run,
          startedAt: at(0),
          elapsedTime: 60,
        },
      });

      const run = (queue: QueueName, slots: number) =>
        server.postgresJobService.runQueue(queue, { slots, lingerMs: 0 }).pipe(runEffect);
      await expect(run(QueueName.ActivityParsing, 4)).resolves.toEqual({ processed: 9, more: false });
      // The same files read again, which locks each activity.
      await server.jobProducer.queueAll(
        uploads.map((id) => ({ name: JobName.ActivityParse, data: { id, force: true } })),
      );
      await expect(run(QueueName.ActivityParsing, 4)).resolves.toEqual({ processed: 8, more: false });
      await run(QueueName.ActivityEnrichment, 3);
      await run(QueueName.ActivityRanking, 1);

      const activities = await db
        .selectFrom('activity')
        .select(['id', 'route_matches_computed_at'])
        .where('user_id', '=', user.id)
        .execute();
      expect(activities).toHaveLength(9);
      const unfinished = await db
        .selectFrom('background_job')
        .select(['name', 'output'])
        .where('state', '!=', 'completed')
        .execute();
      expect(unfinished).toEqual([]);
    } finally {
      await server.close();
    }
  });
});
