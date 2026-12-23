/* The arithmetic of the best-efforts progress chart, as the phone apps do it (ProgressChart.kt on Android,
   ProgressChartMath.swift on iOS): one column per effort at equal spacing, oldest on the left, a fixed value
   axis of round ticks, better always up, a smoothed trend, medal dots and the years marked along the bottom.
   The running and riding chart and a lift's chart share it. */

/** A column narrower than this is too narrow to tap. */
export const TOUCH_COLUMN = 30;
/** A mouse can aim at a narrower column, so a wide screen shows more history at once. */
export const POINTER_COLUMN = 20;
/** From this many efforts on, a smoothed trend replaces the line joining them. */
export const TREND_FROM = 5;
export const TREND_SPREAD = 1.6;
/** The space above the top tick and below the bottom one. */
export const PLOT_INSET = 10;

/** Tick steps for times in seconds: whole seconds, minutes and hours and the halves and quarters between. */
export const DURATION_STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 18_000, 36_000,
];

export type DotKind =
  | { kind: "best" }
  | { kind: "podium"; rank: 2 | 3 }
  | { kind: "year"; rank: 1 | 2 | 3 }
  | { kind: "plain" };

/** How an effort is drawn: the all-time best large and gold, the rest of the all-time podium medium in
    silver or bronze, a year's best three small in their medal colours, anything else small and muted. */
export function dotKind(overallRank: number, yearRank: number): DotKind {
  if (overallRank === 1) return { kind: "best" };
  if (overallRank === 2 || overallRank === 3)
    return { kind: "podium", rank: overallRank };
  if (yearRank === 1 || yearRank === 2 || yearRank === 3)
    return { kind: "year", rank: yearRank };
  return { kind: "plain" };
}

/** Each effort's column: at least `min` wide, and spread over the whole width when they all fit. */
export function columnWidth(count: number, viewport: number, min: number) {
  return count > 0 ? Math.max(min, viewport / count) : min;
}

export const columnX = (index: number, column: number) =>
  column * (index + 0.5);

/** The column under `x` in the plot. */
export function columnAt(x: number, column: number, count: number) {
  if (count <= 0 || column <= 0) return 0;
  return clamp(Math.floor(x / column), 0, count - 1);
}

/** The first and last columns at least partly in view, scrolled `offset` into the plot. */
export function visibleRange(
  offset: number,
  viewport: number,
  column: number,
  count: number,
): [number, number] {
  if (count <= 0 || column <= 0) return [0, 0];
  const first = clamp(Math.floor(offset / column), 0, count - 1);
  const last = Math.ceil((offset + viewport) / column) - 1;
  return [first, clamp(last, first, count - 1)];
}

/** The columns worth drawing, from the first up to but not including the second: those in view and at least
    one view more to either side, so a fast scroll does not run into an empty plot. It moves a whole view at
    a time, so most scroll frames draw the same columns as the one before. */
export function drawnRange(
  offset: number,
  viewport: number,
  column: number,
  count: number,
): [number, number] {
  if (count <= 0 || column <= 0) return [0, 0];
  const [first, last] = visibleRange(offset, viewport, column, count);
  const page = Math.max(Math.ceil(viewport / column), 1);
  return [
    Math.max((Math.floor(first / page) - 1) * page, 0),
    Math.min((Math.floor(last / page) + 2) * page, count),
  ];
}

/** The chart's position in efforts, scrolled `offset` into the plot: k when column k's right edge is at the
    right edge of the view, and fractions between. */
export function chartPosition(
  offset: number,
  viewport: number,
  column: number,
) {
  return column > 0 && viewport > 0 ? (offset + viewport) / column - 1 : null;
}

/** How far to scroll a plot of `count` columns for it to be at `position`, kept within its ends. */
export function offsetFor(
  position: number,
  viewport: number,
  column: number,
  count: number,
) {
  const end = Math.max(0, count * column - viewport);
  return clamp((position + 1) * column - viewport, 0, end);
}

/** How far to scroll a plot of `count` columns for column `index` to sit in the middle of the view, kept
    within its ends. */
export function centredOffset(
  index: number,
  viewport: number,
  column: number,
  count: number,
) {
  const end = Math.max(0, count * column - viewport);
  return clamp(columnX(index, column) - viewport / 2, 0, end);
}

/** The newest of `count` columns in view at `position`, counting a column once its centre shows. */
export function newestInView(position: number, count: number) {
  return clamp(Math.floor(position + 0.5), 0, Math.max(count - 1, 0));
}

/** Where `value` sits between `top` and `bottom`, on the scale the ticks span. Better is always up, so with
    `higherIsBetter` false the lowest value is drawn at the top. */
