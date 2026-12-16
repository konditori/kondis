<script lang="ts">
  import { strengthControllerStart } from "@kondis/sdk/effect";
  import { goto } from "$app/navigation";
  import { Button } from "kumo-svelte/components/button";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import { runRequest } from "#lib/effect.ts";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { requestErrorMessage, t } from "#lib/i18n.ts";
  import { uuid } from "#lib/strength.ts";

  let { data } = $props();
  let starting = $state(false);
  let error = $state<string | null>(null);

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
      error = requestErrorMessage(cause, "strength_start_failed");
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
    <Button
      variant="primary"
      size="lg"
      class="h-16 w-full justify-center rounded-full text-lg"
      loading={starting}
      onclick={() => start()}>{t("strength_start_empty")}</Button
    >
    {#if data.lastWorkout}
      {@const last = data.lastWorkout}
      <Button
        class="mt-2 w-full justify-center"
        variant="ghost"
        disabled={starting}
        onclick={() => start({ repeatWorkoutId: last.id })}
        >{t("strength_repeat_last", { name: last.name })}</Button
      >
    {/if}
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
          <Button
            size="sm"
            disabled={starting || !!data.active}
            onclick={() => start({ routineId: routine.id })}
            >{t("strength_start_routine")}</Button
          >
        </li>
      {/each}
    </ul>
  {/if}
  <a
    class="mt-5 inline-block font-medium text-kumo-link"
    href="/train/exercises">{t("strength_exercises")}</a
  >
</div>

<style>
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
</style>
