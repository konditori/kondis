<script lang="ts">
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import PageHeader from "#lib/components/PageHeader.svelte";
  import { ArrowLeft, ChevronRight, Medal, Timer } from "@lucide/svelte";
  import { activityTypeSettings } from "#lib/activity-types.ts";
  import {
    activityName,
    effortDuration,
    localDate,
    pace,
    speed,
  } from "#lib/format.ts";
  import { t } from "#lib/i18n.ts";

  let { data } = $props();
  let activeActivityId = $state<string | null>(null);
  let selectedActivityId = $state<string | null>(null);
  const history = $derived(data.history);
  const activities = $derived(history.activities ?? []);
  const source = $derived(
    activities.find(({ id }) => id === history.sourceActivityId) ??
      activities[0],
  );
  const averageMetric = $derived(
    source
      ? activityTypeSettings(data.activityTypes, source.sport).averageMetric
      : "pace",
  );
  const isSpeed = $derived(averageMetric === "speed");
  const efforts = $derived(
    activities.map((activity) => ({
      ...activity,
      chartValue: isSpeed
        ? (activity.metrics?.avgSpeed ?? 0)
        : activity.metrics?.avgSpeed && activity.metrics.avgSpeed > 0
          ? 1000 / activity.metrics.avgSpeed
          : 0,
    })),
  );
  const validValues = $derived(
    efforts.map(({ chartValue }) => chartValue).filter((value) => value > 0),
  );
  const average = $derived(
    validValues.length > 0
      ? validValues.reduce((sum, value) => sum + value, 0) / validValues.length
      : 0,
  );
  const lower = $derived(validValues.length > 0 ? Math.min(...validValues) : 0);
  const upper = $derived(validValues.length > 0 ? Math.max(...validValues) : 1);
  const spread = $derived(Math.max(upper - lower, upper * 0.04, 1));
  const axisTicks = $derived(
    Array.from(
      { length: 5 },
      (_, index) => lower + ((upper - lower) * index) / 4,
    ),
  );

  function chartY(value: number): number {
    return isSpeed
      ? 250 - ((value - lower) / spread) * 190
      : 60 + ((value - lower) / spread) * 190;
  }

  const chartPoints = $derived(
    efforts.map((effort, index) => ({
      ...effort,
      x: efforts.length === 1 ? 500 : 64 + (index / (efforts.length - 1)) * 872,
      y: chartY(effort.chartValue),
    })),
  );
  const averageY = $derived(chartY(average));
  const linePoints = $derived(
    chartPoints.map(({ x, y }) => `${x},${y}`).join(" "),
  );
  const trendPoints = $derived(
    chartPoints.map((point, index) => {
      const radius = Math.min(2, Math.floor(chartPoints.length / 2));
      const nearby = efforts.slice(
        Math.max(0, index - radius),
        Math.min(efforts.length, index + radius + 1),
      );
      const value =
        nearby.reduce((sum, effort) => sum + effort.chartValue, 0) /
        nearby.length;
      return {
        x: point.x,
        y: chartY(value),
      };
    }),
  );
  const trendPath = $derived(smoothPath(trendPoints));
  const fastest = $derived(
    validValues.length > 0
      ? isSpeed
        ? Math.max(...validValues)
        : Math.min(...validValues)
      : 0,
  );
  const slowest = $derived(
    validValues.length > 0
      ? isSpeed
        ? Math.min(...validValues)
        : Math.max(...validValues)
      : 0,
  );
  const fastestY = $derived(chartY(fastest));
  const slowestY = $derived(chartY(slowest));
  const selectedPoint = $derived(
    chartPoints.find((point) => point.id === selectedActivityId) ?? null,
  );

  function performance(value: number | null): string {
    return isSpeed
      ? speed(value, data.unitSystem)
      : pace(value, data.unitSystem);
  }

  function difference(value: number): string {
    if (!value || !average) return "—";
    if (isSpeed) {
      const differenceValue = value - average;
      const factor = data.unitSystem === "metric" ? 3.6 : 2.236936;
      const unit = data.unitSystem === "metric" ? "km/h" : "mph";
      return `${differenceValue >= 0 ? "+" : ""}${(differenceValue * factor).toFixed(1)} ${unit}`;
    }
    const differenceValue = Math.round(
      (value - average) * (data.unitSystem === "metric" ? 1 : 1.609344),
    );
    const unit = data.unitSystem === "metric" ? "km" : "mi";
    return `${differenceValue > 0 ? "+" : ""}${differenceValue}s/${unit}`;
  }

  function displayChartValue(value: number): string {
    return performance(isSpeed ? value : value > 0 ? 1000 / value : null);
  }

  function axisLabel(value: number): string {
    return performance(
      isSpeed ? value : value > 0 ? 1000 / value : null,
    ).replace(" min/", "/");
  }

  function smoothPath(points: { x: number; y: number }[]): string {
    if (!points.length) return "";
    if (points.length === 1) return `M ${points[0].x},${points[0].y}`;
    let path = `M ${points[0].x},${points[0].y}`;
    for (let index = 1; index < points.length; index += 1) {
      const previous = points[index - 1];
      const point = points[index];
      const midpointX = (previous.x + point.x) / 2;
      const midpointY = (previous.y + point.y) / 2;
      path += ` Q ${previous.x},${previous.y} ${midpointX},${midpointY}`;
      if (index === points.length - 1) {
        path += ` Q ${point.x},${point.y} ${point.x},${point.y}`;
      }
    }
    return path;
  }

  function tooltipX(x: number): number {
    return Math.min(Math.max(x - 95, 48), 760);
  }