export function valueY(
  value: number,
  [low, high]: readonly [number, number],
  higherIsBetter: boolean,
  top: number,
  bottom: number,
) {
  if (!(high > low)) return (top + bottom) / 2;
  const ratio = (value - low) / (high - low);
  return bottom - (bottom - top) * (higherIsBetter ? ratio : 1 - ratio);
}

/** A trend through equally spaced values: each a Gaussian-weighted average of its neighbours, about two
    efforts to either side, so one bad day bends the line without breaking it. */
export function smoothTrend(values: number[], spread = TREND_SPREAD) {
  // Further out than this a neighbour weighs too little to change the sum.
  const reach = Math.ceil(spread * 9);
  const nearby = Array.from({ length: reach + 1 }, (_, steps) =>
    Math.exp(-((steps / spread) ** 2) / 2),
  );
  return values.map((_, index) => {
    let weights = 0;
    let sum = 0;
    const last = Math.min(index + reach, values.length - 1);
    for (let other = Math.max(index - reach, 0); other <= last; other++) {
      const weight = nearby[Math.abs(other - index)];
      weights += weight;
      sum += weight * values[other];
    }
    return sum / weights;
  });
}

/** The trend through the values, or null when there are too few for one and a line joins them instead. */
export const trend = (values: number[]) =>
  values.length >= TREND_FROM ? smoothTrend(values) : null;

/** An SVG path through `points`: with `smooth`, a curve through the midpoints, which passes near each
    point without overshooting; otherwise straight lines joining them. */
export function linePath(points: [number, number][], smooth: boolean) {
  return points
    .map(([x, y], index) => {
      if (index === 0) return `M${x} ${y}`;
      if (!smooth) return `L${x} ${y}`;
      const [px, py] = points[index - 1];
      const curve = `Q${px} ${py} ${(px + x) / 2} ${(py + y) / 2}`;
      return index === points.length - 1 ? `${curve} L${x} ${y}` : curve;
    })
    .join(" ");
}

/** Three or four round values spanning `min` to `max`, so the grid lines land on numbers a person would
    pick. Times in seconds step by whole minutes and their halves and quarters, given as `steps`, so a 5K
    axis reads 25:00, 30:00 rather than 33:20. */
export function niceTicks(min: number, max: number, steps?: number[]) {
  const spread = max - min;
  const range = spread > 0 ? spread : Math.max(Math.abs(max) * 0.1, 1);
  const rough = range / 3;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step =
    steps?.find((candidate) => candidate >= rough) ??
    ([1, 2, 2.5, 5, 10].find((candidate) => candidate * magnitude >= rough) ??
      10) * magnitude;
  const low = Math.floor(min / step) * step;
  const high = Math.ceil(max / step) * step;
  // Rounded rather than cut, so a step such as 0.1 that floating point cannot hold exactly keeps its last tick.
  const count = Math.max(Math.round((high - low) / step), 1);
  return Array.from({ length: count + 1 }, (_, index) =>
    round(low + index * step),
  );
}

/** Whether column `index` starts a new year, so it gets a stronger line reaching into the row of years. */
export const startsYear = (index: number, years: number[]) =>
  index === 0 || years[index] !== years[index - 1];

const YEAR_GAP = 4;

/** The columns starting a year that get a label, decided once for the whole plot so scrolling never swaps
    one year's label for another's. Working back from the newest, a year whose label would run into the next
    labelled one is left out, so a short year gives way to the one after it. */
export function labelledYears(
  years: number[],
  column: number,
  width: (year: number) => number,
) {
  const labelled = new Set<number>();
  let nextStart = Number.POSITIVE_INFINITY;
  for (let index = years.length - 1; index >= 0; index--) {
    if (!startsYear(index, years)) continue;
    const x = columnX(index, column) + YEAR_GAP;
    if (x + width(years[index]) + 6 > nextStart) continue;
    labelled.add(index);
    nextStart = x;
  }
  return labelled;
}

export type YearLabel = { year: number; x: number; opacity: number };

/** The year labels along the bottom of a plot scrolled `offset` into it, `viewport` wide. Only the years
    `labelledYears` picks get one. The year in view stays pinned at the left edge until the next year's mark
    pushes it out, fading over its last few pixels instead of being cut. A year starting near the right edge
    has its label pulled in to fit, a mark beyond the right edge gets none, and a label pulled in so far that
    it would run into the one before it is left out. */
