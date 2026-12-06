<script lang="ts">
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import { t } from "#lib/i18n.ts";
  import {
    elapsedSeconds,
    formatClock,
    formatStrengthWeight,
  } from "#lib/strength.ts";
  import type { LiveActivity } from "#lib/types.ts";
  import type { UnitSystem } from "#lib/units.ts";
  import { userDisplayName } from "#lib/user-name.ts";

  let {
    activity,
    progress,
    now,
    unitSystem,
    standalone = false,
  }: {
    activity: LiveActivity;
    progress: NonNullable<LiveActivity["strength"]>;
    now: number;
    unitSystem: UnitSystem;
    standalone?: boolean;
  } = $props();
  const athleteName = $derived(
    activity.athlete ? userDisplayName(activity.athlete) : "",
  );
  const latestRecord = $derived(progress.records.at(-1));
</script>

<LayerCard as="article" class="activity-card overflow-hidden">
  <svelte:element
    this={standalone ? "div" : "a"}
    class="grid gap-4 px-4 py-4 sm:px-5"
    href={standalone ? undefined : `/train/live/${progress.workoutId}`}
  >
    <div class="flex items-start gap-3">
      {#if activity.athlete}
        <UserAvatar
          name={athleteName}
          src={activity.athlete.avatarUrl}
          size={40}
        />
      {/if}
      <div class="min-w-0 flex-1">
        <h3 class="font-semibold">{progress.workoutName}</h3>
        <p class="flex flex-wrap items-center gap-x-2 text-sm text-kumo-subtle">
          {#if athleteName}<span>{athleteName}</span>{/if}
          <span class="inline-flex items-center gap-1.5">
            <span
              class={[
                "size-2 rounded-full",
                activity.status === "paused"
                  ? "bg-kumo-inactive"
                  : "bg-signal-text",
              ]}
            ></span>
            {activity.status === "paused"
              ? t("paused")
              : activity.status === "ended"
                ? t("finished")
                : activity.status === "discarded"
                  ? t("strength_workout_unavailable")
                  : t("strength_lifting_now")}
          </span>
        </p>
      </div>
      <span class="text-lg font-semibold tabular-nums"
        >{formatClock(
          activity.status === "ended"
            ? activity.elapsedSeconds
            : elapsedSeconds(
                activity.startedAt,
                progress.pausedSeconds,
                progress.pausedAt,
                now,
              ),
        )}</span
      >
    </div>

    {#if progress.lastSet}
      {@const { exerciseName, weightKg, reps } = progress.lastSet}
      <p class="text-lg font-medium">
        {exerciseName}
        <span class="whitespace-nowrap tabular-nums text-kumo-subtle">
          {#if weightKg !== null}{formatStrengthWeight(
              weightKg,
              unitSystem,
            )}{/if}
          {#if reps !== null}{weightKg === null
              ? `${reps} ${t("strength_reps_unit")}`
              : `× ${reps}`}{/if}
        </span>
      </p>
    {/if}

    {#if progress.setsPlanned}
      <div class="flex flex-wrap gap-x-3 gap-y-1.5" aria-hidden="true">
        {#each progress.exercises as exercise}
          <div class="flex flex-wrap gap-1" title={exercise.exerciseName}>
            {#each exercise.marks as mark}
              <span
                class={[
                  "size-2.5 rounded-full border",
                  mark === "record"
                    ? "border-medal-gold bg-medal-gold"
                    : mark === "done"
                      ? "border-kumo-inactive bg-kumo-inactive"
                      : "border-kumo-line",
                ]}
              ></span>
            {/each}
          </div>
        {/each}
      </div>
    {/if}
    <div class="flex flex-wrap justify-between gap-2 text-sm text-kumo-subtle">
      <span
        >{t("strength_set_progress", {
          done: progress.setsDone,
          planned: progress.setsPlanned,
        })}</span
      >
      {#if latestRecord}<span class="text-medal-gold"
          >{t("strength_record_on", { name: latestRecord.exerciseName })}</span
        >{/if}
    </div>
  </svelte:element>
</LayerCard>
