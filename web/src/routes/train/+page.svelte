<script lang="ts">
  import { strengthControllerStart } from "@kondis/sdk/effect";
  import { goto } from "$app/navigation";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import { runRequest } from "#lib/effect.ts";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { t } from "#lib/i18n.ts";
  import {
    appWeightUnit,
    formatClock,
    formatKg,
    toUnit,
    uuid,
  } from "#lib/strength.ts";

  let { data } = $props();
  // Volume across workouts reads in the account's unit.
  const unit = $derived(appWeightUnit(data.unitSystem));
  let starting = $state(false);
  let error = $state<string | null>(null);

  const dateFormat = new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });

  async function start({
    repeatWorkoutId,
    routineId,
  }: { repeatWorkoutId?: string; routineId?: string } = {}) {
    starting = true;
    error = null;
    try {
      await runRequest(
        strengthControllerStart(
          {
            workoutCreateDto: {
              id: uuid(),
              startedAt: new Date().toISOString(),
              timezoneOffsetMinutes: -new Date().getTimezoneOffset(),
              repeatWorkoutId,
              routineId,
            },
          },
          getSdkRequestOptions(),
        ),
      );
      await goto("/train/workout");
    } catch (cause) {
      if ((cause as { status?: number }).status === 409) {
        await goto("/train/workout");
        return;
      }
      error = t("strength_start_failed");
      starting = false;
    }
  }
</script>

<svelte:head><title>{t("strength_train")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-2xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader title={t("strength_train")} />

  {#if data.active}
    <a href="/train/workout" class="resume">
      <span class="dot" aria-hidden="true"></span>
      <span class="grid flex-1 gap-0.5">
        <strong>{data.active.workout.name}</strong>
        <span class="text-kumo-subtle">{t("strength_resume")}</span>
      </span>
    </a>
  {:else}
    <button
      type="button"
      class="start"
      disabled={starting}
      onclick={() => start()}
    >
      {t("strength_start_empty")}
    </button>
    {#if error}<p class="mt-3 text-kumo-danger" role="alert">{error}</p>{/if}
  {/if}

  <div class="mt-8 flex flex-wrap items-baseline justify-between gap-2">
    <h2 class="text-lg font-semibold">{t("strength_routines")}</h2>
    <a class="font-medium text-kumo-link" href="/train/routines/new"
      >{t("strength_new_routine")}</a
    >
  </div>
  {#if data.routines.length}
    <ul
      class="mt-3 divide-y divide-kumo-hairline rounded-lg border border-kumo-hairline px-3"
    >
      {#each data.routines as routine (routine.id)}
        <li class="flex items-center justify-between gap-3 py-3">
          <a
            class="font-medium hover:underline"
            href={`/train/routines/${routine.id}`}>{routine.name}</a
          >
          <button
            type="button"
            class="text-sm font-medium text-kumo-link disabled:text-kumo-subtle"
            disabled={starting || !!data.active}
            onclick={() => start({ routineId: routine.id })}
            >{t("strength_start_routine")}</button
          >
        </li>
      {/each}
    </ul>
  {/if}
  <a
    class="mt-5 inline-block font-medium text-kumo-link"
    href="/train/exercises">{t("strength_exercises")}</a
  >

  <h2 class="mt-10 mb-3 text-lg font-semibold">{t("strength_history")}</h2>
  {#if data.workouts.length === 0}
    <p class="text-kumo-subtle">{t("strength_history_empty")}</p>
  {:else}
    <ul class="history">
      {#each data.workouts as workout (workout.id)}
        <li>
          <a
            href={workout.activityId
              ? `/activities/${workout.activityId}`
              : "/train"}
            class="item"
          >
            <span class="flex items-baseline justify-between gap-3">
              <strong>{workout.name}</strong>
              <span class="text-sm text-kumo-subtle"
                >{dateFormat.format(new Date(workout.startedAt))}</span
              >
            </span>
            {#if workout.summary}
              <span class="meta">
                <span>{formatClock(workout.summary.durationSeconds)}</span>
                <span
                  >{t("strength_sets_count", {
                    count: workout.summary.workingSets,
                  })}</span
                >
                <span
                  >{formatKg(
                    Math.round(toUnit(workout.summary.volumeKg, unit)),
                  )}
                  {unit}</span
                >
                {#if workout.summary.recordCount > 0}
                  <span class="pr"
                    >{t("strength_records_count", {
                      count: workout.summary.recordCount,
                    })}</span
                  >
                {/if}
              </span>
              <span class="tops">
                {#each workout.summary.topSets.slice(0, 3) as top (top.exerciseId)}
                  <span
                    >{top.exerciseName}
                    <b>{formatKg(toUnit(top.weightKg, unit))}×{top.reps}</b
                    ></span
                  >
                {/each}
              </span>
            {/if}
          </a>
        </li>
      {/each}
    </ul>
    {#if !data.active}
      <p class="mt-4 text-sm text-kumo-subtle">
        <button
          type="button"
          class="underline underline-offset-4"
          onclick={() => start({ repeatWorkoutId: data.workouts[0].id })}
          >{t("strength_repeat_last", { name: data.workouts[0].name })}</button
        >
      </p>
    {/if}
  {/if}
</div>

<style>
  .start {
    width: 100%;
    height: 4rem;
    border-radius: 999px;
    background: var(--accent-fill, var(--accent));
    color: var(--on-accent-fill);
    font-size: 1.125rem;
    font-weight: 600;
  }
  .start:disabled {
    opacity: 0.6;
  }
  .resume {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    padding: 1rem 1.25rem;
    border: 1px solid var(--border-strong);
    border-radius: 1.25rem;
    background: var(--color-kumo-base);
  }
  .dot {
    width: 0.625rem;
    height: 0.625rem;
    border-radius: 999px;
    background: var(--accent);
  }
  .history {
    display: grid;
    gap: 0.5rem;
  }
  .item {
    display: grid;
    gap: 0.375rem;
    padding: 0.875rem 1rem;
    border: 1px solid var(--border);
    border-radius: 1rem;
  }
  .item:hover {
    border-color: var(--border-strong);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1rem;
    color: var(--color-kumo-subtle);
    font-variant-numeric: tabular-nums;
  }
  .pr {
    color: var(--color-medal-gold);
    font-weight: 600;
  }
  .tops {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 1rem;
    font-size: 0.875rem;
  }
  .tops b {
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
</style>