export function yearLabels(
  years: number[],
  offset: number,
  viewport: number,
  column: number,
  width: (year: number) => number,
  labelled = labelledYears(years, column, width),
): YearLabel[] {
  if (years.length === 0 || column <= 0) return [];
  const viewLeft = offset;
  const viewRight = offset + viewport;
  // The year pinned is that of the last mark at or before the left edge. Marks sit at column centres, so a
  // year whose mark is already in view gets its label beside the mark rather than pinned at the edge.
  const leftmost = clamp(
    Math.floor(viewLeft / column - 0.5),
    0,
    years.length - 1,
  );
  const pinnedYear = years[leftmost];
  const pinnedStart = years.indexOf(pinnedYear);
  const pinnedWidth = width(pinnedYear);
  let nextYear = -1;
  for (let index = leftmost + 1; index < years.length; index++) {
    if (years[index] !== pinnedYear) {
      nextYear = index;
      break;
    }
  }
  const pinnedX = Math.min(
    Math.max(viewLeft, columnX(0, column)) + YEAR_GAP,
    nextYear >= 0
      ? columnX(nextYear, column) - pinnedWidth - 2 * YEAR_GAP
      : Number.POSITIVE_INFINITY,
  );
  const pinnedOpacity = clamp((pinnedX - viewLeft) / YEAR_GAP, 0, 1);
  const labels: YearLabel[] = [];
  let labelEnd = Number.NEGATIVE_INFINITY;
  if (pinnedOpacity > 0 && labelled.has(pinnedStart)) {
    labels.push({ year: pinnedYear, x: pinnedX, opacity: pinnedOpacity });
    labelEnd = pinnedX + pinnedWidth;
  }
  for (let index = leftmost + 1; index < years.length; index++) {
    if (!labelled.has(index)) continue;
    const lineX = columnX(index, column);
    if (lineX > viewRight) continue;
    const labelWidth = width(years[index]);
    const x = Math.min(lineX + YEAR_GAP, viewRight - labelWidth - YEAR_GAP);
    if (x < labelEnd + 6) continue;
    labels.push({ year: years[index], x, opacity: 1 });
    labelEnd = x + labelWidth;
  }
  return labels;
}

/* Keeping the chart and the history list under it in step. Both scroll through the same efforts, so each
   has a position measured in efforts, a fractional chart index, and the one the person is not moving is kept
   at the other's. `tops` holds the top of each history row on screen by chart index. Measuring a row is slow
   and only the rows around the two edges matter, so it need not hold them all: see `rowsAround`. */

/** Which of `count` rows, laid out one under the other, to measure for `listPosition` and `reachedFrom`: the
    first, and at each of the `edges` the last two whose tops are above or at it and the one after. */
export function rowsAround(
  count: number,
  edges: number[],
  topOf: (row: number) => number,
) {
  const rows = new Set<number>();
  if (count > 0) rows.add(0);
  for (const edge of edges) {
    let low = 0;
    let high = count;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (topOf(middle) <= edge) low = middle + 1;
      else high = middle;
    }
    for (const row of [low - 2, low - 1, low])
      if (row >= 0 && row < count) rows.add(row);
  }
  return rows;
}

/** The list's position, given `floor`, the pinned chart's bottom edge. Between row A, the last whose top has
    passed under the chart, and row B below it, the position goes from A's index to B's as B's top climbs to
    the chart. Until a row reaches the chart it is the first row's index, and past the last row it stays
    there. Null with no rows laid out. */
export function listPosition(tops: Map<number, number>, floor: number) {
  const rows = [...tops].toSorted(([ak, at], [bk, bt]) =>
    at !== bt ? at - bt : bk - ak,
  );
  if (rows.length === 0) return null;
  let above = -1;
  rows.forEach(([, top], index) => {
    if (top <= floor) above = index;
  });
  if (above < 0) return rows[0][0];
  const [aKey, aTop] = rows[above];
  if (above + 1 >= rows.length) return aKey;
  const [bKey, bTop] = rows[above + 1];
  if (!(bTop > aTop)) return aKey;
  return aKey + ((bKey - aKey) * (floor - aTop)) / (bTop - aTop);
}

/** Where in the list, on the same scale as `tops`, the chart's `position` falls: the top of row k for
    position k, moving toward row k + 1's top as the position grows toward k + 1. Scrolling the list so this
    sits at the chart's bottom edge gives it the chart's position. Null when row k is not laid out. */
export function listTarget(position: number, tops: Map<number, number>) {
  const k = Math.floor(position);
  const top = tops.get(k);
  if (top === undefined) return null;
  const next = tops.get(k + 1) ?? top;
  return top + (next - top) * (position - k);
}

/** The oldest effort the list has reached, as Strava marks it: the effort of the lowest row whose top is
    above `bottom`, the bottom of the screen. That effort and every newer one are drawn filled, older ones
    hollow. `count`, filling none, while the history is still below. */
export function reachedFrom(
  tops: Map<number, number>,
  bottom: number,
  count: number,
) {
  let lowest: [number, number] | null = null;
  for (const [index, top] of tops) {
    if (top >= bottom) continue;
    if (!lowest || top > lowest[1] || (top === lowest[1] && index < lowest[0]))
      lowest = [index, top];
  }
  return lowest ? lowest[0] : count;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

/** Drops floating-point dust such as 0.30000000000000004 from a tick. */
function round(value: number) {
  return Math.round(value * 1e9) / 1e9;
}
