<script lang="ts">
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import {
    Clock3,
    Flame,
    Gauge,
    HeartPulse,
    Mountain,
    RotateCw,
    Timer,
    Zap,
  } from "@lucide/svelte";
  import {
    AverageMetric,
    type ActivityTypeSettings,
  } from "#lib/activity-types.ts";
  import {
    distance,
    duration,
    elevation,
    pace,
    speed,
    splitUnit,
  } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";
  import type { ActivityDetail } from "#lib/types.ts";
  import type { UnitSystem } from "#lib/units.ts";
  let {
    activity,
    settings: activitySettings,
    unitSystem,
  }: {
    activity: ActivityDetail;
    settings: ActivityTypeSettings;
    unitSystem: UnitSystem;
  } = $props();
  const averageMetric = $derived(activitySettings.averageMetric);
  const hasHeartRate = $derived(activity.metrics?.avgHr != null);
  const hasElevation = $derived(
    activity.metrics?.elevationGain != null ||
      activity.metrics?.elevationLoss != null,
  );
  const averageMetricStats = $derived(
    averageMetric === AverageMetric.None
      ? []
      : averageMetric === AverageMetric.Speed
        ? [
            {
              label: t("average_speed"),
              value: speed(activity.metrics?.avgSpeed ?? null, unitSystem),
              icon: Gauge,
            },
          ]
        : [
            {
              label: t("pace"),
              value: pace(
                activity.metrics?.avgSpeed ??
                  (activity.metrics?.distance != null
                    ? activity.metrics.distance /
                      (activity.metrics.movingTime ??
                        activity.metrics.elapsedTime)
                    : null),
                unitSystem,
                averageMetric === AverageMetric.SwimPace,
              ),
              icon: Gauge,
            },
          ],
  );
  // Pedalling sports also get the power and cadence a cyclist reads after a ride, when the file has them.
  const pedalStats = $derived(
    [
      {
        label: t("normalized_power"),
        value: activity.metrics?.normalizedPower,
        unit: "W",
        icon: Zap,
      },
      {
        label: t("max_power"),
        value: activity.metrics?.maxPower,
        unit: "W",
        icon: Zap,
      },
      {
        label: t("average_cadence"),
        value: activity.metrics?.avgCadence,
        unit: "rpm",
        icon: RotateCw,
      },
    ].flatMap(({ value, unit, ...stat }) =>
      value == null ? [] : [{ ...stat, value: `${value} ${unit}` }],
    ),
  );
  const stats = $derived([
    {
      label: t("distance"),
      value: distance(activity.metrics?.distance ?? null, unitSystem),
      icon: Gauge,
    },
    {
      label: t("moving_time"),
      value: activity.metrics
        ? duration(activity.metrics.movingTime ?? activity.metrics.elapsedTime)
        : "—",
      icon: Timer,
    },
    {
      label: t("elapsed_time"),
      value: activity.metrics ? duration(activity.metrics.elapsedTime) : "—",
      icon: Clock3,
    },
    ...(hasElevation
      ? [
          {
            label: t("elevation_gain"),
            value: elevation(
              activity.metrics?.elevationGain ?? null,
              unitSystem,
            ),
            icon: Mountain,
          },
        ]
      : []),
    ...averageMetricStats,
    ...(hasHeartRate
      ? [
          {
            label: t("average_heart_rate"),
            value: `${activity.metrics?.avgHr} bpm`,
            icon: HeartPulse,
          },
        ]
      : []),
    ...(activitySettings.showAveragePower
      ? [
          {
            label: t("average_power"),
            value:
              activity.metrics?.avgPower == null
                ? "—"
                : `${activity.metrics.avgPower} W`,
            icon: Zap,
          },
          ...pedalStats,
        ]
      : []),
    {
      label: t("energy"),
      value:
        activity.metrics?.calories == null
          ? "—"
          : `${activity.metrics.calories} kcal`,
      icon: Flame,
    },
  ]);
</script>

<LayerCard as="section" class="overflow-hidden">
  <div
    class="-mr-px -mb-px grid grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))]"
  >
    {#each stats as stat}
      {@const parts = splitUnit(stat.value)}
      <article
        class="grid content-start gap-1.5 border-r border-b border-kumo-hairline px-4 py-3.5"
      >
        <span class="flex items-center gap-1.5 text-base text-kumo-subtle"
          ><stat.icon size={14} strokeWidth={1.75} />{stat.label}</span
        >
        <strong
          class="flex items-baseline gap-1 text-[1.75rem] leading-8 font-semibold whitespace-nowrap tabular-nums text-kumo-default"
          >{parts.amount}{#if parts.unit}<span
              class="text-base font-medium text-kumo-subtle">{parts.unit}</span
            >{/if}</strong
        >
      </article>
    {/each}
  </div>
</LayerCard>
