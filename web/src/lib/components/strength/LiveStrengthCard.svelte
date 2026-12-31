<script lang="ts">
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import LiveDot from "#lib/components/LiveDot.svelte";
  import LivePill from "#lib/components/LivePill.svelte";
  import RecordBanner from "#lib/components/RecordBanner.svelte";
  import LoadedBar from "#lib/components/strength/LoadedBar.svelte";
  import WorkoutLifts from "#lib/components/strength/WorkoutLifts.svelte";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import { activityTypeLabel, sportIcon } from "#lib/activity-types.ts";
  import type { ActivityTypeSettingsOutput } from "#lib/api.ts";
  import { duration, localDate, localTime, splitUnit } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import {
    appWeightUnit,
    elapsedSeconds,
    formatWeightIn,
  } from "#lib/strength.ts";
  import {
    liveStrengthRecords,
    strengthRecordText,
    topStrengthRecord,
  } from "#lib/strength-records.ts";
  import type { LiveActivity } from "#lib/types.ts";
  import type { UnitSystem } from "#lib/units.ts";
  import { userDisplayName } from "#lib/user-name.ts";

  /* A strength workout in progress, laid out like the card it becomes once finished. */
  let {
    activity,
    progress,
    activityTypes,
    unitSystem,
    now,
    standalone = false,
  }: {
    activity: LiveActivity;
    progress: NonNullable<LiveActivity["strength"]>;
    activityTypes: ActivityTypeSettingsOutput[];
    unitSystem: UnitSystem;
    now: number;
    /** On the workout's own page, which has the status above the card and nowhere to link to. */
    standalone?: boolean;
  } = $props();

  const Icon = $derived(sportIcon(activity.sport));
  const paused = $derived(activity.status === "paused");
  const href = $derived(
    standalone ? undefined : `/train/live/${progress.workoutId}`,
  );
  // As on the finished card: a workout entered all in pounds reads in pounds, whatever the viewer's own units.
  const unit = $derived(progress.weightUnit ?? appWeightUnit(unitSystem));
  const seconds = $derived(
    activity.status === "ended"
      ? activity.elapsedSeconds
      : elapsedSeconds(
          activity.startedAt,
          progress.pausedSeconds,
          progress.pausedAt,
          now,
        ),
  );
  const volume = $derived(splitUnit(formatWeightIn(progress.volumeKg, unit)));
  const stats = $derived([
    {
      key: "time",
      label: t("strength_duration"),
      amount: duration(seconds),
      unit: "",
    },
    {
      key: "sets",
      label: t("strength_sets"),
      amount: String(progress.setsDone),
      unit:
        progress.setsPlanned > progress.setsDone
          ? t("strength_sets_planned", { planned: progress.setsPlanned })
          : "",
    },
    { key: "volume", label: t("strength_volume"), ...volume },
  ]);

  const records = $derived(liveStrengthRecords(progress.records));
  const topRecord = $derived(topStrengthRecord(records));
  const otherRecordLifts = $derived(
    new Set(
      records
        .map(({ exerciseId }) => exerciseId)
        .filter((id) => id !== topRecord?.exerciseId),
    ).size,
  );
  // Of the summary of a finished workout, what the lifts need. The year's medals are given at the finish.
  const summary = $derived({
    exercises: (progress.lifts ?? []).map((lift) => ({
      ...lift,
      yearRank: null,
    })),
    records,
    weightUnit: progress.weightUnit,
    year: new Date(activity.startedAt).getFullYear(),
  });

  // What the map is to a ride: the last set, on the bar. Only a barbell lift has one to draw.
  const bar = $derived.by(() => {
    const set = progress.lastSet;
    const barKg = progress.lifts?.find(
      (lift) => lift.exerciseName === set?.exerciseName,
    )?.barKg;
    if (!set?.weightKg || !barKg || set.weightKg < barKg) return null;
    const weight = formatWeightIn(set.weightKg, unit);
    return {
      weightKg: set.weightKg,
      barKg,
      unit: set.enteredUnit,
      lift: set.exerciseName,
      set: set.reps
        ? t("strength_weight_times_reps", { weight, reps: set.reps })
        : weight,
    };
  });
  // A lone lift is on the bar already.
  const showLifts = $derived(summary.exercises.length > (bar ? 1 : 0));
</script>

<LayerCard
  as="article"
  class="activity-card live-strength-card overflow-hidden"
>
  <svelte:element
    this={href ? "a" : "div"}
    class="activity-card-summary group grid gap-4 px-4 pt-4 pb-5 sm:px-5"
    {href}
  >
    <div class="flex items-start gap-3">
      <span class="relative shrink-0">
        {#if activity.athlete}
          <UserAvatar
            name={userDisplayName(activity.athlete)}
            src={activity.athlete.avatarUrl}
            size={40}
          />
        {:else}
          <span
            class="grid size-10 place-items-center rounded-full bg-signal-soft text-signal-text"
            ><Icon size={20} strokeWidth={1.75} /></span
          >
        {/if}
        {#if activity.status !== "ended"}<LiveDot {paused} />{/if}
      </span>
      <div class="grid min-w-0 flex-1 gap-1.5">
        <div class="flex items-start gap-2">
          <h3
            class={[
              "min-w-0 text-lg leading-snug font-semibold text-balance text-kumo-default",
              href &&
                "group-hover:underline group-hover:decoration-kumo-line group-hover:underline-offset-4",
            ]}
          >
            {progress.workoutName}
          </h3>
          {#if !standalone}<span class="mt-0.5 shrink-0"
              ><LivePill {paused} /></span
            >{/if}
        </div>
        <p
          class="activity-meta flex flex-wrap items-center gap-x-3 gap-y-0.5 text-base text-kumo-subtle"
        >
          {#if activity.athlete}<span class="font-medium text-kumo-default"
              >{userDisplayName(activity.athlete)}</span
            >{/if}<span>{localDate(activity.startedAt)}</span><span
            >{localTime(activity.startedAt)}</span
          ><span
            class="inline-flex"
            role="img"
            aria-label={activityTypeLabel(activityTypes, activity.sport)}
            ><Icon size={16} strokeWidth={1.75} /></span
          >
        </p>
      </div>
    </div>

    <div class="activity-feed-stats grid grid-flow-col auto-cols-fr">
      {#each stats as stat (stat.key)}
        <div
          class={`activity-stat stat-${stat.key} grid content-start gap-1 border-l border-kumo-hairline px-4 first:border-l-0 first:pl-0`}
        >
          <span class="truncate text-base text-kumo-subtle">{stat.label}</span>
          <strong
            class="flex items-baseline gap-1 text-2xl leading-8 font-semibold whitespace-nowrap tabular-nums text-kumo-default sm:text-[1.75rem]"
            >{stat.amount}{#if stat.unit}<span
                class="text-base font-medium text-kumo-subtle">{stat.unit}</span
              >{/if}</strong
          >
        </div>
      {/each}
    </div>
    {#if bar}<LoadedBar {...bar} />{/if}
    {#if showLifts && !topRecord}
      <WorkoutLifts {summary} {unitSystem} />
    {/if}
  </svelte:element>

  {#if topRecord}
    <RecordBanner
      medal="var(--medal-gold)"
      text={strengthRecordText(topRecord, unit)}
      more={otherRecordLifts}
      {href}
    />
    {#if showLifts}
      <svelte:element
        this={href ? "a" : "div"}
        class="activity-card-lifts block px-4 pt-4 pb-5 sm:px-5"
        {href}
      >
        <WorkoutLifts {summary} {unitSystem} />
      </svelte:element>
    {/if}
  {/if}
</LayerCard>
