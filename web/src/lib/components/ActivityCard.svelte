<script lang="ts">
  import { runRequest } from "#lib/effect.ts";

  import {
    ArrowUpRight,
    Heart,
    Medal,
    MessageCircle,
    Trophy,
  } from "@lucide/svelte";
  import { goto } from "$app/navigation";
  import {
    AverageMetric,
    activityTypeLabel,
    activityMapType,
    activityTypeSettings,
    sportIcon,
  } from "#lib/activity-types.ts";
  import { bestEffortDistance, bestEffortLabel } from "#lib/best-efforts.ts";
  import {
    achievementMedalLabel,
    achievementRank,
    distinctAchievementEfforts,
    shouldShowAchievementCount,
  } from "#lib/activity-achievements.ts";
  import { Button, LinkButton } from "kumo-svelte/components/button";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import RouteMap from "#lib/components/RouteMap.svelte";
  import { appWeightUnit, formatWeightIn } from "#lib/strength.ts";
  import UserAvatar from "#lib/components/UserAvatar.svelte";
  import WorkoutLifts from "#lib/components/strength/WorkoutLifts.svelte";
  import { userDisplayName, userPossessiveName } from "#lib/user-name.ts";
  import type { ActivityTypeSettingsOutput } from "#lib/api.ts";
  import type { Activity } from "#lib/types.ts";
  import {
    getSdkRequestOptions,
    socialControllerLike,
    socialControllerUnlike,
  } from "#lib/api.ts";
  import type { UnitSystem } from "#lib/units.ts";
  import {
    activityName,
    distance,
    duration,
    elevation,
    localDate,
    localTime,
    ordinal,
    pace,
    speed,
    splitUnit,
  } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import { cardPicture, isVideo, posterUrl } from "#lib/video.ts";
  import VideoDurationPill from "#lib/components/VideoDurationPill.svelte";

  let {
    activity,
    activityTypes,
    unitSystem,
    viewerId,
  }: {
    activity: Activity;
    activityTypes: ActivityTypeSettingsOutput[];
    unitSystem: UnitSystem;
    viewerId?: string;
  } = $props();
  // A workout entered all in pounds reads in pounds, whatever the viewer's own units.
  const strengthUnit = $derived(
    activity.strength?.weightUnit ?? appWeightUnit(unitSystem),
  );
  let liked = $state(false);
  let likeCount = $state(0);
  let likeBusy = $state(false);
  let descriptionExpanded = $state(false);
  $effect(() => {
    liked = activity.viewerLiked ?? false;
    likeCount = activity.likeCount ?? 0;
  });
  const Icon = $derived(sportIcon(activity.sport));
  const descriptionExpandable = $derived(
    (activity.description?.length ?? 0) > 320,
  );
  const settings = $derived(
    activityTypeSettings(activityTypes, activity.sport),
  );
  const average = $derived(
    settings.averageMetric === AverageMetric.Speed
      ? {
          key: "average",
          label: t("average_speed"),
          value: speed(activity.metrics?.avgSpeed ?? null, unitSystem),
        }
      : settings.averageMetric === AverageMetric.None
        ? null
        : {
            key: "average",
            label: t("pace"),
            value: pace(
              activity.metrics?.avgSpeed ?? null,
              unitSystem,
              settings.averageMetric === AverageMetric.SwimPace,
            ),
          },
  );
  const stats = $derived(
    activity.strength
      ? [
          {
            key: "time",
            label: t("strength_duration"),
            value: duration(activity.strength.durationSeconds),
          },
          {
            key: "sets",
            label: t("strength_sets"),
            value: String(activity.strength.setCount),
          },
          {
            key: "volume",
            label: t("strength_volume"),
            value: formatWeightIn(activity.strength.volumeKg, strengthUnit),
          },
        ]
      : [
          {
            key: "distance",
            label: t("distance"),
            value: distance(activity.metrics?.distance ?? null, unitSystem),
          },
          ...(average ? [average] : []),
          {
            key: "time",
            label: t("moving_time"),
            value: activity.metrics
              ? duration(
                  activity.metrics.movingTime ?? activity.metrics.elapsedTime,
                )
              : "—",
          },
          {
            key: "elevation",
            label: t("elevation"),
            value: elevation(
              activity.metrics?.elevationGain ?? null,
              unitSystem,
            ),
          },
        ],
  );
  const achievementCount = $derived(
    activity.achievementCount ?? activity.topBestEfforts?.length ?? 0,
  );
  const personalRecord = $derived(
    (() => {
      const records =
        activity.topBestEfforts
          ?.slice()
          .filter(({ overallRank }) => overallRank >= 1 && overallRank <= 3) ??
        [];
      const powerRecords = records.filter(({ type }) =>
        type.startsWith("power_"),
      );
      return (
        (powerRecords.length ? powerRecords : records).sort(
          (left, right) =>
            powerDuration(right.type) - powerDuration(left.type) ||
            bestEffortDistance(right.type) - bestEffortDistance(left.type) ||
            left.overallRank - right.overallRank,
        )[0] ?? null
      );
    })(),
  );

  const strengthRecordPriority = { heaviest: 0, e1rm: 1, reps_at_weight: 2 };
  /* The workout's most notable record: a heavier lift beats a better estimate beats more reps. */
  const strengthRecord = $derived(
    activity.strength?.records
      .toSorted(
        (left, right) =>
          strengthRecordPriority[left.kind] -
            strengthRecordPriority[right.kind] ||
          right.weightKg - left.weightKg,
      )
      .at(0) ?? null,
  );
  /* Without an all-time record, the lift that ranks best this year, as a 5K that is only the year's best
     still gets a medal. */
  const strengthYearBest = $derived(
    strengthRecord
      ? null
      : (activity.strength?.exercises
          .filter((lift) => lift.yearRank !== null)
          .map((lift) => ({ lift, top: heaviestSet(lift.sets) }))
          .filter(
            (
              entry,
            ): entry is {
              lift: (typeof entry)["lift"];
              top: NonNullable<(typeof entry)["top"]>;
            } => entry.top !== null,
          )
          .toSorted(
            (left, right) =>
              left.lift.yearRank! - right.lift.yearRank! ||
              (right.top.weightKg ?? 0) - (left.top.weightKg ?? 0),
          )
          .at(0) ?? null),
  );
  const otherRecordLifts = $derived(
    new Set(
      [
        ...(activity.strength?.records.map(({ exerciseId }) => exerciseId) ??
          []),
        ...(activity.strength?.exercises
          .filter((lift) => lift.yearRank !== null)
          .map(({ exerciseId }) => exerciseId) ?? []),
      ].filter(
        (id) =>
          id !==
          (strengthRecord?.exerciseId ?? strengthYearBest?.lift.exerciseId),
      ),
    ).size,
  );
  const prBanner = $derived(
    personalRecord
      ? {
          medal: medalColour(personalRecord.overallRank),
          text: `${achievementText(personalRecord)}!`,
          label: t("activity_rank_description", {
            rank: personalRecord.overallRank,
            achievement: achievementText(personalRecord),
          }),
          more: 0,
        }
      : strengthRecord
        ? {
            medal: "var(--medal-gold)",
            text: strengthRecordText(strengthRecord),
            label: strengthRecordText(strengthRecord),
            more: otherRecordLifts,
          }
        : strengthYearBest
          ? {
              medal: medalColour(strengthYearBest.lift.yearRank!),
              text: strengthYearText(strengthYearBest),
              label: strengthYearText(strengthYearBest),
              more: otherRecordLifts,
            }
          : null,
  );
  // A strength workout's lifts sit under its record banner and photos, so they come out of the summary when either is shown.
  const liftsBelowBanner = $derived(
    Boolean(
      activity.strength?.exercises.length &&
      (prBanner || activity.track || activity.images?.length),
    ),
  );
  const activityOwner = $derived(
    viewerId &&
      (activity.userId === viewerId || activity.athlete?.id === viewerId)
      ? t("achievement_owner_you")
      : activity.athlete
        ? userPossessiveName(activity.athlete)
        : t("achievement_owner_athlete"),
  );

  function achievementText(
    effort: NonNullable<Activity["topBestEfforts"]>[number],
  ): string {
    const { type } = effort;
    const label = bestEffortLabel(type);
    const rank = personalRecord?.overallRank ?? 1;
    const rankLabel = rank === 1 ? "" : `${ordinal(rank)} `;
    if (type === "longest_ride")
      return t("achievement_longest_ride", {
        owner: activityOwner,
        rank: rankLabel,
      });
    if (type === "biggest_climb")
      return t("achievement_biggest_climb", {
        owner: activityOwner,
        rank: rankLabel,
      });
    if (type.startsWith("power_")) {
      return t("achievement_highest_power", {
        owner: activityOwner,
        rank: rankLabel,
        duration: powerDurationLabel(type),
      });
    }
    return type.includes("power") || type === "elevation_gain"
      ? t("achievement_best", {
          owner: activityOwner,
          rank: rankLabel,
          effort: label,
        })
      : t("achievement_fastest", {
          owner: activityOwner,
          rank: rankLabel,
          effort: label,
        });
  }

  function strengthRecordText(
    record: NonNullable<Activity["strength"]>["records"][number],
  ): string {
    const weight = formatWeightIn(record.weightKg, strengthUnit);
    if (record.kind === "reps_at_weight")
      return t("strength_achievement_reps", {
        exercise: record.exerciseName,
        weight,
        reps: record.reps,
      });
    return t(
      record.kind === "heaviest"
        ? "strength_achievement_heaviest"
        : "strength_achievement_e1rm",
      {
        exercise: record.exerciseName,
        set: t("strength_weight_times_reps", { weight, reps: record.reps }),
      },
    );
  }

  function medalColour(rank: number): string {
    return rank === 1
      ? "var(--medal-gold)"
      : rank === 2
        ? "var(--medal-silver)"
        : "var(--medal-bronze)";
  }

  type StrengthLift = NonNullable<Activity["strength"]>["exercises"][number];

  /* The workout's heaviest set of a lift, most reps breaking a tie, as the server ranks it. */
  function heaviestSet(sets: StrengthLift["sets"]) {
    return sets
      .filter((set) => (set.weightKg ?? 0) > 0)
      .reduce<StrengthLift["sets"][number] | null>(
        (top, set) =>
          !top ||
          set.weightKg! > top.weightKg! ||
          (set.weightKg === top.weightKg && set.reps > top.reps)
            ? set
            : top,
        null,
      );
  }

  function strengthYearText({
    lift,
    top,
  }: {
    lift: StrengthLift;
    top: StrengthLift["sets"][number];
  }): string {
    const values = {
      exercise: lift.exerciseName,
      year: activity.strength!.year,
      set: t("strength_weight_times_reps", {
        weight: formatWeightIn(top.weightKg!, strengthUnit),
        reps: top.reps,
      }),
    };
    return lift.yearRank === 1
      ? t("strength_achievement_year", values)
      : t("strength_achievement_year_ranked", {
          ...values,
          rank: ordinal(lift.yearRank!),
        });
  }

  function powerDuration(type: string): number {
    const match = /^power_(\d+)(s|m|h)$/.exec(type);
    if (!match) return 0;
    const [, amount, unit] = match;
    return Number(amount) * (unit === "h" ? 3600 : unit === "m" ? 60 : 1);
  }

  function powerDurationLabel(type: string): string {
    const match = /^power_(\d+)(s|m|h)$/.exec(type);
    if (!match) return bestEffortLabel(type).replace(" power", "");
    const [, amount, unit] = match;
    return t(
      unit === "h"
        ? "power_duration_hours"
        : unit === "m"
          ? "power_duration_minutes"
          : "power_duration_seconds",
      { amount },
    );
  }

  function openActivity(event: MouseEvent) {
    if (
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      const link = event.currentTarget as HTMLAnchorElement;
      const href = link.getAttribute("href") ?? `/activities/${activity.id}`;
      const loadedPictures = [
        ...(link.closest("article")?.querySelectorAll("img") ?? []),
      ]
        .filter((image) => image.complete && image.naturalWidth > 0)
        .map((image) => image.currentSrc);
      // The gallery opens on the first photo. Its preview is on the way while the page loads.
      const firstPhoto = activity.images.map(posterUrl).find(Boolean);
      if (firstPhoto) new Image().src = firstPhoto;
      void goto(href, {
        state: { fromActivityList: true, loadedPictures },
      });
    }
  }

  async function toggleLike(event: MouseEvent) {
    event.stopPropagation();
    if (likeBusy) return;
    likeBusy = true;
    const next = !liked;
    liked = next;
    likeCount += next ? 1 : -1;
    try {
      const result = next
        ? await runRequest(
            socialControllerLike({ id: activity.id }, getSdkRequestOptions()),
          )
        : await runRequest(
            socialControllerUnlike({ id: activity.id }, getSdkRequestOptions()),
          );
      liked = result.liked;
      likeCount = result.likeCount;
    } catch {
      liked = !next;
      likeCount += next ? -1 : 1;
    } finally {
      likeBusy = false;
    }
  }
