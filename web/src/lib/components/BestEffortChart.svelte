<script lang="ts" module>
  /** One effort or workout on the chart. `key` names its row in the history list, as data-chart-key. */
  export type ChartEffort = {
    key: string;
    startedAt: string;
    value: number;
    overallRank: number;
    yearRank: number;
    href: string | null;
    name: string;
    /** A second figure beside the value, such as the pace of a run. */
    detail?: string;
  };
</script>

<script lang="ts">
  import { Medal } from "@lucide/svelte";
  import { untrack } from "svelte";
  import { cubicInOut } from "svelte/easing";
  import { prefersReducedMotion, Tween } from "svelte/motion";
  import { goto } from "$app/navigation";
  import { LayerCard } from "kumo-svelte/components/layer-card";
  import { t } from "#lib/i18n.ts";
  import {
    centredOffset,
    chartPosition,
    columnAt,
    columnWidth,
    columnX,
    dotKind,
    drawnRange,
    DURATION_STEPS,
    labelledYears,
    linePath,
    listPosition,
    listTarget,
    newestInView,
    niceTicks,
    offsetFor,
    PLOT_INSET,
    POINTER_COLUMN,
    reachedFrom,
    rowsAround,
    startsYear,
    TOUCH_COLUMN,
    trend,
    valueY,
    visibleRange,
    yearLabels,
  } from "#lib/progress-chart.ts";

  /* Progress as one column per effort, oldest on the left, as on the phones: every effort gets the same room
     however far apart they fell, and a long history scrolls sideways under a fixed value axis, opening on the
     latest, or on `opensOn` read and in the middle of the view. Better is always up. Pointing at a column reads it above the chart and clicking keeps it there;
     the arrow keys move between columns. Given the history list under it, the chart pins over the list while
     it scrolls, and the two follow each other. The arithmetic is in progress-chart.ts. */
  let {
    efforts,
    label,
    higherIsBetter,
    durations = false,
    tickScale = 1,
    formatValue,
    formatTick = formatValue,
    history,
    onrowneeded,
    opensOn,
  }: {
    efforts: ChartEffort[];
    /** What the chart shows, for screen readers. */
    label: string;
    higherIsBetter: boolean;
    /** Values are times in seconds, so the axis steps by whole minutes and seconds. */
    durations?: boolean;
    /** The size of one display unit in values, so the axis steps by whole kilometres, miles or pounds. */
    tickScale?: number;
    formatValue: (value: number) => string;
    formatTick?: (value: number) => string;
    /** The history list, whose rows carry data-chart-key. The chart then pins over it and keeps in step.
        Null until the list is laid out; left out, the chart stands alone with every dot filled. */
    history?: HTMLElement | null;
    /** Asks the page to show the history row of `key`, when the chart leads the list past the rows shown. */
    onrowneeded?: (key: string) => void;
    /** The key of the effort to open on, read above the chart and scrolled into the middle of it, instead of
        the latest. */
    opensOn?: string;
  } = $props();

  const yearRow = 22;
  const motionMs = 500;
  const dot = 3.5;

  let root = $state<HTMLElement>();
  let scroller = $state<HTMLElement>();
  let viewport = $state(0);
  let scrollLeft = $state(0);
  let coarse = $state(false);
  let ready = $state(false);
  let hovered = $state<number | null>(null);
  let selectedKey = $state<string | null>(untrack(() => opensOn ?? null));
  /** The chart's place in efforts, from its own scroll or the list's; null until either moves. */
  let kept = $state<number | null>(null);
  let focused = $state(false);
  let dragging = $state(false);
  /** The oldest effort the history list has reached: it and every newer one are filled. None until the
      list is measured. */
  let reached = $state(Number.POSITIVE_INFINITY);

  const sorted = $derived(
    efforts.toSorted(
      (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt),
    ),
  );
  const count = $derived(sorted.length);
  const column = $derived(
    columnWidth(count, viewport, coarse ? TOUCH_COLUMN : POINTER_COLUMN),
  );
  const plotWidth = $derived(column * count);
  const plotHeight = $derived(viewport >= 520 ? 200 : 168);
  const years = $derived(
    sorted.map((effort) => new Date(effort.startedAt).getFullYear()),
  );
  const indexOf = $derived(
    new Map(sorted.map((effort, index) => [effort.key, index])),
  );
  const position = $derived(chartPosition(scrollLeft, viewport, column));
  const [firstInView, lastInView] = $derived(
    visibleRange(scrollLeft, viewport, column, count),
  );
  /* Only the columns in view and around it are drawn: a long history has thousands. */
  const [drawnFrom, drawnTo] = $derived(
    drawnRange(scrollLeft, viewport, column, count),
  );
  const selected = $derived(
    selectedKey === null ? null : (indexOf.get(selectedKey) ?? null),
  );
  /* The effort read above the chart: the one pointed at, else the one clicked while it is in view, else the
     one at the chart's place in efforts, whose history row sits under the chart. That is the newest in view,
     unless the chart has run out of room to scroll to the list's place. */
  const current = $derived(
    hovered ??
      (selected !== null && selected >= firstInView && selected <= lastInView
        ? selected
        : Math.min(
            Math.max(
              newestInView(kept ?? position ?? count - 1, count),
              firstInView,
            ),
            lastInView,
          )),
  );

  /* The year labels need their width. A canvas measures it in the chart's own font. */
  let measureContext: CanvasRenderingContext2D | null = null;
  const widths = new Map<number, number>();
  function yearWidth(year: number) {
    const known = widths.get(year);
    if (known !== undefined) return known;
    if (!measureContext && scroller) {
      measureContext = document.createElement("canvas").getContext("2d");
      if (measureContext)
        measureContext.font = `12px ${getComputedStyle(scroller).fontFamily}`;
    }
    const width = measureContext?.measureText(String(year)).width ?? 30;
    widths.set(year, width);
    return width;
  }
  const labelled = $derived(
    ready ? labelledYears(years, column, yearWidth) : new Set<number>(),
  );
  const labels = $derived(
    ready
      ? yearLabels(years, scrollLeft, viewport, column, yearWidth, labelled)
      : [],
  );

  /** Where the chart is heading: its ticks and each effort's value by key. */
  type Frame = { ticks: number[]; values: Map<string, number> };
  const lerp = (from: number, to: number, at: number) =>
    from + (to - from) * at;

  function frameOf(list: ChartEffort[]): Frame {
    const values = list.map(({ value }) => value);
    return {
      ticks: niceTicks(
        Math.min(...values) / tickScale,
        Math.max(...values) / tickScale,
        durations ? DURATION_STEPS : undefined,
      ).map((tick) => tick * tickScale),
      values: new Map(list.map((effort) => [effort.key, effort.value])),
    };
  }

  /* When the efforts change, as when a lift's chart switches between weight and estimated max, the scale
     glides from what is on screen to the new one: dots travel to their new values, gridlines slide to where
     their values sit on the new scale, and anything new fades in. */
  const target = $derived(frameOf(sorted));
  let to = $state.raw<Frame | null>(null);
  let from = $state.raw<Frame | null>(null);
  const progress = new Tween(1, { easing: cubicInOut });
  const goal = $derived(to ?? target);
  const glide = $derived(from ? progress.current : 1);
  const span = $derived.by((): [number, number] => {
    const low = goal.ticks[0];
    const high = goal.ticks.at(-1) ?? low;
    return from
      ? [
          lerp(from.ticks[0], low, glide),
          lerp(from.ticks.at(-1) ?? from.ticks[0], high, glide),
        ]
      : [low, high];
  });
  const values = $derived(
    sorted.map((effort) => {
      const end = goal.values.get(effort.key) ?? effort.value;
      const start = from?.values.get(effort.key);
      return start === undefined ? end : lerp(start, end, glide);
    }),
  );
  const fades = $derived(
    sorted.map((effort) => (from && !from.values.has(effort.key) ? glide : 1)),
  );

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
        ticks: [span[0], span[1]],
        values: new Map(
          sorted.map((effort, index) => [effort.key, values[index]]),
        ),
      };
      to = next;
      progress.set(0, { duration: 0 });
      progress.set(1, { duration: motionMs });
    });
  });

  const top = PLOT_INSET;
  const bottom = $derived(plotHeight - PLOT_INSET);
  const y = (value: number) => valueY(value, span, higherIsBetter, top, bottom);
  const x = (index: number) => columnX(index, column);
  const ticks = $derived([
    ...goal.ticks.map((value) => ({
      value,
      opacity:
        !from || from.ticks.some((old) => Math.abs(old - value) < 1e-6)
          ? 1
          : glide,
    })),
  ]);
  const smoothed = $derived(trend(values));
  const path = $derived(
    linePath(
      values.map((value, index) => [x(index), y(smoothed?.[index] ?? value)]),
      smoothed !== null,
    ),
  );

  /* Dots in drawing order: plain ones first, so the medals sit on top, and the all-time best last. */
  const order = $derived(
    sorted
      .map((effort, index) => ({
        index,
        look: dotKind(effort.overallRank, effort.yearRank),
      }))
      .toSorted((a, b) => weight(a.look.kind) - weight(b.look.kind)),
  );
  const drawnDots = $derived(
    order.filter(({ index }) => index >= drawnFrom && index < drawnTo),
  );
  function weight(kind: string) {
    return kind === "plain"
      ? 0
      : kind === "year"
        ? 1
        : kind === "podium"
          ? 2
          : 3;
  }
  function radius(kind: string) {
    return kind === "best"
      ? dot * 2.1
      : kind === "podium"
        ? dot * 1.7
        : kind === "year"
          ? dot * 1.1
          : dot;
  }
  function medalColour(rank: number) {
    return rank === 1
      ? "var(--medal-gold)"
      : rank === 2
        ? "var(--medal-silver)"
        : "var(--medal-bronze)";
  }
  function colour(look: ReturnType<typeof dotKind>) {
    return look.kind === "best"
      ? "var(--medal-gold)"
      : look.kind === "plain"
        ? "var(--text-muted)"
        : medalColour(look.rank);
  }

  // Kept, because making a formatter costs far more than using one and three dates change as it scrolls.
  const dates = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const shortDate = (value: string) => dates.format(new Date(value));

  /* Opening and resizing: the chart keeps its place in efforts, and opens on the latest, or with the effort
     it opens on in the middle until either it or the list is moved. */
  $effect(() => {
    const element = scroller;
    if (!element || viewport <= 0 || count === 0) return;
    void column;
    untrack(() => {
      const opening =
        kept === null && opensOn !== undefined ? indexOf.get(opensOn) : null;
      element.scrollLeft =
        opening == null
          ? offsetFor(kept ?? count - 1, viewport, column, count)
          : centredOffset(opening, viewport, column, count);
      ownLeft = element.scrollLeft;
      scrollLeft = element.scrollLeft;
      ready = true;
      schedule();
    });
  });

  $effect(() => {
    const query = matchMedia("(pointer: coarse)");
    coarse = query.matches;
    const change = () => (coarse = query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  });

  /* Keeping the chart and the list in step. Whoever the person moved last leads and the other follows. A
     scroll that lands where this code put it is its own echo, so it never takes the lead. */
  let leader: "chart" | "list" | null = null;
  let ownLeft = Number.NaN;
  let ownTop = Number.NaN;
  let frame = 0;

  function schedule() {
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        follow();
      });
  }

  /** The history's rows with their chart indexes, kept until the efforts or the rows change. */
  let listRows: { index: number; element: HTMLElement }[] | null = null;
  function findRows(list: HTMLElement) {
    const indexes = indexOf;
    return [...list.querySelectorAll<HTMLElement>("[data-chart-key]")].flatMap(
      (element) => {
        const index = indexes.get(element.dataset.chartKey ?? "");
        return index === undefined ? [] : [{ index, element }];
      },
    );
  }

  /** The tops of the history rows around the `edges`, and of those of the efforts around `position`. */
  function rowTops(
    list: HTMLElement,
    edges: number[],
    position: number | null,
  ) {
    const rows = (listRows ??= findRows(list));
    const topOf = (row: number) =>
      rows[row].element.getBoundingClientRect().top;
    const measured = rowsAround(rows.length, edges, topOf);
    if (position !== null) {
      const k = Math.floor(position);
      rows.forEach(({ index }, row) => {
        if (index === k || index === k + 1) measured.add(row);
      });
    }
    return new Map([...measured].map((row) => [rows[row].index, topOf(row)]));
  }

  function follow() {
    const element = scroller;
    if (!element || !root || viewport <= 0) return;
    if (history === undefined) reached = 0;
    if (!history) return;
    const floor = root.getBoundingClientRect().bottom;
    const place =
      leader === "chart"
        ? chartPosition(element.scrollLeft, viewport, column)
        : null;
    const tops = rowTops(history, [floor, innerHeight], place);
    reached = reachedFrom(tops, innerHeight, count);
    // A short window leaves the chart in the page instead of pinning it, and then there is nothing to keep
    // in step.
    if (getComputedStyle(root).position !== "sticky") return;
    const atList = listPosition(tops, floor);
    if (leader === "chart") {
      kept = place;
      if (kept === null || atList === null || Math.abs(atList - kept) < 1e-3)
        return;
      const aim = listTarget(kept, tops);
      if (aim === null) {
        const row = sorted[Math.floor(kept)];
        if (row) onrowneeded?.(row.key);
        return;
      }
      if (Math.abs(aim - floor) <= 0.5) return;
      scrollTo({ top: scrollY + aim - floor, behavior: "instant" });
      ownTop = scrollY;
    } else if (leader === "list" && atList !== null) {
      // Until the list reaches the chart, the chart stays where it opened. Then the list leads, and the
      // effort it opened on is no longer kept in the readout.
      if (kept === null) {
        if (![...tops.values()].some((top) => top <= floor)) return;
        if (selectedKey === opensOn) selectedKey = null;
      }
      kept = atList;
      const offset = offsetFor(atList, viewport, column, count);
      if (Math.abs(offset - element.scrollLeft) <= 0.5) return;
      element.scrollLeft = offset;
      ownLeft = element.scrollLeft;
      scrollLeft = element.scrollLeft;
    }
  }

  $effect(() => {
    const list = history;
    void sorted;
    const onScroll = () => {
      if (!(Math.abs(scrollY - ownTop) <= 1)) leader = "list";
      schedule();
    };
    addEventListener("scroll", onScroll, { passive: true });
    addEventListener("resize", schedule);
    const resized = new ResizeObserver(schedule);
    if (list) resized.observe(list);
    listRows = null;
    const changed = new MutationObserver(() => (listRows = null));
    if (list) changed.observe(list, { childList: true, subtree: true });
    schedule();
    return () => {
      removeEventListener("scroll", onScroll);
      removeEventListener("resize", schedule);
      resized.disconnect();
      changed.disconnect();
      cancelAnimationFrame(frame);
      frame = 0;
    };
  });

  function onScrollChart() {
    if (!scroller) return;
    if (!(Math.abs(scroller.scrollLeft - ownLeft) <= 1)) {
      leader = "chart";
      kept = chartPosition(scroller.scrollLeft, viewport, column);
    }
    scrollLeft = scroller.scrollLeft;
    schedule();
  }

  /* A mouse drags the efforts sideways; a trackpad, shift and the wheel, and touch scroll them natively. A
     click that did not drag keeps a column in the readout. */
  let dragFrom: { x: number; left: number } | null = null;
  let dragged = false;

  function indexAt(clientX: number) {
    if (!scroller) return 0;
    const left = scroller.getBoundingClientRect().left;
    return columnAt(clientX - left + scroller.scrollLeft, column, count);
  }

  function onPointerDown(event: PointerEvent) {
    if (event.pointerType !== "mouse" || event.button !== 0 || !scroller)
      return;
    dragFrom = { x: event.clientX, left: scroller.scrollLeft };
    dragged = false;
  }

  function onPointerMove(event: PointerEvent) {
    if (event.pointerType === "touch") return;
    if (dragFrom && scroller && event.buttons === 1) {
      const moved = event.clientX - dragFrom.x;
      if (!dragged && Math.abs(moved) > 4) {
        dragged = true;
        dragging = true;
        scroller.setPointerCapture(event.pointerId);
      }
      if (dragged) {
        leader = "chart";
        scroller.scrollLeft = dragFrom.left - moved;
        return;
      }
    }
    hovered = indexAt(event.clientX);
  }

  function onPointerUp(event: PointerEvent) {
    if (scroller?.hasPointerCapture(event.pointerId))
      scroller.releasePointerCapture(event.pointerId);
    dragFrom = null;
    dragging = false;
  }

  function onClick(event: MouseEvent) {
    if (dragged) {
      dragged = false;
      return;
    }
    selectedKey = sorted[indexAt(event.clientX)]?.key ?? null;
  }

  /** Moves the readout to effort `index` and scrolls just far enough to show its column. */
  function moveTo(index: number) {
    const next = Math.min(Math.max(index, 0), count - 1);
    selectedKey = sorted[next].key;
    hovered = null;
    if (!scroller) return;
    const left = next * column;
    const right = left + column;
    const visible = scroller.scrollLeft;
    if (left < visible) scroller.scrollLeft = left;
    else if (right > visible + viewport) scroller.scrollLeft = right - viewport;
  }

  function onKeydown(event: KeyboardEvent) {
    const page = Math.max(lastInView - firstInView, 1);
    const moves: Record<string, number> = {
      ArrowLeft: current - 1,
      ArrowRight: current + 1,
      PageUp: current - page,
      PageDown: current + page,
      Home: 0,
      End: count - 1,
    };
    if (event.key in moves) {
      event.preventDefault();
      moveTo(moves[event.key]);
    } else if (event.key === "Enter" && sorted[current]?.href) {
      event.preventDefault();
      void goto(sorted[current].href!);
    } else if (event.key === "Escape" && selectedKey !== null) {
      selectedKey = null;
    }
  }

  /* The readout sits over the column it reads, as far as the chart's width allows, so the eye only travels
     up from the pointer. */
  let readoutWidth = $state(0);
  const readoutLeft = $derived(
    Math.min(
      Math.max(x(current) - scrollLeft - readoutWidth / 2, 0),
      Math.max(viewport - readoutWidth, 0),
    ),
  );
  const shown = $derived(sorted[current]);
  const shownYear = $derived(shown ? years[current] : 0);
  const hintId = $props.id();
