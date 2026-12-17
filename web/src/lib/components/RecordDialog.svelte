<script lang="ts" module>
  import {
    strengthControllerGetActive,
    strengthControllerListRoutines,
    strengthControllerListWorkouts,
  } from "@kondis/sdk/effect";
  import { getSdkRequestOptions } from "#lib/api.ts";
  import { runRequest } from "#lib/effect.ts";

  async function loadStrength() {
    const options = getSdkRequestOptions();
    const [active, latest, routines] = await Promise.all([
      runRequest(strengthControllerGetActive(options)),
      runRequest(strengthControllerListWorkouts({ limit: 1 }, options)),
      runRequest(strengthControllerListRoutines(options)),
    ]);
    return {
      active: active.active,
      lastWorkout: latest.workouts[0] ?? null,
      routines,
    };
  }
</script>

<script lang="ts">
  import { Dumbbell, X } from "@lucide/svelte";
  import { afterNavigate } from "$app/navigation";
  import { Button } from "kumo-svelte/components/button";
  import { Dialog } from "kumo-svelte/components/dialog";
  import { Loader } from "kumo-svelte/components/loader";
  import { requestErrorMessage, t } from "#lib/i18n.ts";
  import { startWorkout } from "#lib/strength-start.ts";

  let { open = $bindable(false) }: { open: boolean } = $props();

  let strength = $state<Awaited<ReturnType<typeof loadStrength>> | null>(null);
  let loadError = $state<string | null>(null);
  let starting = $state(false);
  let startError = $state<string | null>(null);

  // Fresh each time it opens: a workout may have started or ended elsewhere.
  $effect(() => {
    if (!open) return;
    strength = null;
    loadError = null;
    startError = null;
    starting = false;
    let current = true;
    loadStrength().then(
      (result) => {
        if (current) strength = result;
      },
      (cause: unknown) => {
        if (current)
          loadError = requestErrorMessage(cause, "could_not_load_workouts");
      },
    );
    return () => {
      current = false;
    };
  });

  afterNavigate(() => {
    open = false;
  });

  async function start(from: { repeatWorkoutId?: string; routineId?: string }) {
    starting = true;
    startError = null;
    try {
      await startWorkout(from);
    } catch (cause) {
      startError = requestErrorMessage(cause, "strength_start_failed");
      starting = false;
    }
  }
</script>

<Dialog bind:open title={t("record")} size="lg" class="record-sheet p-5">
  <Button
    variant="ghost"
    shape="circle"
    size="lg"
    class="absolute top-4 right-4"
    aria-label={t("close")}
    onclick={() => (open = false)}><X size={22} /></Button
  >

  <!-- One section per kind of recording. The web records strength only;
       another kind, such as a timer, goes beside it as its own section. -->
  <section class="grid gap-4" aria-labelledby="record-strength">
    <div class="flex items-start gap-3">
      <span
        class="grid size-11 shrink-0 place-items-center rounded-lg bg-signal-soft text-signal-text"
        aria-hidden="true"><Dumbbell size={22} strokeWidth={1.75} /></span
      >
      <div class="grid gap-0.5">
        <h3 id="record-strength" class="text-lg font-semibold">
          {t("record_strength")}
        </h3>
        <p class="text-kumo-subtle">{t("record_strength_hint")}</p>
      </div>
    </div>

    {#if loadError}
      <p class="text-kumo-danger" role="alert">{loadError}</p>
    {:else if !strength}
      <div class="grid h-24 place-items-center text-kumo-subtle">
        <Loader />
      </div>
    {:else if strength.active}
      <a href="/train/workout" class="resume">
        <span class="dot" aria-hidden="true"></span>
        <span class="grid flex-1 gap-0.5">
          <strong>{strength.active.workout.name}</strong>
          <span class="text-kumo-subtle">{t("strength_resume")}</span>
        </span>
      </a>
    {:else}
      <div class="grid gap-1">
        <Button
          variant="primary"
          size="lg"
          class="h-14 w-full justify-center rounded-full text-base"
          loading={starting}
          onclick={() => start({})}>{t("strength_start_empty")}</Button
        >
        {#if strength.lastWorkout}
          {@const last = strength.lastWorkout}
          <Button
            class="w-full justify-center"
            variant="ghost"
            disabled={starting}
            onclick={() => start({ repeatWorkoutId: last.id })}
            >{t("strength_repeat_last", { name: last.name })}</Button
          >
        {/if}
      </div>
      {#if startError}
        <p class="text-kumo-danger" role="alert">{startError}</p>
      {/if}

      {#if strength.routines.length}
        <div class="grid gap-1">
          <h4 class="font-semibold">{t("strength_routines")}</h4>
          <ul class="divide-y divide-kumo-hairline">
            {#each strength.routines as routine (routine.id)}
              <li class="flex items-center justify-between gap-3 py-2">
                <a
                  class="min-w-0 truncate font-medium hover:underline"
                  href={`/train/routines/${routine.id}`}>{routine.name}</a
                >
                <Button
                  size="sm"
                  disabled={starting}
                  aria-label={`${t("strength_start_routine")}: ${routine.name}`}
                  onclick={() => start({ routineId: routine.id })}
                  >{t("strength_start_routine")}</Button
                >
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    {/if}

    <div class="flex flex-wrap gap-x-5 gap-y-1 text-sm font-medium">
      <a class="text-kumo-link" href="/train/routines/new"
        >{t("strength_new_routine")}</a
      >
      <a class="text-kumo-link" href="/train/exercises"
        >{t("strength_exercises")}</a
      >
    </div>
  </section>
</Dialog>

<style>
  /* On a phone the dialog rises from the bottom bar, where Record was tapped. */
  @media (width < 40rem) {
    :global(.record-sheet) {
      top: auto;
      bottom: 0;
      max-width: 100%;
      max-height: 85dvh;
      border-radius: 1.25rem 1.25rem 0 0;
      padding-bottom: calc(1.25rem + env(safe-area-inset-bottom));
    }
  }
  .resume {
    display: flex;
    align-items: center;
    gap: 0.875rem;
    padding: 1rem 1.25rem;
    border: 1px solid var(--border-strong);
    border-radius: 1.25rem;
    background: var(--color-kumo-tint);
  }
  .dot {
    width: 0.625rem;
    height: 0.625rem;
    border-radius: 999px;
    background: var(--accent);
  }
</style>
