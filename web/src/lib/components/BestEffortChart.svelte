<script lang="ts">
  import { bestEffortValue } from "#lib/format.ts";
  import type { BestEffortHistory } from "#lib/types.ts";
  import type { UnitSystem } from "#lib/units.ts";

  type ChartEffort = Pick<
    BestEffortHistory["efforts"][number],
    "startedAt" | "value" | "overallRank" | "yearRank"
  > & { activityId: string | null };

  let {
    efforts,
    label,
    valueKind = "duration",
    higherIsBetter,
    unitSystem,
    formatValue,
    formatTick,
  }: {
    efforts: ChartEffort[];
    label: string;
    valueKind?: BestEffortHistory["valueKind"];
    higherIsBetter: boolean;
    unitSystem: UnitSystem;
    /** Overrides the best-effort formatting, for values that are not a time, distance or power. */
    formatValue?: (value: number) => string;
    /** Formats the axis labels, when they need less precision than a point. */
    formatTick?: (value: number) => string;
  } = $props();
  const format = (value: number) =>
    formatValue
      ? formatValue(value)
      : bestEffortValue(value, valueKind, unitSystem);

  const width = 900;
  const height = 300;
  const padding = { top: 24, right: 24, bottom: 42, left: 58 };
  const tooltipWidth = 162;
  const tooltipHeight = 52;
  let hoveredIndex = $state<number | null>(null);
  const dates = $derived(
    efforts.map((effort) => new Date(effort.startedAt).getTime()),
  );
  const values = $derived(efforts.map((effort) => effort.value));
  const minDate = $derived(Math.min(...dates));
  const maxDate = $derived(Math.max(...dates));
  const logarithmicValues = $derived(values.map((value) => Math.log(value)));
  const logarithmicMinimum = $derived(Math.min(...logarithmicValues));
  const logarithmicMaximum = $derived(Math.max(...logarithmicValues));
  const logarithmicPadding = $derived(
    Math.max((logarithmicMaximum - logarithmicMinimum) * 0.12, 0.04),
  );
  const yMin = $derived(logarithmicMinimum - logarithmicPadding);
  const yMax = $derived(logarithmicMaximum + logarithmicPadding);

  function x(index: number): number {
    if (minDate === maxDate) return width / 2;
    return (
      padding.left +
      ((dates[index] - minDate) / (maxDate - minDate)) *
        (width - padding.left - padding.right)
    );
  }

  function y(value: number): number {
    const ratio = (Math.log(value) - yMin) / (yMax - yMin);
    return (
      padding.top +
      (higherIsBetter ? 1 - ratio : ratio) *
        (height - padding.top - padding.bottom)
    );
  }

  function tooltipX(index: number): number {
    return Math.min(
      Math.max(x(index) - tooltipWidth / 2, padding.left),
      width - padding.right - tooltipWidth,
    );
  }

  function tooltipY(index: number): number {
    const above = y(efforts[index].value) - tooltipHeight - 12;
    return above >= 4 ? above : y(efforts[index].value) + 12;
  }

  const points = $derived(
    efforts.map((effort, index) => `${x(index)},${y(effort.value)}`).join(" "),
  );
  const yTicks = $derived(
    [yMin, (yMin + yMax) / 2, yMax].map((value) => Math.exp(value)),
  );
  const firstYear = $derived(new Date(minDate).getFullYear());
  const lastYear = $derived(new Date(maxDate).getFullYear());
</script>

<div class="overflow-x-auto">
  <svg
    class="effort-chart"
    viewBox={`0 0 ${width} ${height}`}
    role="img"
    aria-label={`${label} best efforts over time`}
  >
    {#each yTicks as tick}
      <line
        x1={padding.left}
        x2={width - padding.right}
        y1={y(tick)}
        y2={y(tick)}
        class="chart-grid"
      />
      <text
        x={padding.left - 11}
        y={y(tick) + 4}
        text-anchor="end"
        class="chart-label">{(formatTick ?? format)(tick)}</text
      >
    {/each}
    {#if efforts.length > 1}
      <polyline {points} class="chart-line" />
    {/if}
    {#each efforts as effort, index}
      <a
        href={effort.activityId
          ? `/activities/${effort.activityId}`
          : undefined}
        aria-label={`${format(effort.value)} on ${new Date(effort.startedAt).toLocaleDateString()}`}
        onmouseenter={() => (hoveredIndex = index)}
        onmouseleave={() => (hoveredIndex = null)}
        onfocus={() => (hoveredIndex = index)}
        onblur={() => (hoveredIndex = null)}
      >
        <circle
          class="chart-hit-area"
          cx={x(index)}
          cy={y(effort.value)}
          r="12"
        />
        <circle
          class="chart-point"
          cx={x(index)}
          cy={y(effort.value)}
          r={effort.overallRank <= 3 ? 6 : effort.yearRank === 1 ? 5 : 4}
          class:gold-point={effort.overallRank === 1}
          class:silver-point={effort.overallRank === 2}
          class:bronze-point={effort.overallRank === 3}
          class:year-point={effort.yearRank === 1 && effort.overallRank > 3}
        />
      </a>
    {/each}
    {#if hoveredIndex !== null}
      {@const effort = efforts[hoveredIndex]}
      <g
        class="chart-tooltip"
        transform={`translate(${tooltipX(hoveredIndex)} ${tooltipY(hoveredIndex)})`}
      >
        <rect width={tooltipWidth} height={tooltipHeight} rx="8" />
        <text x="12" y="22" class="chart-tooltip-time"
          >{format(effort.value)}</text
        >
        <text x="12" y="40" class="chart-tooltip-date">
          {new Date(effort.startedAt).toLocaleDateString(undefined, {
            day: "numeric",
            month: "short",
            year: "numeric",
          })}
        </text>
      </g>
    {/if}
    <text x={padding.left} y={height - 10} class="chart-label">{firstYear}</text
    >
    {#if lastYear !== firstYear}<text
        x={width - padding.right}
        y={height - 10}
        text-anchor="end"
        class="chart-label">{lastYear}</text
      >{/if}
  </svg>
</div>

<style>
  .effort-chart {
    display: block;
    width: 100%;
    min-width: 38rem;
    overflow: visible;
  }
  text {
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
  }
  .chart-grid {
    stroke: var(--border);
    stroke-dasharray: 3 5;
  }
  .chart-label {
    fill: var(--text-muted);
    font-size: 12px;
  }
  .chart-line {
    fill: none;
    stroke: var(--chart-route);
    stroke-width: 2.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .chart-point {
    fill: var(--accent);
    stroke: var(--surface);
    stroke-width: 2.5;
    transition: r 0.15s;
  }
  .chart-hit-area {
    fill: transparent;
    stroke: none;
    pointer-events: all;
  }
  a:hover .chart-point,
  a:focus-visible .chart-point {
    r: 7px;
  }
  a:focus {
    outline: none;
  }
  .chart-point.year-point {
    fill: var(--accent-text);
  }
  .chart-point.gold-point {
    fill: var(--medal-gold);
  }
  .chart-point.silver-point {
    fill: var(--medal-silver);
  }
  .chart-point.bronze-point {
    fill: var(--medal-bronze);
  }
  .chart-tooltip {
    pointer-events: none;
    filter: drop-shadow(0 4px 8px #17251a24);
  }
  .chart-tooltip rect {
    fill: var(--text);
  }
  .chart-tooltip text {
    fill: var(--page);
  }
  .chart-tooltip-time {
    font-size: 15px;
    font-weight: 600;
  }
  .chart-tooltip-date {
    opacity: 0.75;
    font-size: 12px;
  }
</style>
