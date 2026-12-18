<script lang="ts">
  import { untrack } from "svelte";
  import { cubicInOut } from "svelte/easing";
  import { prefersReducedMotion, Tween } from "svelte/motion";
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
  const motionMs = 500;
  let hoveredIndex = $state<number | null>(null);

  type Placed = { x: number; logValue: number; effort: ChartEffort };
  /** Where the chart is heading: the value range and its ticks on the log scale, and each effort's place. */
  type Frame = {
    efforts: ChartEffort[];
    domain: [number, number];
    ticks: number[];
    points: Map<string, Placed>;
  };

  const keyOf = (effort: ChartEffort) =>
    `${effort.activityId}|${effort.startedAt}`;
  const lerp = (from: number, to: number, t: number) => from + (to - from) * t;
  const sameTick = (a: number, b: number) => Math.abs(a - b) < 1e-9;

  function frameOf(list: ChartEffort[]): Frame {
    const dates = list.map((effort) => new Date(effort.startedAt).getTime());
    const logs = list.map((effort) => Math.log(effort.value));
    const minDate = Math.min(...dates);
    const maxDate = Math.max(...dates);
    const low = Math.min(...logs);
    const high = Math.max(...logs);
    const margin = Math.max((high - low) * 0.12, 0.04);
    const domain: [number, number] = [low - margin, high + margin];
    const xOf = (date: number) =>
      minDate === maxDate
        ? width / 2
        : padding.left +
          ((date - minDate) / (maxDate - minDate)) *
            (width - padding.left - padding.right);
    return {
      efforts: list,
      domain,
      ticks: [domain[0], (domain[0] + domain[1]) / 2, domain[1]],
      points: new Map(
        list.map((effort, index) => [
          keyOf(effort),
          { x: xOf(dates[index]), logValue: logs[index], effort },
        ]),
      ),
    };
  }

  /* When the efforts change, as when a lift's chart switches between weight and estimated max, the scale
     glides from what is on screen to the new range: points travel to their new values, gridlines slide to
     where their values sit on the new scale, and anything without a counterpart fades. */
  const target = $derived(frameOf(efforts));
  let to = $state.raw<Frame | null>(null);
  let from = $state.raw<Frame | null>(null);
  const progress = new Tween(1, { easing: cubicInOut });
  const goal = $derived(to ?? target);
  const t = $derived(from ? progress.current : 1);
  const domain = $derived(
    from
      ? ([
          lerp(from.domain[0], goal.domain[0], t),
          lerp(from.domain[1], goal.domain[1], t),
        ] as const)
      : goal.domain,
  );

  function y(logValue: number): number {
    const ratio = (logValue - domain[0]) / (domain[1] - domain[0]);
    return (
      padding.top +
      (higherIsBetter ? 1 - ratio : ratio) *
        (height - padding.top - padding.bottom)
    );
  }

  const placed = $derived(
    goal.efforts.map((effort) => {
      const end = goal.points.get(keyOf(effort))!;
      const start = from?.points.get(keyOf(effort));
      return start
        ? {
            x: lerp(start.x, end.x, t),
            logValue: lerp(start.logValue, end.logValue, t),
            opacity: 1,
          }
        : { x: end.x, logValue: end.logValue, opacity: from ? t : 1 };
    }),
  );
  const leaving = $derived(
    from && t < 1
      ? [...from.points]
          .filter(([key]) => !goal.points.has(key))
          .map(([, point]) => point)
      : [],
  );
  const ticks = $derived([
    ...goal.ticks.map((value) => ({
      value,
      opacity: !from || from.ticks.some((old) => sameTick(old, value)) ? 1 : t,
    })),
    ...(from && t < 1
      ? from.ticks
          .filter((old) => !goal.ticks.some((value) => sameTick(old, value)))
          .map((value) => ({ value, opacity: 1 - t }))
      : []),
  ]);

  $effect.pre(() => {
    const next = target;
    untrack(() => {
      if (!to || prefersReducedMotion.current) {
        to = next;
        from = null;
        return;
      }
      if (next === to) return;
      /* Start from what is on screen, so a switch made mid-glide carries on from there. */
      from = {
        efforts: goal.efforts,
        domain: [domain[0], domain[1]],
        ticks: t < 0.5 && from ? from.ticks : goal.ticks,
        points: new Map(
          goal.efforts.map((effort, index) => [
            keyOf(effort),
            { ...placed[index], effort },
          ]),
        ),
      };
      to = next;
      hoveredIndex = null;
      progress.set(0, { duration: 0 });
      progress.set(1, { duration: motionMs });
    });
  });

  /* A gridline sliding past the edge of the plot fades out over a short distance rather than overlapping
     the year labels. */
  function edgeFade(position: number): number {
    const outside = Math.max(
      padding.top - position,
      position - (height - padding.bottom),
      0,
    );
    return Math.max(1 - outside / 16, 0);
  }

  function tooltipX(index: number): number {
    return Math.min(
      Math.max(placed[index].x - tooltipWidth / 2, padding.left),
      width - padding.right - tooltipWidth,
    );
  }

  function tooltipY(index: number): number {
    const point = y(placed[index].logValue);
    const above = point - tooltipHeight - 12;
    return above >= 4 ? above : point + 12;
  }

  const points = $derived(
    placed.map((point) => `${point.x},${y(point.logValue)}`).join(" "),
  );
  const radius = (effort: ChartEffort) =>
    effort.overallRank <= 3 ? 6 : effort.yearRank === 1 ? 5 : 4;
  const rankClass = (effort: ChartEffort) =>
    effort.overallRank === 1
      ? "gold-point"
      : effort.overallRank === 2
        ? "silver-point"
        : effort.overallRank === 3
          ? "bronze-point"
          : effort.yearRank === 1
            ? "year-point"
            : "";
  const firstYear = $derived(
    new Date(
      Math.min(...goal.efforts.map((e) => Date.parse(e.startedAt))),
    ).getFullYear(),
  );
  const lastYear = $derived(
    new Date(
      Math.max(...goal.efforts.map((e) => Date.parse(e.startedAt))),
    ).getFullYear(),
  );
