import {
  EnteredUnit,
  Status6,
  StrengthSetKind,
  Type5,
  Type6,
  Type7,
  Type8,
  Type9,
  strengthControllerApplyOps,
  strengthControllerGet,
  strengthControllerGetExerciseContext,
  type WorkoutOpsDto,
  type WorkoutWithContextDtoOutput,
} from "@kondis/sdk/effect";
import { getSdkRequestOptions } from "#lib/api.ts";
import { runRequest } from "#lib/effect.ts";
import type { StrengthWorkoutEvent } from "#lib/realtime.ts";
import {
  addToBests,
  detectRecords,
  emptyBests,
  fromUnit,
  planWarmups,
  positionAfter,
  targetRpeFrom,
  uuid,
  workoutRecordStates,
  workoutUnit,
  type WeightUnit,
} from "#lib/strength.ts";
import { persistStrengthOps, readStrengthOps } from "#lib/strength-ops.ts";

export type WorkoutDoc = WorkoutWithContextDtoOutput;
export type Workout = WorkoutDoc["workout"];
export type Block = Workout["blocks"][number];
export type WorkoutSet = Block["sets"][number];
export type Exercise = WorkoutDoc["context"]["exercises"][number];
export type ExercisePickHandler = (
  exercise: Exercise,
  copyPrevious: boolean,
) => Promise<unknown>;
export type Op = WorkoutOpsDto["ops"][number];
export type SetKind = "warmup" | "working" | "drop";

/** What checking a set off changes: empty values take the set's target, the grey number the lifter sees. */
const completed = (set: WorkoutSet) => ({
  completedAt: new Date().toISOString(),
  weightKg: set.weightKg ?? set.targetWeightKg,
  reps: set.reps ?? set.targetReps,
});

/** Whether Kondis itself answered with this status. */
function answered(cause: unknown, expected: number) {
  const { status, data } = cause as {
    status?: number;
    data?: { statusCode?: number };
  };
  // Only Kondis puts the status in its answer. A proxy also says 404, while the server restarts.
  return status === expected && data?.statusCode === expected;
}

/** Whether a request failed because the workout does not exist, as after it was discarded elsewhere. */
export const isWorkoutGone = (cause: unknown) => answered(cause, 404);

/** The most edits sent at once. */
const BATCH_SIZE = 50;

export class WorkoutStore {
  doc = $state<WorkoutDoc>() as WorkoutDoc;
  pending = $state<Op[]>([]);
  offline = $state(false);
  /** The workout as the server gave it last. `doc` draws from it, but edits never reach it. */
  #loaded: WorkoutDoc;
  #flushing: Promise<void> | undefined;
  #restored: Promise<void> | undefined;
  #persistence = Promise.resolve();
  #lastOpAt = 0;
  /** Smaller while looking for the edit that made the server refuse a batch. */
  #batchSize = BATCH_SIZE;
  #disposed = false;
  /** The revision after the last accepted edits. `workout.revision` only follows when that one is loaded. */
  #sentRevision = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  /** The account's weight unit, for new sets until one in the workout has a weight. */
  readonly appUnit: WeightUnit;

  constructor(doc: WorkoutDoc, appUnit: WeightUnit = "kg") {
    this.doc = this.#loaded = doc;
    this.appUnit = appUnit;
  }

  /** The unit a new set starts in when its block has none to copy: the workout's last weighted set's. */
  get unit(): WeightUnit {
    return workoutUnit(this.workout.blocks, this.appUnit);
  }

