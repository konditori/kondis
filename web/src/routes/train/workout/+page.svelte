<script lang="ts">
  import { Check, Pause, Play, Plus, Settings, X } from "@lucide/svelte";
  import {
    strengthControllerDiscard,
    strengthControllerFinish,
  } from "@kondis/sdk/effect";
  import { goto } from "$app/navigation";
  import { onMount } from "svelte";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import { runRequest } from "#lib/effect.ts";
  import { t } from "#lib/i18n.ts";
  import { subscribeToActivityEvents } from "#lib/realtime.ts";
  import {
    appWeightUnit,
    asWeightUnit,
    elapsedSeconds,
    formatClock,
    formatKg,
    sharedUnit,
    toUnit,
    formatWeightIn,
  } from "#lib/strength.ts";
  import {
    WorkoutStore,
    type WorkoutDoc,
    type Block,
    type WorkoutSet,
  } from "#lib/workout-store.svelte.ts";
  import ExerciseCard from "#lib/components/strength/ExerciseCard.svelte";
  import ExercisePicker from "#lib/components/strength/ExercisePicker.svelte";
  import FinishSheet from "#lib/components/strength/FinishSheet.svelte";
  import PlateCalculator from "#lib/components/strength/PlateCalculator.svelte";
  import RestPill from "#lib/components/strength/RestPill.svelte";
  import WorkoutSettings from "#lib/components/strength/WorkoutSettings.svelte";

  let { data } = $props();

  // svelte-ignore state_referenced_locally
  const store = new WorkoutStore(
    structuredClone(data.doc) as unknown as WorkoutDoc,
    appWeightUnit(data.unitSystem),
  );
  const workout = $derived(store.doc.workout);
  const preferences = $derived(store.doc.context.preferences);

  let now = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => (now = Date.now()), 1000);
    const refresh = () =>
      void store
        .restore()
        .then(() => store.refresh())
        .catch(() => {});
    const online = () => void store.flush();
    const unsubscribe = subscribeToActivityEvents(
      data.eventsUrl,
      () => {},
      refresh,
      {
        onStrengthWorkout: ({ workout: remote }) => {
          if (
            remote.id === store.workout.id &&
            remote.revision > store.workout.revision
          )
            refresh();
        },
      },
    );
    void store.restore();
    window.addEventListener("online", online);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", online);
      unsubscribe();
      store.dispose();
    };
  });

  $effect(() => {
    if (busy || workout.status === "active") return;
    void goto(
      workout.activityId ? `/activities/${workout.activityId}` : "/train",
    );
  });

  // Keep the screen awake between sets.
  $effect(() => {
    if (!preferences.keepScreenOn || !("wakeLock" in navigator)) return;
    let lock: WakeLockSentinel | undefined;
    const request = () =>
      navigator.wakeLock
        .request("screen")
        .then((sentinel) => (lock = sentinel))
        .catch(() => {});
    void request();
    const onVisible = () =>
      document.visibilityState === "visible" && void request();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release();
    };
  });

  const elapsed = $derived(
    elapsedSeconds(
      workout.startedAt,
      workout.pausedSeconds,
      workout.pausedAt,
      now,
    ),
  );

  // The summary counts checked sets only.
  const summary = $derived.by(() => {
    const done = workout.blocks.flatMap((block) =>
      block.sets.filter((s) => s.completedAt !== null && s.kind !== "warmup"),
    );
    let volume = 0;
    let reps = 0;
    for (const set of done) {
      reps += set.reps ?? 0;
      volume += (set.weightKg ?? 0) * (set.reps ?? 0);
    }
    const exercises = new Set(
      workout.blocks
        .filter((b) => b.sets.some((s) => s.completedAt !== null))
        .map((b) => b.exerciseId),
    );
    // A workout logged in pounds totals in pounds; a mixed one in the account's unit.
    const unit = sharedUnit(done) ?? appWeightUnit(data.unitSystem);
    return {
      sets: done.length,
      reps,
      volume,
      unit,
      exercises: exercises.size,
    };
  });

  const recordLines = $derived(
    store.records
      .filter((r) => r.kind === "e1rm" || r.kind === "heaviest")
      .map((r) => {
        const name = store.exercise(r.exerciseId)?.name ?? "";
        return r.kind === "e1rm"
          ? t("strength_finish_record_e1rm", {
              name,
              value: formatWeightIn(r.value, summary.unit),
            })
          : t("strength_finish_record_heaviest", {
              name,
              value: formatWeightIn(r.value, summary.unit),
            });
      }),
  );

  const lastBlock = $derived(workout.blocks.at(-1));
  const defaultRest = $derived(
    lastBlock
      ? store.restSecondsFor(lastBlock)
      : preferences.defaultRestSeconds,
  );

  let picking = $state(false);
  let replacement = $state<Block>();
  let settings = $state(false);
  let plateTarget = $state<{ set: WorkoutSet; blockId: string } | null>(null);
  let finishing = $state(false);
  let busy = $state(false);
  let finishError = $state<string | null>(null);

  async function finish(input: {
    name: string;
    notes: string;
    feeling: number | null;
    sleep: number | null;
    calories: number | null;
    stress: number | null;
    completeRemaining: boolean;
  }) {
    busy = true;
    finishError = null;
    try {
      if (input.completeRemaining) {
        const completedAt = new Date().toISOString();
        for (const block of workout.blocks) {
          for (const set of block.sets) {
            if (!set.completedAt)
              store.updateSet(set, block.id, { completedAt });
          }
        }
      }
      await store.settle();
      const result = await runRequest(
        strengthControllerFinish(
          {
            id: workout.id,
            workoutFinishDto: {
              endedAt: new Date().toISOString(),
              name: input.name,
              notes: input.notes || null,
              feeling: input.feeling,
              sleep: input.sleep,
              calories: input.calories,
              stress: input.stress,
            },
          },
          getSdkRequestOptions(),
        ),
      );
      await goto(
        result.workout.activityId
          ? `/activities/${result.workout.activityId}`
          : "/train",
      );
    } catch {
      finishError = t("strength_finish_failed");
      busy = false;
    }
  }

  async function quit() {
    if (!confirm(t("strength_discard_confirm"))) return;
    try {
      await runRequest(
        strengthControllerDiscard({ id: workout.id }, getSdkRequestOptions()),
      );
      await goto("/train");
    } catch {
      alert(t("strength_discard_failed"));
    }
  }