</script>

<svelte:head><title>{t("matched_routes")} · Kondis</title></svelte:head>

<div class="mx-auto w-full max-w-5xl px-4 py-8 md:px-8 md:py-10">
  <PageHeader
    title={t("matched", {
      activities: isSpeed ? t("matched_rides") : t("matched_runs"),
    })}
    description={t("compare_route_activities", { count: activities.length })}
  >
    {#snippet lead()}
      <a
        class="inline-flex w-max items-center gap-1.5 text-base font-medium text-kumo-subtle hover:text-kumo-default"
        href={`/activities/${history.sourceActivityId}`}
        ><ArrowLeft size={16} /> {t("back_to_activity")}</a
      >
    {/snippet}
  </PageHeader>

  {#if validValues.length > 0}
    <section class="grid gap-3" aria-label={t("route_performance_over_time")}>
      <h2 class="text-lg font-semibold">{isSpeed ? t("speed") : t("pace")}</h2>
      <LayerCard class="matched-route-chart grid gap-4 px-4 pt-4 pb-4 sm:px-5">
        <dl
          class="grid grid-cols-3 gap-x-4 border-b border-kumo-hairline pb-4"
          aria-label={t("performance_summary")}
        >
          <div class="grid gap-1">
            <dt class="text-base text-kumo-subtle">{t("fastest")}</dt>
            <dd class="text-2xl font-semibold tabular-nums text-medal-gold">
              {displayChartValue(fastest)}
            </dd>
          </div>
          <div class="grid gap-1 border-l border-kumo-hairline pl-4">
            <dt class="text-base text-kumo-subtle">{t("all_time_average")}</dt>
            <dd class="text-2xl font-semibold tabular-nums">
              {displayChartValue(average)}
            </dd>
          </div>
          <div class="grid gap-1 border-l border-kumo-hairline pl-4">
            <dt class="text-base text-kumo-subtle">{t("slowest")}</dt>
            <dd class="text-2xl font-semibold tabular-nums text-medal-bronze">
              {displayChartValue(slowest)}
            </dd>
          </div>
        </dl>
        <svg
          viewBox="0 0 1000 300"
          role="img"
          aria-label={`${isSpeed ? "Speed" : "Pace"} for each matched activity`}
        >
          <line class="chart-y-axis" x1="48" x2="48" y1="28" y2="270" />
          <text class="chart-axis-title" x="48" y="20"
            >{isSpeed ? t("speed") : t("pace")}</text
          >
          {#each axisTicks as tick}
            <line
              class="chart-grid"
              x1="48"
              x2="952"
              y1={chartY(tick)}
              y2={chartY(tick)}
            />
            <line
              class="chart-y-tick"
              x1="43"
              x2="48"
              y1={chartY(tick)}
              y2={chartY(tick)}
            />
            <text
              class="chart-axis-label"
              x="39"
              y={chartY(tick) + 4}
              text-anchor="end">{axisLabel(tick)}</text
            >
          {/each}
          <line
            class="chart-guide chart-fastest"
            x1="48"
            x2="952"
            y1={fastestY}
            y2={fastestY}
          />
          <line
            class="chart-average"
            x1="48"
            x2="952"
            y1={averageY}
            y2={averageY}
          />
          <line
            class="chart-guide chart-slowest"
            x1="48"
            x2="952"
            y1={slowestY}
            y2={slowestY}
          />
          <polyline class="chart-line" points={linePoints} />
          <path class="chart-trend" d={trendPath} />
          {#each chartPoints as point}
            <a
              class="chart-point"
              class:active={activeActivityId === point.id}
              class:fastest={point.chartValue === fastest}
              href={`/activities/${point.id}`}
              aria-label={`${activityName(point)}, ${performance(point.metrics?.avgSpeed ?? null)}`}
              onmouseenter={() => (activeActivityId = point.id)}
              onmouseleave={() => (activeActivityId = null)}
              onfocus={() => (activeActivityId = point.id)}
              onblur={() => (activeActivityId = null)}
              onclick={(event) => {
                event.preventDefault();
                selectedActivityId =
                  selectedActivityId === point.id ? null : point.id;
              }}
            >
              <circle
                class:current={point.id === history.sourceActivityId}
                cx={point.x}
                cy={point.y}
                r={point.id === history.sourceActivityId ||
                activeActivityId === point.id
                  ? 9
                  : 6}
              />
              <title
                >{activityName(point)} · {performance(
                  point.metrics?.avgSpeed ?? null,
                )}</title
              >
            </a>
          {/each}
          {#if selectedPoint}
            <line
              class="chart-selection-line"
              x1={selectedPoint.x}
              x2={selectedPoint.x}
              y1="28"
              y2="270"
            />
            <circle
              class="chart-selection-point"
              cx={selectedPoint.x}
              cy={selectedPoint.y}
              r="8"
            />
            <g
              class="chart-selection-tooltip"
              transform={`translate(${tooltipX(selectedPoint.x)} 18)`}
            >
              <rect width="190" height="58" rx="2" />
              <text x="12" y="22" class="chart-selection-name"
                >{activityName(selectedPoint)}</text
              >
              <text x="12" y="44" class="chart-selection-value"
                >{performance(selectedPoint.metrics?.avgSpeed ?? null)}</text
              >
              <text x="104" y="44" class="chart-selection-difference"
                >{difference(selectedPoint.chartValue)}</text
              >
            </g>
          {/if}
        </svg>
        <div
          class="flex justify-between text-base text-kumo-subtle tabular-nums"
        >
          <span>{localDate(efforts[0].startedAt)}</span><span
            >{localDate(efforts.at(-1)!.startedAt)}</span
          >
        </div>
        <div
          class="flex flex-wrap items-center gap-x-5 gap-y-2 text-base text-kumo-subtle"
        >
          <strong class="font-medium text-kumo-default"
            >{t("activities_count", { count: activities.length })}</strong
          ><span class="inline-flex items-center gap-1.5"
            ><i class="w-6 border-t-[3px] border-kumo-success"></i>{t(
              "trending_average",
            )}</span
          ><span class="inline-flex items-center gap-1.5"
            ><i class="w-6 border-t-2 border-(--chart-route)"></i>{t(
              "each_effort",
            )}</span
          >
        </div>
      </LayerCard>
    </section>
  {/if}

  <section class="mt-10 grid gap-3">
    <h2 class="text-lg font-semibold">
      {t("activities_count", { count: activities.length })}
    </h2>
    <LayerCard class="overflow-x-auto">
      <div
        class="min-w-[38rem] text-base"
        role="table"
        aria-label={t("matched_route_activities")}
      >
        <div
          class="grid grid-cols-[8rem_minmax(0,1.6fr)_repeat(3,minmax(0,1fr))_1.25rem] gap-3 border-b border-kumo-line bg-kumo-elevated px-4 py-2 text-xs font-semibold text-kumo-subtle"
          role="row"
        >
          <span role="columnheader">{t("date")}</span><span role="columnheader"
            >{t("activity")}</span
          ><span role="columnheader">{isSpeed ? t("speed") : t("pace")}</span
          ><span role="columnheader">{t("versus_average")}</span><span
            role="columnheader">{t("moving_time")}</span
          ><span></span>
        </div>
        {#each [...efforts].reverse() as effort}
          {@const better = isSpeed
            ? effort.chartValue > average
            : effort.chartValue < average}
          <a
            class={[
              "grid grid-cols-[8rem_minmax(0,1.6fr)_repeat(3,minmax(0,1fr))_1.25rem] items-center gap-3 border-b border-kumo-hairline px-4 py-2.5 tabular-nums last:border-b-0",
              effort.id === history.sourceActivityId
                ? "bg-signal-soft"
                : activeActivityId === effort.id
                  ? "bg-kumo-tint"
                  : "hover:bg-kumo-tint",
            ]}
            role="row"
            href={`/activities/${effort.id}`}
            onmouseenter={() => (activeActivityId = effort.id)}
            onmouseleave={() => (activeActivityId = null)}
            onfocus={() => (activeActivityId = effort.id)}
            onblur={() => (activeActivityId = null)}
          >
            <span class="text-kumo-subtle" role="cell"
              >{localDate(effort.startedAt)}</span
            >
            <span class="grid min-w-0" role="cell"
              ><strong class="truncate font-medium"
                >{#if effort.chartValue === fastest}<Medal
                    class="mr-1 inline text-medal-gold"
                    size={15}
                  />{/if}{activityName(effort)}</strong
              >{#if effort.id === history.sourceActivityId}<small
                  class="text-base text-signal-text"
                  >{t("this_activity", {
                    activity: isSpeed ? t("ride") : t("run"),
                  })}</small
                >{/if}</span
            >
            <span class="font-medium" role="cell"
              >{performance(effort.metrics?.avgSpeed ?? null)}</span
            >
            <span
              class={better
                ? "font-medium text-kumo-success"
                : "text-kumo-subtle"}
              role="cell">{difference(effort.chartValue)}</span
            >
            <span class="inline-flex items-center gap-1.5" role="cell"
              ><Timer class="text-kumo-subtle" size={15} />{effort.metrics
                ? effortDuration(
                    effort.metrics.movingTime ?? effort.metrics.elapsedTime,
                  )
                : "—"}</span
            >
            <ChevronRight class="text-kumo-subtle" size={17} />
          </a>
        {/each}
      </div>
    </LayerCard>
  </section>
</div>

<style>
  svg {
    width: 100%;
    height: auto;
    max-height: 300px;
    overflow: visible;
  }
  text {
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
  }
  .chart-grid,
  .chart-guide {
    stroke: var(--border);
    stroke-dasharray: 4 6;
  }
  .chart-average {
    stroke: var(--border-strong);
    stroke-width: 1.5;
    stroke-dasharray: 7 7;
  }
  .chart-y-axis,
  .chart-y-tick {
    stroke: var(--border-strong);
    stroke-width: 1.2;
  }
  .chart-axis-title,
  .chart-axis-label {
    fill: var(--text-muted);
  }
  .chart-axis-title {
    font-size: 13px;
  }
  .chart-axis-label {
    font-size: 12px;
  }
  .chart-line {
    fill: none;
    stroke: var(--chart-route);
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .chart-trend {
    fill: none;
    stroke: var(--success);
    stroke-width: 4;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  circle {
    fill: var(--surface);
    stroke: var(--accent);
    stroke-width: 3;
    transition:
      r 140ms ease,
      fill 140ms ease;
  }
  .chart-point {
    cursor: pointer;
  }
  .chart-point.active circle {
    fill: var(--accent-soft);
  }
  .chart-point.fastest circle {
    fill: var(--medal-gold);
    stroke: var(--medal-gold);
  }
  circle.current {
    fill: var(--accent);
    stroke: var(--surface);
    stroke-width: 4;
  }
  .chart-selection-line {
    stroke: var(--border-strong);
  }
  .chart-selection-point {
    fill: var(--chart-heart);
    stroke: var(--surface);
    stroke-width: 2;
  }
  .chart-selection-tooltip rect {
    fill: var(--surface);
    stroke: var(--border);
  }
  .chart-selection-name {
    fill: var(--text);
    font-size: 15px;
    font-weight: 600;
  }
  .chart-selection-value {
    fill: var(--text-muted);
    font-size: 13px;
  }
  .chart-selection-difference {
    fill: var(--accent-text);
    font-size: 13px;
    font-weight: 600;
  }
  @media (prefers-reduced-motion: reduce) {
    circle {
      transition: none;
    }
  }
</style>
