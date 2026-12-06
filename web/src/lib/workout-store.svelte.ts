import {
  EnteredUnit,
  Kind11,
  Type5,
  Type6,
  Type7,
  Type8,
  Type9,
  strengthControllerApplyOps,
  strengthControllerGet,
  type WorkoutOpsDto,
  type WorkoutWithContextDtoOutput,
} from "@kondis/sdk/effect";
import { getSdkRequestOptions } from "#lib/api.ts";
import { runRequest } from "#lib/effect.ts";
import { positionAfter, uuid } from "#lib/strength.ts";

export type WorkoutDoc = WorkoutWithContextDtoOutput;
export type Workout = WorkoutDoc["workout"];
export type Block = Workout["blocks"][number];
export type WorkoutSet = Block["sets"][number];
export type Exercise = WorkoutDoc["context"]["exercises"][number];
export type Op = WorkoutOpsDto["ops"][number];
export type SetKind = "warmup" | "working" | "drop";

const storageKey = (id: string) => `kondis.workout-ops.${id}`;

function readQueue(id: string): Op[] {
  try {
    const raw = localStorage.getItem(storageKey(id));
    return raw ? (JSON.parse(raw) as Op[]) : [];
  } catch {
    return [];
  }
}

function writeQueue(id: string, ops: Op[]) {
  try {
    if (ops.length === 0) localStorage.removeItem(storageKey(id));
    else localStorage.setItem(storageKey(id), JSON.stringify(ops));
  } catch {
    // A private window can refuse storage; the queue still lives in memory.
  }
}

/**
Holds the active workout and the edits not yet sent. Edits apply locally first, then go to the server in order. Pending edits are kept in localStorage so a reload in a basement gym loses nothing.
*/
export class WorkoutStore {
  doc = $state<WorkoutDoc>() as WorkoutDoc;
  pending = $state<Op[]>([]);
  offline = $state(false);
  #flushing = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(doc: WorkoutDoc) {
    this.doc = doc;
    this.pending = readQueue(doc.workout.id);
    for (const op of this.pending) this.#applyLocal(op);
    if (this.pending.length > 0) this.#schedule(0);
  }

  get workout() {
    return this.doc.workout;
  }

  exercise(id: string): Exercise | undefined {
    return this.doc.context.exercises.find((exercise) => exercise.id === id);
  }

  previous(exerciseId: string) {
    return this.doc.context.previous.find(
      (session) => session.exerciseId === exerciseId,
    );
  }

  recordsFor(setId: string) {
    return this.workout.records.filter((record) => record.setId === setId);
  }

  addExercise(exercise: Exercise, copyPrevious: boolean) {
    if (!this.exercise(exercise.id)) this.doc.context.exercises.push(exercise);
    const blockId = uuid();
    this.#push({
      type: Type6.BlockUpsert,
      id: blockId,
      exerciseId: exercise.id,
      position: positionAfter(this.workout.blocks.map((b) => b.position)),
    });
    const previous = copyPrevious ? this.previous(exercise.id) : undefined;
    const seed = previous?.sets.length
      ? previous.sets.map((set) => ({
          kind: set.kind as SetKind,
          weightKg: set.weightKg,
          reps: set.reps,
        }))
      : [{ kind: "working" as SetKind, weightKg: null, reps: null }];
    for (const set of seed) this.addSet(blockId, set);
    return blockId;
  }

  removeBlock(blockId: string) {
    this.#push({ type: Type7.BlockDelete, id: blockId });
  }

  addSet(
    blockId: string,
    values: {
      kind?: SetKind;
      weightKg?: number | null;
      reps?: number | null;
    } = {},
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
      kind: kind as Kind11,
      weightKg:
        values.weightKg === undefined
          ? (last?.weightKg ?? null)
          : values.weightKg,
      reps: values.reps === undefined ? (last?.reps ?? null) : values.reps,
      enteredUnit: EnteredUnit.Kg,
      failed: false,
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
      kind: next.kind as unknown as Kind11,
      weightKg: next.weightKg,
      reps: next.reps,
      enteredUnit: next.enteredUnit,
      rpe: next.rpe,
      rir: next.rir,
      failed: next.failed,
      completedAt: next.completedAt,
    });
  }

  removeSet(setId: string) {
    this.#push({ type: Type9.SetDelete, id: setId });
  }

  /** Checks a set off and, for a working set, starts the rest timer. */
  toggleSet(set: WorkoutSet, block: Block) {
    const done = set.completedAt === null;
    this.updateSet(set, block.id, {
      completedAt: done ? new Date().toISOString() : null,
    });
    if (done && set.kind !== "warmup") {
      this.startRest(this.restSecondsFor(block));
    }
  }

  restSecondsFor(block: Block, fallback = 120): number {
    return (
      block.restSeconds ??
      this.exercise(block.exerciseId)?.preference?.restSeconds ??
      fallback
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
          new Date(restEndsAt).getTime() + deltaSeconds * 1000,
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

  /** Waits until every edit has reached the server, for finish and discard. */
  async settle() {
    for (let attempt = 0; attempt < 5 && this.pending.length > 0; attempt++) {
      await this.flush();
    }
    if (this.pending.length > 0) throw new Error("Workout edits not saved");
  }

  async flush() {
    clearTimeout(this.#timer);
    if (this.#flushing || this.pending.length === 0) return;
    this.#flushing = true;
    const batch = this.pending.slice(0, 50);
    try {
      await runRequest(
        strengthControllerApplyOps(
          { id: this.workout.id, workoutOpsDto: { ops: batch } },
          getSdkRequestOptions(),
        ),
      );
      const sent = new Set(batch.map((op) => op.opId));
      this.pending = this.pending.filter((op) => !sent.has(op.opId));
      writeQueue(this.workout.id, this.pending);
      this.offline = false;
      if (this.pending.length > 0) this.#schedule(0);
      else await this.refresh();
    } catch {
      this.offline = true;
      this.#schedule(5000);
    } finally {
      this.#flushing = false;
    }
  }

  /** Reloads from the server, keeping edits still waiting to be sent. */
  async refresh() {
    const fresh = await runRequest(
      strengthControllerGet({ id: this.workout.id }, getSdkRequestOptions()),
    );
    if (fresh.workout.revision < this.workout.revision) return;
    this.doc = fresh;
    for (const op of this.pending) this.#applyLocal(op);
  }

  dispose() {
    clearTimeout(this.#timer);
  }

  #schedule(delay: number) {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.flush(), delay);
  }

  #push(partial: DistributiveOmit<Op, "opId" | "at">) {
    const op = { ...partial, opId: uuid(), at: new Date().toISOString() } as Op;
    this.#applyLocal(op);
    this.pending = [...this.pending, op];
    writeQueue(this.workout.id, this.pending);
    this.#schedule(400);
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
          supersetKey: op.supersetKey ?? existing?.supersetKey ?? null,
          restSeconds: op.restSeconds ?? existing?.restSeconds ?? null,
          note: op.note ?? existing?.note ?? null,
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
          kind: op.kind as unknown as WorkoutSet["kind"],
          weightKg: op.weightKg ?? null,
          enteredUnit: op.enteredUnit ?? EnteredUnit.Kg,
          reps: op.reps ?? null,
          durationSeconds: op.durationSeconds ?? null,
          distanceM: op.distanceM ?? null,
          rpe: op.rpe ?? null,
          rir: op.rir ?? null,
          failed: op.failed ?? false,
          completedAt: op.completedAt ?? null,
          targetWeightKg: op.targetWeightKg ?? existing?.targetWeightKg ?? null,
          targetReps: op.targetReps ?? existing?.targetReps ?? null,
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
