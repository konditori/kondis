<script lang="ts">
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { t } from "#lib/i18n.ts";
  type ProfilePoint = {
    distance: number;
    time: number;
    altitude: number;
    heartRate: number | null;
    power?: number | null;
  };
  type Selection = { startTime: number; endTime: number; label: string } | null;

  let {
    points,
    selection = null,
    pointTime = null,
    onPointHover,
    showSpeed = false,
  }: {
    points: ProfilePoint[];
    selection?: Selection;
    pointTime?: number | null;
    onPointHover?: (point: ProfilePoint | null) => void;
    // Riders read speed where runners read pace.
    showSpeed?: boolean;
  } = $props();

  const width = 820;
  const height = 250;
  const validPoints = $derived(
    points.filter(
      (point) =>
        Number.isFinite(point.distance) && Number.isFinite(point.altitude),
    ),
  );
  const hasPower = $derived(validPoints.some((point) => point.power != null));
  // Power gets its own axis on the right, so the chart gives it room there.
  const padding = $derived({
    top: 22,
    right: hasPower ? 50 : 18,
    bottom: 30,
    left: 46,
  });
  const chartWidth = $derived(width - padding.left - padding.right);
  const chartHeight = $derived(height - padding.top - padding.bottom);
  const POWER_STEP = 100;
  const maxPower = $derived(
    Math.max(
      POWER_STEP,
      Math.ceil(
        Math.max(0, ...validPoints.map((point) => point.power ?? 0)) /
          POWER_STEP,
      ) * POWER_STEP,
    ),
  );
  const powerY = (power: number) =>
    padding.top + (1 - power / maxPower) * chartHeight;
  const powerTicks = $derived([0, maxPower / 2, maxPower]);
  // A gap in the power samples breaks the line rather than bridging it.
  const powerPath = $derived(
    validPoints
      .map((point, index) =>
        point.power == null
          ? ""
          : `${index === 0 || validPoints[index - 1]!.power == null ? "M" : "L"} ${x(point.distance)} ${powerY(point.power)}`,
      )
      .filter(Boolean)
      .join(" "),
  );
  const minDistance = $derived(validPoints.at(0)?.distance ?? 0);
  const maxDistance = $derived(validPoints.at(-1)?.distance ?? 1);
  const rawMinAltitude = $derived(
    validPoints.length === 0
      ? 0
      : Math.min(...validPoints.map((point) => point.altitude)),
  );
  const rawMaxAltitude = $derived(
    validPoints.length === 0
      ? 1
      : Math.max(...validPoints.map((point) => point.altitude)),
  );
  const altitudePadding = $derived(
    Math.max((rawMaxAltitude - rawMinAltitude) * 0.12, 4),
  );
  const minAltitude = $derived(rawMinAltitude - altitudePadding);
  const maxAltitude = $derived(rawMaxAltitude + altitudePadding);
  const x = (distance: number) =>
    padding.left +
    ((distance - minDistance) / Math.max(maxDistance - minDistance, 1)) *
      chartWidth;
  const y = (altitude: number) =>
    padding.top +
    ((maxAltitude - altitude) / Math.max(maxAltitude - minAltitude, 1)) *
      chartHeight;
  const profilePath = $derived(
    validPoints
      .map(
        (point, index) =>
          `${index === 0 ? "M" : "L"} ${x(point.distance)} ${y(point.altitude)}`,
      )
      .join(" "),
  );
  const areaPath = $derived(
    validPoints.length === 0
      ? ""
      : `${profilePath} L ${x(validPoints.at(-1)!.distance)} ${padding.top + chartHeight} L ${x(validPoints[0]!.distance)} ${padding.top + chartHeight} Z`,
  );
  const selectedPoints = $derived(
    selection
      ? validPoints.filter(
          (point) =>
            point.time >= selection.startTime &&
            point.time <= selection.endTime,
        )
      : [],
  );
  const selectionStart = $derived(selectedPoints.at(0));
  const selectionEnd = $derived(selectedPoints.at(-1));
  const ticks = $derived(
    [0, 0.5, 1].map((ratio) =>
      Math.round(minAltitude + (maxAltitude - minAltitude) * ratio),
    ),
  );
  const kilometerLines = $derived(
    Array.from({ length: Math.floor(maxDistance / 1000) }, (_, index) => ({
      kilometer: index + 1,
      distance: (index + 1) * 1000,
    })),
  );
  let hoveredPoint = $state<ProfilePoint | null>(null);
  let cursorX = $state<number | null>(null);
  const externalPoint = $derived(
    pointTime == null
      ? null
      : validPoints.reduce((closest, point) =>
          Math.abs(point.time - pointTime) < Math.abs(closest.time - pointTime)
            ? point
            : closest,
        ),
  );
  const displayedPoint = $derived(externalPoint ?? hoveredPoint);
  const hoveredX = $derived(
    cursorX ?? (displayedPoint ? x(displayedPoint.distance) : 0),
  );
  const hoveredY = $derived(displayedPoint ? y(displayedPoint.altitude) : 0);
  const previousPoint = $derived(
    displayedPoint && validPoints.length > 1
      ? validPoints[Math.max(validPoints.indexOf(displayedPoint) - 1, 0)]
      : null,
  );
  const pointPace = $derived(
    displayedPoint &&
      previousPoint &&
      displayedPoint.distance > previousPoint.distance &&
      displayedPoint.time > previousPoint.time
      ? (displayedPoint.time - previousPoint.time) /
          ((displayedPoint.distance - previousPoint.distance) / 1000)
      : null,
  );
  const speedText = (secondsPerKilometre: number | null) =>
    secondsPerKilometre == null ||
    !Number.isFinite(secondsPerKilometre) ||
    secondsPerKilometre <= 0
      ? "—"
      : `${(3600 / secondsPerKilometre).toFixed(1)} km/h`;
  const paceText = (seconds: number | null) => {
    if (seconds == null || !Number.isFinite(seconds)) return "—";
    return `${Math.floor(seconds / 60)}:${Math.round(seconds % 60)
      .toString()
      .padStart(2, "0")} /km`;
  };

  const tooltipRows = $derived(
    displayedPoint
      ? [
          {
            label: t("dist_label"),
            value: `${(displayedPoint.distance / 1000).toFixed(2)} km`,
          },
          {
            label: t("elev_label"),
            value: `${Math.round(displayedPoint.altitude)} m`,
          },
          showSpeed
            ? { label: t("speed_label"), value: speedText(pointPace) }
            : { label: t("pace_label"), value: paceText(pointPace) },
          ...(displayedPoint.heartRate == null
            ? []
            : [
                {
                  label: t("heart_rate_short_label"),
                  value: `${displayedPoint.heartRate} bpm`,
                },
              ]),
          ...(displayedPoint.power == null
            ? []
            : [
                {
                  label: t("power_label"),
                  value: `${displayedPoint.power} W`,
                },
              ]),
        ]
      : [],
  );
  const tooltipHeight = $derived(tooltipRows.length * 18 + 19);
  const tooltipX = $derived(
    hoveredX + 170 > width - padding.right
      ? Math.max(hoveredX - 170 - 12, padding.left + 8)
      : Math.min(hoveredX + 12, width - 170),
  );
  const tooltipY = $derived(
    Math.max(hoveredY - tooltipHeight - 11, padding.top + 8),
  );
  function handleGraphMove(event: PointerEvent) {
    const svg = event.currentTarget as SVGSVGElement;
    const bounds = svg.getBoundingClientRect();
    const graphX = ((event.clientX - bounds.left) / bounds.width) * width;
    cursorX = Math.min(Math.max(graphX, padding.left), width - padding.right);
    const targetDistance =
      minDistance +
      ((graphX - padding.left) / chartWidth) * (maxDistance - minDistance);
    const nearest = validPoints.reduce((closest, point) =>
      Math.abs(point.distance - targetDistance) <
      Math.abs(closest.distance - targetDistance)
        ? point
        : closest,
    );
    if (hoveredPoint?.time === nearest.time) return;
    hoveredPoint = nearest;
    onPointHover?.(nearest);
  }

  function clearGraphHover() {
    hoveredPoint = null;
    cursorX = null;
    onPointHover?.(null);
  }