</script>

{#if count > 1}
  <div
    bind:this={root}
    class={["chart-pin min-w-0", history !== undefined && "pinned"]}
    data-testid="progress-chart"
  >
    <LayerCard class="px-3 pt-3 pb-2 sm:px-5 sm:pt-4">
      <div class="flex gap-2">
        <div
          class="axis relative shrink-0"
          style:height={`${plotHeight}px`}
          style:margin-top="3.75rem"
          aria-hidden="true"
        >
          {#each ticks as tick (tick.value)}
            <span
              class="absolute right-0 -translate-y-1/2 text-xs whitespace-nowrap text-kumo-subtle tabular-nums"
              style:top={`${y(tick.value)}px`}
              style:opacity={tick.opacity}>{formatTick(tick.value)}</span
            >
          {/each}
          <!-- Sizes the axis to its longest label. -->
          <span class="invisible grid h-0 overflow-hidden text-xs tabular-nums">
            {#each ticks as tick (tick.value)}<span
                >{formatTick(tick.value)}</span
              >{/each}
          </span>
        </div>

        <div class="min-w-0 flex-1">
          <div
            class="relative h-15"
            aria-live={focused ? "polite" : "off"}
            aria-atomic="true"
          >
            {#if shown && ready}
              <div
                bind:clientWidth={readoutWidth}
                data-testid="progress-readout"
                class="absolute top-0 grid w-max max-w-full gap-0.5"
                style:left={`${readoutLeft}px`}
              >
                <span class="flex items-baseline gap-2 whitespace-nowrap">
                  <strong
                    class="text-xl leading-tight font-semibold tabular-nums"
                    >{formatValue(shown.value)}</strong
                  >
                  {#if shown.detail}<span
                      class="text-sm text-kumo-subtle tabular-nums"
                      >{shown.detail}</span
                    >{/if}
                  {#if shown.overallRank <= 3}<span
                      class="inline-flex items-center gap-1 self-center rounded-full bg-kumo-tint px-2 py-0.5 text-xs font-medium"
                      style:color={medalColour(shown.overallRank)}
                      ><Medal size={13} aria-hidden="true" />
                      {t("all_time")}</span
                    >{/if}
                  {#if shown.yearRank <= 3}<span
                      class="inline-flex items-center gap-1 self-center rounded-full bg-kumo-tint px-2 py-0.5 text-xs font-medium"
                      style:color={medalColour(shown.yearRank)}
                      ><Medal size={13} aria-hidden="true" /> {shownYear}</span
                    >{/if}
                </span>
                <span class="truncate text-sm text-kumo-subtle"
                  >{shortDate(
                    shown.startedAt,
                  )}{#if shown.name}{" · "}{#if shown.href}<a
                        class="text-kumo-default underline decoration-kumo-line underline-offset-2 hover:decoration-current"
                        href={shown.href}>{shown.name}</a
                      >{:else}{shown.name}{/if}{/if}</span
                >
              </div>
            {/if}
          </div>

          <!-- The focusable plot, read and moved with the arrow keys; its readout is announced. -->
          <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
          <div
            bind:this={scroller}
            bind:clientWidth={viewport}
            class={[
              "plot",
              plotWidth > viewport + 1 && !coarse && "grab",
              dragging && "dragging",
            ]}
            role="group"
            aria-label={label}
            aria-describedby={hintId}
            tabindex="0"
            onscroll={onScrollChart}
            onkeydown={onKeydown}
            onfocus={() => (focused = true)}
            onblur={() => (focused = false)}
            onpointerdown={onPointerDown}
            onpointermove={onPointerMove}
            onpointerup={onPointerUp}
            onpointercancel={onPointerUp}
            onpointerleave={() => (hovered = null)}
            onclick={onClick}
            onwheel={(event) => {
              if (Math.abs(event.deltaX) > 0 || event.shiftKey)
                leader = "chart";
            }}
          >
            <svg
              width={Math.max(plotWidth, viewport)}
              height={plotHeight + yearRow}
              class:ready
              aria-hidden="true"
            >
              {#each ticks as tick (tick.value)}
                <line
                  x1="0"
                  x2={Math.max(plotWidth, viewport)}
                  y1={y(tick.value)}
                  y2={y(tick.value)}
                  class="grid-line"
                  opacity={tick.opacity}
                />
              {/each}
              {#each sorted.slice(drawnFrom, drawnTo) as effort, at (effort.key)}
                {@const index = drawnFrom + at}
                {@const year = startsYear(index, years)}
                <line
                  x1={x(index)}
                  x2={x(index)}
                  y1={top}
                  y2={year ? bottom + yearRow * 0.4 : bottom}
                  class={year ? "year-line" : "column-line"}
                />
              {/each}
              {#if hovered !== null}
                <rect
                  class="hover-band"
                  x={hovered * column}
                  y={top}
                  width={column}
                  height={bottom - top}
                />
              {/if}
              <line
                x1={x(current)}
                x2={x(current)}
                y1={top}
                y2={bottom}
                class="current-line"
              />
              {#each labels as year (year.year)}
                <text
                  x={year.x}
                  y={plotHeight + yearRow - 5}
                  opacity={year.opacity}
                  class="year-label">{year.year}</text
                >
              {/each}
              <path d={path} class="trend" />
              {#each drawnDots as { index, look } (sorted[index].key)}
                {@const r = radius(look.kind)}
                {@const filled = index >= reached}
                <g opacity={fades[index]}>
                  <circle
                    cx={x(index)}
                    cy={y(values[index])}
                    r={r + 2.25}
                    class="halo"
                  />
                  <circle
                    cx={x(index)}
                    cy={y(values[index])}
                    r={filled ? r : r - 0.75}
                    fill={filled ? colour(look) : "var(--surface)"}
                    stroke={filled ? "none" : colour(look)}
                    stroke-width="1.5"
                  />
                </g>
              {/each}
              <circle
                cx={x(current)}
                cy={y(values[current])}
                r={radius(
                  dotKind(sorted[current].overallRank, sorted[current].yearRank)
                    .kind,
                ) *
                  1.45 +
                  3}
                class="ring"
              />
            </svg>
          </div>
          <p class="mt-1 text-xs text-kumo-subtle tabular-nums">
            {shortDate(sorted[firstInView].startedAt)} – {shortDate(
              sorted[lastInView].startedAt,
            )}
          </p>
          <p id={hintId} class="sr-only">{t("progress_chart_keys")}</p>
        </div>
      </div>
    </LayerCard>
  </div>
{/if}

<style>
  /* Pinned over the history under it, below the top bar, when the window is tall enough to leave the list
     room. The page shows through around the card, so rows pass under a clean edge. */
  .chart-pin.pinned {
    z-index: 10;
    background: var(--page);
    padding-block: 0.5rem 0.75rem;
    margin-block: -0.5rem -0.75rem;
  }
  @media (min-height: 36rem) {
    .chart-pin.pinned {
      position: sticky;
      top: 4rem;
    }
  }
  .plot {
    position: relative;
    overflow-x: auto;
    overflow-y: hidden;
    /* A swipe past either end stays in the chart instead of going back a page. */
    overscroll-behavior-x: contain;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
    border-radius: 0.25rem;
    font-family: var(--font-sans);
  }
  .plot:focus-visible {
    outline: 2px solid var(--accent-text);
    outline-offset: 2px;
  }
  .plot.grab {
    cursor: grab;
  }
  .plot.dragging {
    cursor: grabbing;
    user-select: none;
  }
  svg {
    display: block;
    opacity: 0;
  }
  svg.ready {
    opacity: 1;
  }
  .grid-line {
    stroke: var(--border);
  }
  .column-line {
    stroke: color-mix(in srgb, var(--border) 45%, transparent);
  }
  .year-line {
    stroke: var(--border);
  }
  .hover-band {
    fill: color-mix(in srgb, var(--text) 6%, transparent);
  }
  .current-line {
    stroke: var(--border-strong);
    stroke-width: 1.5;
  }
  .year-label {
    fill: var(--text-muted);
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .trend {
    fill: none;
    stroke: var(--chart-route);
    stroke-width: 2.5;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .halo {
    fill: var(--surface);
  }
  .ring {
    fill: none;
    stroke: var(--text);
    stroke-width: 1.5;
  }
</style>