</script>

<svelte:head><title>{workout.name} · Kondis</title></svelte:head>

<div class="screen">
  <header class="bar">
    <button
      type="button"
      class="round"
      aria-label={t("strength_discard")}
      onclick={quit}><X size={22} /></button
    >
    <div class="clock">
      <span class="name">{workout.name}</span>
      <span class="elapsed">{formatClock(elapsed)}</span>
    </div>
    {#if store.offline}<span class="offline">{t("strength_offline")}</span>{/if}
    <button
      type="button"
      class="round"
      aria-label={workout.pausedAt
        ? t("strength_resume_clock")
        : t("strength_pause")}
      onclick={() => store.setPaused(!workout.pausedAt)}
    >
      {#if workout.pausedAt}<Play size={20} />{:else}<Pause size={20} />{/if}
    </button>
    <button
      type="button"
      class="round"
      aria-label={t("strength_workout_settings")}
      onclick={() => (settings = true)}><Settings size={19} /></button
    >
    <button
      type="button"
      class="round finish"
      aria-label={t("strength_finish")}
      onclick={() => (finishing = true)}
      ><Check size={22} strokeWidth={2.5} /></button
    >
  </header>

  {#if workout.pausedAt}
    <div class="paused">
      <p class="paused-title">{t("strength_paused")}</p>
      <p class="paused-clock">
        {formatClock((now - new Date(workout.pausedAt).getTime()) / 1000)}
      </p>
      <button
        type="button"
        class="resume"
        onclick={() => store.setPaused(false)}
      >
        <Play size={28} />{t("strength_resume_clock")}
      </button>
    </div>
  {:else}
    <div class="list">
      {#each workout.blocks as block (block.id)}
        <ExerciseCard
          {store}
          {block}
          onreplace={() => {
            replacement = block;
            picking = true;
          }}
          onplates={(set) => (plateTarget = { set, blockId: block.id })}
        />
      {:else}
        <p class="empty">{t("strength_empty_workout")}</p>
      {/each}

      <button type="button" class="add" onclick={() => (picking = true)}>
        <Plus size={20} />{t("strength_add_exercise")}
      </button>

      {#if summary.sets > 0}
        <dl class="summary">
          <div>
            <dt>{t("strength_exercises")}</dt>
            <dd>{summary.exercises}</dd>
          </div>
          <div>
            <dt>{t("strength_sets")}</dt>
            <dd>{summary.sets}</dd>
          </div>
          <div>
            <dt>{t("strength_reps")}</dt>
            <dd>{summary.reps}</dd>
          </div>
          <div>
            <dt>{t("strength_volume")}</dt>
            <dd>
              {formatKg(Math.round(toUnit(summary.volume, summary.unit)))}
              {summary.unit}
            </dd>
          </div>
        </dl>
      {/if}
    </div>

    <!-- The rest timer is opt in: it shows when turned on in the settings, or while a rest runs. -->
    {#if preferences.restTimer || workout.restEndsAt}<div class="rest">
        <RestPill
          startedAt={workout.restStartedAt}
          endsAt={workout.restEndsAt}
          {now}
          defaultSeconds={defaultRest}
          onrestart={() => store.startRest(defaultRest)}
          onset={(seconds) => store.startRest(seconds)}
          onstop={() => store.clearRest()}
        />
      </div>{/if}
  {/if}
</div>

{#if picking}
  <ExercisePicker
    exercises={data.exercises}
    onpick={(exercise, copy) => store.addExercise(exercise, copy, replacement)}
    onclose={() => {
      picking = false;
      replacement = undefined;
    }}
  />
{/if}

{#if settings}<WorkoutSettings
    {store}
    onclose={() => (settings = false)}
  />{/if}

{#if plateTarget}
  {@const target = plateTarget}
  {@const exercise = store.exercise(
    store.doc.workout.blocks.find((b) => b.id === target.blockId)?.exerciseId ??
      "",
  )}
  <PlateCalculator
    weightKg={target.set.weightKg ?? 0}
    barKg={exercise?.preference?.barKg ?? preferences.barKg}
    collarKg={preferences.collarKg}
    plates={preferences.plates}
    unit={asWeightUnit(target.set.enteredUnit)}
    onapply={(weightKg) =>
      store.updateSet(target.set, target.blockId, { weightKg })}
    onclose={() => (plateTarget = null)}
  />
{/if}

<FinishSheet
  bind:open={finishing}
  name={workout.name}
  seconds={elapsed}
  sets={summary.sets}
  volumeKg={summary.volume}
  unit={summary.unit}
  records={recordLines}
  hasOpenSets={workout.blocks.some(({ sets }) =>
    sets.some(({ completedAt }) => !completedAt),
  )}
  {busy}
  error={finishError}
  onfinish={finish}
/>

<style>
  .screen {
    max-width: 40rem;
    margin: 0 auto;
    padding: 0 0.75rem 9rem;
  }
  .bar {
    position: sticky;
    top: 4rem;
    z-index: 10;
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.75rem 0;
    background: var(--page);
  }
  .clock {
    display: grid;
    flex: 1;
    min-width: 0;
  }
  .name {
    overflow: hidden;
    color: var(--color-kumo-subtle);
    font-size: 0.875rem;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .elapsed {
    font-size: 1.5rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 1.1;
  }
  .offline {
    color: var(--color-kumo-subtle);
    font-size: 0.8125rem;
  }
  .round {
    display: grid;
    place-items: center;
    width: 2.75rem;
    height: 2.75rem;
    flex-shrink: 0;
    border-radius: 999px;
    background: var(--color-kumo-tint);
  }
  .round.finish {
    background: var(--accent-fill, var(--accent));
    color: var(--on-accent-fill);
  }
  .list {
    display: grid;
    gap: 0.75rem;
  }
  .empty {
    padding: 3rem 1rem 1rem;
    color: var(--color-kumo-subtle);
    text-align: center;
  }
  .add {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    height: 3.5rem;
    border: 1.5px dashed var(--border-strong);
    border-radius: 1.25rem;
    color: var(--accent-text, var(--accent));
    font-weight: 600;
  }
  .summary {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    padding: 1rem 0.5rem;
  }
  .summary dt {
    color: var(--color-kumo-subtle);
    font-size: 0.8125rem;
  }
  .summary dd {
    font-size: 1.125rem;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .rest {
    position: fixed;
    left: 50%;
    bottom: calc(5.5rem + env(safe-area-inset-bottom));
    z-index: 15;
    width: min(26rem, calc(100vw - 1.5rem));
    transform: translateX(-50%);
  }
  @media (min-width: 768px) {
    .rest {
      left: calc(50% + 7.5rem);
      bottom: 1.5rem;
    }
  }
  .paused {
    display: grid;
    justify-items: center;
    gap: 0.75rem;
    padding: 5rem 1rem;
  }
  .paused-title {
    font-size: 1.5rem;
    font-weight: 600;
  }
  .paused-clock {
    color: var(--color-kumo-subtle);
    font-size: 2.5rem;
    font-variant-numeric: tabular-nums;
  }
  .resume {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    margin-top: 1.5rem;
    height: 4.5rem;
    padding: 0 2.25rem;
    border-radius: 999px;
    background: var(--accent-fill, var(--accent));
    color: var(--on-accent-fill);
    font-size: 1.25rem;
    font-weight: 600;
  }
</style>