</script>

<div class="overflow-x-auto">
  <svg
    class="effort-chart"
    viewBox={`0 0 ${width} ${height}`}
    role="img"
    aria-label={`${label} best efforts over time`}
  >
    {#each ticks as tick}
      <g opacity={tick.opacity * edgeFade(y(tick.value))}>
        <line
          x1={padding.left}
          x2={width - padding.right}
          y1={y(tick.value)}
          y2={y(tick.value)}
          class="chart-grid"
        />
        <text
          x={padding.left - 11}
          y={y(tick.value) + 4}
          text-anchor="end"
          class="chart-label"
          >{(formatTick ?? format)(Math.exp(tick.value))}</text
        >
      </g>
    {/each}
    {#if goal.efforts.length > 1}
      <polyline {points} class="chart-line" />
    {/if}
    {#each leaving as point}
      <circle
        class={["chart-point", rankClass(point.effort)]}
        cx={point.x}
        cy={y(point.logValue)}
        r={radius(point.effort)}
        opacity={1 - t}
      />
    {/each}
    {#each goal.efforts as effort, index}
      <a
        href={effort.activityId
          ? `/activities/${effort.activityId}`
          : undefined}
        aria-label={`${format(effort.value)} on ${new Date(effort.startedAt).toLocaleDateString()}`}
        style:opacity={placed[index].opacity}
        onmouseenter={() => (hoveredIndex = index)}
        onmouseleave={() => (hoveredIndex = null)}
        onfocus={() => (hoveredIndex = index)}
        onblur={() => (hoveredIndex = null)}
      >
        <circle
          class="chart-hit-area"
          cx={placed[index].x}
          cy={y(placed[index].logValue)}
          r="12"
        />
        <circle
          class={["chart-point", rankClass(effort)]}
          cx={placed[index].x}
          cy={y(placed[index].logValue)}
          r={radius(effort)}
        />
      </a>
    {/each}
    {#if hoveredIndex !== null}
      {@const effort = goal.efforts[hoveredIndex]}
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