</script>

{#snippet media()}
  {@const split = Boolean(activity.track && activity.images?.length === 1)}
  <a class="block" href={`/activities/${activity.id}`} onclick={openActivity}>
    <div class={["grid gap-1 bg-kumo-fill", split && "sm:grid-cols-2"]}>
      {#if activity.track}
        <div
          class={[
            "activity-card-map pointer-events-none bg-kumo-fill",
            split ? "h-64 sm:h-[clamp(280px,34vw,440px)]" : "h-52 sm:h-64",
          ]}
        >
          <RouteMap
            coordinates={activity.track.coordinates}
            mode={activityMapType(activityTypes, activity)}
            compact
            showEndpoints={false}
          />
        </div>
      {/if}
      {#if activity.images?.length}
        <div
          class={[
            "grid gap-1",
            split
              ? "grid-cols-1"
              : activity.images.length === 1
                ? "grid-cols-1"
                : activity.images.length === 2
                  ? "grid-cols-2"
                  : "grid-cols-2 sm:grid-cols-3",
          ]}
          aria-label={t("activity_image_count", {
            count: activity.images.length,
          })}
        >
          {#each activity.images.slice(0, 6) as image}
            {@const picture = cardPicture(
              image,
              !split && activity.images.length === 1,
            )}
            {#if picture.src}
              <span
                class={[
                  "group/image relative block min-w-0 overflow-hidden bg-kumo-fill",
                  split
                    ? "h-64 sm:h-full"
                    : activity.images.length === 1
                      ? "h-[min(420px,60vw)] min-h-60"
                      : "h-56 sm:h-[clamp(200px,24vw,320px)]",
                ]}
              >
                <img
                  class="size-full object-cover transition-transform duration-300 group-hover/image:scale-[1.03] motion-reduce:transition-none"
                  sizes={picture.sizes}
                  srcset={picture.srcset}
                  src={picture.src}
                  alt={image.caption ?? ""}
                  width={image.width ?? undefined}
                  height={image.height ?? undefined}
                  loading="lazy"
                />
                {#if isVideo(image)}
                  <VideoDurationPill durationMs={image.durationMs} />
                {/if}
              </span>
            {/if}
          {/each}
        </div>
      {/if}
    </div>
  </a>
{/snippet}

<LayerCard as="article" class="activity-card overflow-hidden">
  <a
    class="activity-card-summary group grid gap-4 px-4 pt-4 pb-5 sm:px-5"
    href={`/activities/${activity.id}`}
    onclick={openActivity}
  >
    <div class="flex items-start gap-3">
      <UserAvatar
        name={activity.athlete ? userDisplayName(activity.athlete) : t("you")}
        src={activity.athlete?.avatarUrl}
        size={40}
      />
      <div class="grid min-w-0 flex-1 gap-1.5">
        <h3
          class="text-lg leading-snug font-semibold text-balance text-kumo-default group-hover:underline group-hover:decoration-kumo-line group-hover:underline-offset-4"
        >
          {activityName(activity)}
        </h3>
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
        {#if activity.tags?.length}<div
            class="flex flex-wrap gap-1.5 pt-0.5"
            aria-label={t("activity_tags")}
          >
            {#each activity.tags as tag}<span
                class="activity-tag rounded-full bg-kumo-tint px-2 py-0.5 text-xs font-medium text-kumo-default"
                >{t(tag)}</span
              >{/each}
          </div>{/if}
      </div>
      <ArrowUpRight
        class="mt-1 shrink-0 text-kumo-subtle opacity-0 group-hover:opacity-100"
        size={18}
      />
    </div>

    {#if activity.description}
      <p
        class={[
          "max-w-prose text-base whitespace-pre-line text-kumo-default",
          !descriptionExpanded && descriptionExpandable && "line-clamp-4",
        ]}
      >
        {activity.description}
      </p>
    {/if}

    <div class="activity-feed-stats grid grid-flow-col auto-cols-fr">
      {#if achievementCount > 0 || activity.topBestEfforts?.length}
        <div
          class={[
            "activity-stat activity-medal-stat grid content-start gap-1 pr-4",
            personalRecord && "max-sm:hidden",
          ]}
          aria-label={t("medals_count", { count: achievementCount })}
        >
          <span class="text-base text-kumo-subtle">{t("medals")}</span>
          <div class="flex h-8 items-center gap-0.5">
            {#if shouldShowAchievementCount(achievementCount, activity.topBestEfforts ?? [])}<strong
                class="mr-1 text-2xl font-semibold tabular-nums"
                >{achievementCount}</strong
              >{/if}
            {#each distinctAchievementEfforts(activity.topBestEfforts ?? []) as effort}
              {@const rank = achievementRank(effort)}
              <span
                class={[
                  "grid place-items-center",
                  rank === 1
                    ? "text-medal-gold"
                    : rank === 2
                      ? "text-medal-silver"
                      : "text-medal-bronze",
                ]}
                title={`${achievementMedalLabel(rank)}: ${bestEffortLabel(effort.type)}`}
                aria-label={`${achievementMedalLabel(rank)}: ${bestEffortLabel(effort.type)}`}
                ><Medal size={20} /></span
              >
            {/each}
          </div>
        </div>
      {/if}
      {#each stats as stat}
        {@const parts = splitUnit(stat.value)}
        <div
          class={[
            `activity-stat stat-${stat.key} grid content-start gap-1 border-l border-kumo-hairline px-4 first:border-l-0 first:pl-0`,
            stat.key === "elevation" && "max-sm:hidden",
          ]}
        >
          <span class="truncate text-base text-kumo-subtle">{stat.label}</span>
          <strong
            class="flex items-baseline gap-1 text-2xl leading-8 font-semibold whitespace-nowrap tabular-nums text-kumo-default sm:text-[1.75rem]"
            >{parts.amount}{#if parts.unit}<span
                class="text-base font-medium text-kumo-subtle"
                >{parts.unit}</span
              >{/if}</strong
          >
        </div>
      {/each}
    </div>
    {#if activity.strength?.exercises.length && !liftsBelowBanner}
      <WorkoutLifts summary={activity.strength} {unitSystem} />
    {/if}
  </a>

  {#if activity.description && descriptionExpandable}
    <button
      class="-mt-3 mb-4 ml-4 text-base font-medium text-kumo-link hover:underline sm:ml-5"
      type="button"
      aria-expanded={descriptionExpanded}
      onclick={() => (descriptionExpanded = !descriptionExpanded)}
      >{descriptionExpanded ? t("show_less") : t("show_more")}</button
    >
  {/if}

  {#if prBanner}
    <a
      class="activity-pr-banner group/pr flex items-center gap-3 border-t border-kumo-line bg-[color-mix(in_oklch,var(--pr-medal)_7%,var(--surface))] px-4 pt-2 pb-3 sm:px-5"
      style:--pr-medal={prBanner.medal}
      href={`/activities/${activity.id}#records`}
      onclick={openActivity}
      aria-label={prBanner.more > 0
        ? `${prBanner.label}, ${t("strength_achievement_more", { count: prBanner.more })}`
        : prBanner.label}
    >
      <span
        class="grid size-8 shrink-0 place-items-center rounded-full bg-[color-mix(in_oklch,var(--pr-medal)_20%,var(--surface))] text-[var(--pr-medal)]"
        aria-hidden="true"
        ><Trophy
          size={18}
          strokeWidth={2}
          class="fill-[color-mix(in_oklch,currentColor_35%,transparent)]"
        /></span
      >
      <strong
        class="min-w-0 text-base font-semibold text-kumo-default [text-box:trim-both_cap_alphabetic] group-hover/pr:underline group-hover/pr:decoration-kumo-line group-hover/pr:underline-offset-4"
        >{prBanner.text}</strong
      >
      {#if prBanner.more > 0}
        <span
          class="ml-auto shrink-0 text-base text-kumo-subtle [text-box:trim-both_cap_alphabetic] group-hover/pr:text-kumo-default"
          >{t("strength_achievement_more", { count: prBanner.more })}</span
        >
      {/if}
    </a>
  {/if}

  {#if activity.track || activity.images?.length}
    {@render media()}
  {/if}

  {#if liftsBelowBanner && activity.strength}
    <a
      class="activity-card-lifts block px-4 pt-4 pb-5 sm:px-5"
      href={`/activities/${activity.id}`}
      onclick={openActivity}
    >
      <WorkoutLifts summary={activity.strength} {unitSystem} />
    </a>
  {/if}

  {#if likeCount > 0 || activity.commentCount !== undefined}
    <div class="flex items-center gap-1 px-2.5 py-2 sm:px-3.5">
      <Button
        variant="ghost"
        class={`h-8 px-2 tabular-nums ${liked ? "text-like" : "text-kumo-subtle hover:text-kumo-default"}`}
        onclick={toggleLike}
        disabled={likeBusy}
        aria-label={liked ? t("unlike_activity") : t("like_activity")}
        ><Heart class="size-[17px]" fill={liked ? "currentColor" : "none"} />
        {likeCount}</Button
      >
      <LinkButton
        class="h-8 px-2 tabular-nums text-kumo-subtle hover:text-kumo-default"
        aria-label={t("comments_count", { count: activity.commentCount ?? 0 })}
        href={`/activities/${activity.id}#comments`}
        onclick={openActivity}
        ><MessageCircle class="size-[17px]" />
        {activity.commentCount ?? 0}</LinkButton
      >
    </div>
  {/if}
</LayerCard>