</script>

<LayerCard
  as="section"
  class="activity-profile min-w-0 px-3 pt-4 pb-2 sm:px-5"
  aria-label={t("elevation_profile")}
>
  {#if validPoints.length > 1}
    {#if hasPower}
      <div
        class="flex flex-wrap gap-x-4 gap-y-1 px-1 pb-1 text-base text-kumo-subtle"
      >
        <span class="inline-flex items-center gap-1.5"
          ><i class="h-2.5 w-4 rounded-xs bg-(--chart-route)/50"></i>{t(
            "profile_legend_elevation",
          )}</span
        >
        <span class="inline-flex items-center gap-1.5"
          ><i class="w-4 border-t-2 border-(--chart-power)"></i>{t(
            "power",
          )}</span
        >
      </div>
    {/if}
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={hasPower
        ? t("elevation_and_power_by_distance")
        : t("elevation_by_distance")}
      onpointermove={handleGraphMove}
      onpointerleave={clearGraphHover}
    >
      <defs>
        <linearGradient id="profile-fill" x1="0" x2="0" y1="0" y2="1">
          <stop
            offset="0"
            stop-color="var(--chart-route)"
            stop-opacity="0.48"
          />
          <stop
            offset="1"
            stop-color="var(--surface-muted)"
            stop-opacity="0.1"
          />
        </linearGradient>
      </defs>
      {#each ticks as tick}
        <line
          class="profile-grid"
          x1={padding.left}
          x2={width - padding.right}
          y1={y(tick)}
          y2={y(tick)}
        />
        <text
          class="profile-axis"
          x={padding.left - 9}
          y={y(tick) + 4}
          text-anchor="end">{tick} m</text
        >
      {/each}
      {#each kilometerLines as line}
        <line
          class="profile-kilometer-grid"
          x1={x(line.distance)}
          x2={x(line.distance)}
          y1={padding.top}
          y2={padding.top + chartHeight}
        />
        <text
          class="profile-kilometer-label"
          x={x(line.distance)}
          y={height - 8}
          text-anchor="middle">{line.kilometer}</text
        >
      {/each}
      {#if selectionStart && selectionEnd}
        <rect
          class="profile-selection"
          x={x(selectionStart.distance)}
          y={padding.top}
          width={Math.max(
            x(selectionEnd.distance) - x(selectionStart.distance),
            3,
          )}
          height={chartHeight}
        />
      {/if}
      <path class="profile-area" d={areaPath} />
      <path class="profile-line" d={profilePath} />
      {#if hasPower}
        <path class="profile-power-line" d={powerPath} />
        {#each powerTicks as tick}
          <text
            class="profile-axis"
            x={width - padding.right + 9}
            y={powerY(tick) + 4}
            text-anchor="start">{tick} W</text
          >
        {/each}
      {/if}
      {#if selectionStart && selectionEnd}
        <path
          class="profile-selected-line"
          d={selectedPoints
            .map(
              (point, index) =>
                `${index === 0 ? "M" : "L"} ${x(point.distance)} ${y(point.altitude)}`,
            )
            .join(" ")}
        />
      {/if}
      {#if displayedPoint}
        <line
          class="profile-hover-line"
          x1={hoveredX}
          x2={hoveredX}
          y1={padding.top}
          y2={padding.top + chartHeight}
        />
        <circle class="profile-hover-point" cx={hoveredX} cy={hoveredY} r="5" />
        <g
          class="profile-tooltip"
          transform={`translate(${tooltipX} ${tooltipY})`}
        >
          <rect width="158" height={tooltipHeight} rx="3" />
          {#each tooltipRows as row, index}
            <text x="10" y={19 + index * 18}
              ><tspan class="profile-tooltip-label">{row.label}</tspan><tspan
                class="profile-tooltip-value"
                dx="4">{row.value}</tspan
              ></text
            >
          {/each}
        </g>
      {/if}
      <line
        class="profile-axis-line"
        x1={padding.left}
        x2={width - padding.right}
        y1={padding.top + chartHeight}
        y2={padding.top + chartHeight}
      />
      <text class="profile-distance-label" x={padding.left} y={height - 8}
        >0 km</text
      >
    </svg>
  {:else}
    <div
      class="grid min-h-64 place-items-center text-center text-base text-kumo-subtle"
    >
      No elevation samples available for this activity.
    </div>
  {/if}
</LayerCard>

<style>
  svg {
    width: 100%;
    height: auto;
    overflow: visible;
  }
  text {
    font-family: var(--font-sans);
    font-variant-numeric: tabular-nums;
  }
  .profile-grid,
  .profile-kilometer-grid {
    stroke: var(--border);
    stroke-dasharray: 3 5;
  }
  .profile-axis,
  .profile-distance-label,
  .profile-kilometer-label {
    fill: var(--text-muted);
    font-size: 11px;
  }
  .profile-axis-line {
    stroke: var(--border);
  }
  .profile-area {
    fill: url(#profile-fill);
  }
  .profile-line {
    fill: none;
    stroke: var(--accent-text);
    stroke-width: 2.4;
    stroke-linejoin: round;
  }
  .profile-power-line {
    fill: none;
    stroke: var(--chart-power);
    stroke-width: 1.4;
    stroke-linejoin: round;
    opacity: 0.85;
  }
  .profile-selection {
    fill: var(--accent);
    fill-opacity: 0.14;
  }
  .profile-selected-line {
    fill: none;
    stroke: var(--accent);
    stroke-width: 3.5;
    stroke-linejoin: round;
  }
  .profile-hover-line {
    stroke: var(--chart-heart);
    stroke-width: 1.5;
    stroke-dasharray: 4 4;
  }
  .profile-hover-point {
    fill: var(--chart-heart);
    stroke: var(--surface);
    stroke-width: 2.5;
  }
  .profile-tooltip rect {
    fill: var(--surface);
    stroke: var(--border);
  }
  .profile-tooltip text {
    font-size: 12px;
  }
  .profile-tooltip-label {
    fill: var(--text-muted);
  }
  .profile-tooltip-value {
    fill: var(--text);
    font-weight: 600;
  }
</style>