  restore() {
    return (this.#restored ??= this.#restore());
  }

  async #restore() {
    const saved = await readStrengthOps(this.workout.id);
    // Also after dispose(), so settle() knows about edits that were never sent.
    if (this.workout.status !== "active") return;
    const current = new Set(this.pending.map((op) => op.opId));
    this.pending = [
      ...saved.filter((op) => !current.has(op.opId)),
      ...this.pending,
    ];
    if (!saved.length) return;
    this.doc = this.#loaded;
    for (const op of this.pending) this.#applyLocal(op);
    this.#lastOpAt = Math.max(
      this.#lastOpAt,
      Date.parse(this.pending.at(-1)?.at ?? "") || 0,
    );
    if (this.pending.length) this.#schedule(0);
  }

  get workout() {
    return this.doc.workout;
  }

  records = $derived.by(() => {
    const records: Workout["records"] = [];
    const bests = new Map(
      this.doc.context.bests.map((best) => [best.exerciseId, best]),
    );
    const formula = this.doc.context.preferences.e1rmFormula;
    for (const block of this.workout.blocks) {
      let best = bests.get(block.exerciseId) ?? {
        ...emptyBests(),
        exerciseId: block.exerciseId,
      };
      for (const set of block.sets) {
        const lift = { ...set, completed: set.completedAt !== null };
        for (const record of detectRecords(best, lift, formula)) {
          records.push({
            ...record,
            kind: record.kind as Workout["records"][number]["kind"],
            setId: set.id,
            exerciseId: block.exerciseId,
            weightKg: set.weightKg!,
            reps: set.reps!,
          });
        }
        best = {
          exerciseId: block.exerciseId,
          ...addToBests(best, lift, formula),
        };
      }
      bests.set(block.exerciseId, best);
    }
    return records;
  });

  exercise(id: string): Exercise | undefined {
    return this.doc.context.exercises.find((exercise) => exercise.id === id);
  }

  previous(exerciseId: string) {
    return this.doc.context.previous.find(
      (session) => session.exerciseId === exerciseId,
    );
  }

  /** Records per set, including the ones an open set would set, so the screen can show PR before it is done. */
  recordStates = $derived(
    workoutRecordStates(
      this.workout.blocks,
      this.doc.context.bests,
      this.doc.context.preferences.e1rmFormula,
    ),
  );

  recordState(setId: string) {
    return this.recordStates.get(setId);
  }

  async addExercise(
    exercise: Exercise,
    copyPrevious: boolean,
    replacement?: Block,
  ) {
    if (!this.exercise(exercise.id)) this.doc.context.exercises.push(exercise);
    if (
      !this.doc.context.bests.some(
        ({ exerciseId }) => exerciseId === exercise.id,
      )
    ) {
      try {
        const context = await runRequest(
          strengthControllerGetExerciseContext(
            { id: exercise.id },
            getSdkRequestOptions(),
          ),
        );
        this.doc.context.bests.push(context.bests);
        if (context.previous) this.doc.context.previous.push(context.previous);
      } catch {
        // The exercise can still be logged without its history.
      }
    }
    if (this.#disposed || this.workout.status !== "active") return;
    if (replacement) {
      this.updateBlock(replacement, { exerciseId: exercise.id });
      return;
    }
    const blockId = uuid();
    this.#push({
      type: Type6.BlockUpsert,
      id: blockId,
      exerciseId: exercise.id,
      position: positionAfter(this.workout.blocks.map((b) => b.position)),
    });
    const previous = copyPrevious ? this.previous(exercise.id) : undefined;
    // Last time's effort is a target to aim for, not an effort already logged.
    const seed = previous?.sets.length
      ? previous.sets.map(({ rpe, rir, ...set }) => ({
          ...set,
          kind: set.kind as SetKind,
          targetRpe: targetRpeFrom({ rpe, rir }),
        }))
      : [{ kind: "working" as SetKind, weightKg: null, reps: null }];
    for (const set of seed) this.addSet(blockId, set);
    return blockId;
  }

  removeBlock(blockId: string) {
    this.#push({ type: Type7.BlockDelete, id: blockId });
  }

  updateBlock(block: Block, changes: Partial<Omit<Block, "id" | "sets">>) {
    const { id, exerciseId, position, supersetKey, restSeconds, note } = {
      ...block,
      ...changes,
    };
    this.#push({
      type: Type6.BlockUpsert,
      id,
      exerciseId,
      position,
      supersetKey,
      restSeconds,
      note,
    });
  }

  /** Joins the block's superset with the next block's, or splits it between them. */
  toggleSuperset(block: Block) {
    const { blocks } = this.workout;
    const split = blocks.findIndex(({ id }) => id === block.id) + 1;
    const next = blocks[split];
    if (!next) return;
    const supersetOf = ([first, ...others]: Block[]) => {
      const end = others.findIndex(
        ({ supersetKey }) => !supersetKey || supersetKey !== first.supersetKey,
      );
      return [first, ...(end < 0 ? others : others.slice(0, end))];
    };
    const before = supersetOf(blocks.slice(0, split).reverse());
    const after = supersetOf(blocks.slice(split));
    const setKey = (group: Block[], supersetKey: string | null) => {
      for (const one of group)
        if (one.supersetKey !== supersetKey)
          this.updateBlock(one, { supersetKey });
    };
    if (block.supersetKey && block.supersetKey === next.supersetKey) {
      // An exercise left alone is no superset.
      setKey(before, before.length > 1 ? block.supersetKey : null);
      setKey(after, after.length > 1 ? uuid() : null);
    } else {
      const key = block.supersetKey ?? next.supersetKey ?? uuid();
      setKey([...before, ...after], key);
    }
  }

  /** Like StrengthLog: one warm-up set per tap, copying the previous warm-up. The first starts empty. */
  addWarmup(block: Block) {
    const previous = block.sets.filter(({ kind }) => kind === "warmup").at(-1);
    this.addSet(block.id, {
      kind: "warmup",
      weightKg: previous?.weightKg ?? null,
      reps: previous?.reps ?? null,
    });
  }

  /** Warm-ups this block would get from {@link addWarmups}, or null when there is nothing to warm up to. */
  warmupPlan(block: Block) {
    const exercise = this.exercise(block.exerciseId);
    return exercise
      ? planWarmups(block.sets, exercise, this.doc.context.preferences)
      : null;
  }

  /**
  Replaces the block's open warm-ups with sets that ramp up to its first working set. Warm-ups already done
  stay, and the new ones go after them.
  */
  addWarmups(block: Block) {
    const plan = this.warmupPlan(block);
    if (!plan) return;
    for (const set of block.sets.filter(
      ({ kind, completedAt }) => kind === "warmup" && completedAt === null,
    ))
      this.removeSet(set.id);
    const sets = block.sets.filter(
      ({ kind, completedAt }) => kind !== "warmup" || completedAt !== null,
    );
    const firstOther = sets.find(({ kind }) => kind !== "warmup");
    if (!firstOther) return;
    const lower =
      sets
        .filter(
          ({ kind, position }) =>
            kind === "warmup" && position < firstOther.position,
        )
        .at(-1)?.position ?? firstOther.position - 1;
    const gap = (firstOther.position - lower) / (plan.steps.length + 1);
    for (const [index, step] of plan.steps.entries())
      this.#push({
        type: Type8.SetUpsert,
        id: uuid(),
        blockId: block.id,
        position: lower + gap * (index + 1),
        kind: StrengthSetKind.Warmup,
        weightKg: fromUnit(step.weight, plan.unit),
        reps: step.reps,
        enteredUnit: plan.unit === "lb" ? EnteredUnit.Lb : EnteredUnit.Kg,
        durationSeconds: null,
        distanceM: null,
        rpe: null,
        rir: null,
        failed: false,
        maxReps: false,
        completedAt: null,
      });
  }

  addSet(
    blockId: string,
    values: Partial<
      Pick<
        WorkoutSet,
        | "weightKg"
        | "reps"
        | "enteredUnit"
        | "rpe"
        | "rir"
        | "targetRpe"
        | "durationSeconds"
        | "distanceM"
      >
    > & { kind?: SetKind } = {},
  ) {
    const block = this.workout.blocks.find((b) => b.id === blockId);
    if (!block) return;
    const kind = values.kind ?? "working";
    const last =
      block.sets.filter((s) => s.kind === kind).at(-1) ?? block.sets.at(-1);
    let position = positionAfter(block.sets.map((s) => s.position));
    if (kind === "warmup") {
      // Warm-ups go above the first working set.
      const firstWorking = block.sets.find((s) => s.kind !== "warmup");
      const lastWarmup = block.sets.filter((s) => s.kind === "warmup").at(-1);
      if (firstWorking) {
        const below = lastWarmup?.position ?? firstWorking.position - 1;
        position = (below + firstWorking.position) / 2;
      }
    }
    this.#push({
      type: Type8.SetUpsert,
      id: uuid(),
      blockId,
      position,
      kind: kind as StrengthSetKind,
      weightKg:
        values.weightKg === undefined
          ? (last?.weightKg ?? null)
          : values.weightKg,
      reps: values.reps === undefined ? (last?.reps ?? null) : values.reps,
      enteredUnit:
        values.enteredUnit ??
        last?.enteredUnit ??
        (this.unit === "lb" ? EnteredUnit.Lb : EnteredUnit.Kg),
      durationSeconds: values.durationSeconds ?? last?.durationSeconds ?? null,
      distanceM: values.distanceM ?? last?.distanceM ?? null,
      rpe: values.rpe ?? null,
      rir: values.rir ?? null,
      targetRpe: values.targetRpe ?? null,
      failed: false,
      maxReps: false,
      completedAt: null,
    });
  }

  updateSet(set: WorkoutSet, blockId: string, changes: Partial<WorkoutSet>) {
    const next = { ...set, ...changes };
    this.#push({
      type: Type8.SetUpsert,
      id: set.id,
      blockId,
      position: next.position,
      kind: next.kind,
      weightKg: next.weightKg,
      reps: next.reps,
      enteredUnit: next.enteredUnit,
      durationSeconds: next.durationSeconds,
      distanceM: next.distanceM,
      targetWeightKg: next.targetWeightKg,
      targetReps: next.targetReps,
      targetRpe: next.targetRpe,
      rpe: next.rpe,
      rir: next.rir,
      failed: next.failed,
      maxReps: next.maxReps,
      note: next.note,
      completedAt: next.completedAt,
    });
  }

  removeSet(setId: string) {
    this.#push({ type: Type9.SetDelete, id: setId });
  }

  /** Checks off every open set with the values that checking it by itself would give, and starts no rest. */
  completeRemaining() {
    for (const block of this.workout.blocks) {
      for (const set of block.sets) {
        if (set.completedAt === null)
          this.updateSet(set, block.id, completed(set));
      }
    }
  }

  /**
  Checks a set off and, for a working set, starts the rest timer. Empty values take the set's target,
  the grey number the lifter sees. A set that still lacks its weight or reps stays open, and the
  missing field is returned so the caller can ask for it.
  */
  toggleSet(set: WorkoutSet, block: Block): "weight" | "reps" | null {
    const done = set.completedAt === null;
    if (!done) {
      this.updateSet(set, block.id, { completedAt: null });
      return null;
    }
    const measure = this.exercise(block.exerciseId)?.measure as
      string | undefined;
    const changes = completed(set);
    const needsWeight =
      measure === "weight_reps" || measure === "weight_duration";
    const needsReps =
      measure === "weight_reps" ||
      measure === "bodyweight_reps" ||
      measure === "reps";
    if (needsWeight && changes.weightKg === null) return "weight";
    if (needsReps && changes.reps === null) return "reps";
    this.updateSet(set, block.id, changes);
    if (
      done &&
      set.kind !== "warmup" &&
      this.doc.context.preferences.restTimer &&
      this.doc.context.preferences.autoStartRest
    ) {
      this.startRest(this.restSecondsFor(block));
    }
    this.#schedule(0);
    return null;
  }

  restSecondsFor(block: Block): number {
    return (
      block.restSeconds ??
      this.exercise(block.exerciseId)?.preference?.restSeconds ??
      this.doc.context.preferences.defaultRestSeconds
    );
  }

  startRest(seconds: number) {
    const now = Date.now();
    this.#push({
      type: Type5.WorkoutUpdate,
      rest: {
        startedAt: new Date(now).toISOString(),
        endsAt: new Date(now + seconds * 1000).toISOString(),
      },
    });
  }

  adjustRest(deltaSeconds: number) {
    const { restStartedAt, restEndsAt } = this.workout;
    if (!restStartedAt || !restEndsAt)
      return this.startRest(Math.max(0, deltaSeconds));
    this.#push({
      type: Type5.WorkoutUpdate,
      rest: {
        startedAt: restStartedAt,
        endsAt: new Date(
          Math.max(
            Date.parse(restStartedAt),
            Date.parse(restEndsAt) + deltaSeconds * 1000,
          ),
        ).toISOString(),
      },
    });
  }

  clearRest() {
    this.#push({ type: Type5.WorkoutUpdate, rest: null });
  }

  setPaused(paused: boolean) {
    this.#push({ type: Type5.WorkoutUpdate, paused });
  }

  rename(name: string) {
    this.#push({ type: Type5.WorkoutUpdate, name });
  }

  /** Waits until every edit has reached the server, before finishing. Throws if some cannot be sent now. */
  async settle() {
    await this.restore();
    while (this.pending.length > 0) {
      await this.flush();
      // Nothing more is sent after dispose(). The edits left stay in the browser until the workout is opened again.
      if (this.offline || (this.#disposed && this.pending.length > 0))
        throw new Error("Workout edits not saved");
    }
  }

  flush(): Promise<void> {
    clearTimeout(this.#timer);
    if (
      this.#disposed ||
      this.pending.length === 0 ||
      this.workout.status !== "active"
    )
      return Promise.resolve();
    return (this.#flushing ??= this.#sendBatch().finally(() => {
      this.#flushing = undefined;
      if (this.pending.length) this.#schedule(this.offline ? 5000 : 0);
    }));
  }

  async #sendBatch() {
    // Saved edits precede anything the user did while the queue was loading.
    await this.restore();
    await this.#persistence;
    if (this.#disposed || this.workout.status !== "active") return;
    const batch = this.pending.slice(0, this.#batchSize);
    if (batch.length === 0) return;
    try {
      const result = await runRequest(
        strengthControllerApplyOps(
          { id: this.workout.id, workoutOpsDto: { ops: batch } },
          getSdkRequestOptions(),
        ),
      );
      this.#sentRevision = Math.max(this.#sentRevision, result.revision);
      const sent = new Set(batch.map((op) => op.opId));
      this.pending = this.pending.filter((op) => !sent.has(op.opId));
      this.#persist([], [...sent]);
      this.offline = false;
    } catch (cause) {
      if (answered(cause, 400)) {
        this.offline = false;
        if (batch.length > 1) {
          this.#batchSize = Math.floor(batch.length / 2);
          return;
        }
        // The server will never take this edit, and it would hold back all later ones.
        this.#batchSize = BATCH_SIZE;
        const [{ opId }] = batch;
        this.pending = this.pending.filter((op) => op.opId !== opId);
        this.#persist([], [opId]);
        await this.refresh().catch(() => {});
        return;
      }
      this.offline = true;
      if ([404, 409].includes((cause as { status?: number }).status ?? 0))
        await this.refresh().catch(() => {});
      return;
    }
    if (this.pending.length === 0) await this.refresh().catch(() => {});
  }

  /**
  Reloads after a realtime event if it says something new. The event about an edit made here arrives before
  the answer to that edit, so it waits for the running send and the reload after it. A workout that ended
  elsewhere does not wait.
  */
  async follow({ revision, status }: StrengthWorkoutEvent["workout"]) {
    await this.restore();
    // Its row is gone, so there is nothing left to reload.
    if (status === "discarded") return this.#discarded();
    if (status === "active") await this.#flushing;
    if (!this.#disposed && revision > this.workout.revision)
      await this.refresh();
  }

  /** Reloads from the server, keeping edits still waiting to be sent. */
  async refresh() {
    const fresh = await runRequest(
      strengthControllerGet({ id: this.workout.id }, getSdkRequestOptions()),
    ).catch((cause: unknown) => {
      if (isWorkoutGone(cause)) this.#discarded();
      throw cause;
    });
    // An answer from before the last accepted edits would undo them on screen.
    const known = Math.max(this.workout.revision, this.#sentRevision);
    if (this.#disposed || fresh.workout.revision < known) return;
    this.doc = this.#loaded = fresh;
    if (fresh.workout.status === "active") {
      for (const op of this.pending) this.#applyLocal(op);
    } else {
      this.#persist(
        [],
        this.pending.map(({ opId }) => opId),
      );
      this.pending = [];
    }
  }

  /**
  Ends the workout here after it was discarded elsewhere. Its unsent edits stay in the browser, where opening the
  workout again would find them.
  */
  #discarded() {
    if (this.#disposed) return;
    this.pending = [];
    this.workout.status = Status6.Discarded;
  }

  dispose() {
    this.#disposed = true;
    clearTimeout(this.#timer);
  }

  #schedule(delay: number) {
    if (this.#disposed) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.flush(), delay);
  }

  #push(partial: DistributiveOmit<Op, "opId" | "at">) {
    if (this.#disposed || this.workout.status !== "active") return;
    this.#lastOpAt = Math.max(Date.now(), this.#lastOpAt + 1);
    const op = {
      ...partial,
      opId: uuid(),
      at: new Date(this.#lastOpAt).toISOString(),
    } as Op;
    this.#applyLocal(op);
    this.pending = [...this.pending, op];
    this.#persist([op], []);
    this.#schedule(400);
  }

  #persist(added: Op[], removed: string[]) {
    this.#persistence = this.#persistence.then(() =>
      persistStrengthOps(this.workout.id, added, removed),
    );
  }

  #applyLocal(op: Op) {
    const workout = this.doc.workout;
    switch (op.type) {
      case Type5.WorkoutUpdate: {
        if (op.name !== undefined) workout.name = op.name;
        if (op.notes !== undefined) workout.notes = op.notes;
        if (op.rest !== undefined) {
          workout.restStartedAt = op.rest?.startedAt ?? null;
          workout.restEndsAt = op.rest?.endsAt ?? null;
        }
        if (op.paused === true && !workout.pausedAt) workout.pausedAt = op.at;
        if (op.paused === false && workout.pausedAt) {
          workout.pausedSeconds += Math.round(
            (new Date(op.at).getTime() - new Date(workout.pausedAt).getTime()) /
              1000,
          );
          workout.pausedAt = null;
        }
        break;
      }
      case Type6.BlockUpsert: {
        const existing = workout.blocks.find((b) => b.id === op.id);
        const values = {
          exerciseId: op.exerciseId,
          position: op.position,
          supersetKey: op.supersetKey ?? null,
          restSeconds: op.restSeconds ?? null,
          note: op.note ?? null,
        };
        if (existing) Object.assign(existing, values);
        else workout.blocks.push({ id: op.id, sets: [], ...values });
        workout.blocks.sort((a, b) => a.position - b.position);
        break;
      }
      case Type7.BlockDelete: {
        workout.blocks = workout.blocks.filter((b) => b.id !== op.id);
        break;
      }
      case Type8.SetUpsert: {
        const block = workout.blocks.find((b) => b.id === op.blockId);
        if (!block) break;
        const existing = block.sets.find((s) => s.id === op.id);
        const values = {
          position: op.position,
          kind: op.kind,
          weightKg: op.weightKg ?? null,
          enteredUnit: op.enteredUnit ?? EnteredUnit.Kg,
          reps: op.reps ?? null,
          durationSeconds: op.durationSeconds ?? null,
          distanceM: op.distanceM ?? null,
          rpe: op.rpe ?? null,
          rir: op.rir ?? null,
          failed: op.failed ?? false,
          maxReps: op.maxReps ?? existing?.maxReps ?? false,
          note: op.note === undefined ? (existing?.note ?? null) : op.note,
          completedAt: op.completedAt ?? null,
          targetWeightKg: op.targetWeightKg ?? existing?.targetWeightKg ?? null,
          targetReps: op.targetReps ?? existing?.targetReps ?? null,
          targetRpe:
            op.targetRpe === undefined
              ? (existing?.targetRpe ?? null)
              : op.targetRpe,
        };
        if (existing) Object.assign(existing, values);
        else block.sets.push({ id: op.id, ...values });
        block.sets.sort((a, b) => a.position - b.position);
        break;
      }
      case Type9.SetDelete: {
        for (const block of workout.blocks) {
          block.sets = block.sets.filter((s) => s.id !== op.id);
        }
        break;
      }
    }
  }
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;
