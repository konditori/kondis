import { describe, expect, it } from "vitest";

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
  reachedFrom,
  rowsAround,
  smoothTrend,
  startsYear,
  trend,
  TREND_SPREAD,
  valueY,
  visibleRange,
  yearLabels,
} from "#lib/progress-chart.ts";

const width = () => 28;
const label = (year: number, x: number, opacity = 1) => ({
  year,
  x,
  opacity,
});

describe("progress chart ticks", () => {
  it("lands on round values spanning the efforts", () => {
    expect(niceTicks(1490, 1620)).toEqual([1450, 1500, 1550, 1600, 1650]);
    expect(niceTicks(0, 10)).toEqual([0, 5, 10]);
    expect(niceTicks(100, 100)).toEqual([100, 105]);
    expect(niceTicks(0.12, 0.43)).toEqual([0, 0.2, 0.4, 0.6]);
  });

  it("steps times by whole minutes, never 33:20", () => {
    // A 5K between 24:50 and 27:00 reads 24:00, 25:00, 26:00, 27:00.
    expect(niceTicks(1490, 1620, DURATION_STEPS)).toEqual([
      1440, 1500, 1560, 1620,
    ]);
    // Twenty minutes of spread steps by ten minutes.
    expect(niceTicks(1200, 2400, DURATION_STEPS)).toEqual([1200, 1800, 2400]);
    // Short efforts step by whole seconds.
    expect(niceTicks(71, 84, DURATION_STEPS)).toEqual([70, 75, 80, 85]);
  });
});

describe("progress chart columns", () => {
  it("fill the width or scroll", () => {
    expect(columnWidth(4, 300, 30)).toBe(75);
    expect(columnWidth(40, 300, 30)).toBe(30);
    expect(columnWidth(40, 300, 20)).toBe(20);
    expect(columnX(2, 30)).toBe(75);
    expect(columnAt(89, 30, 40)).toBe(2);
    expect(columnAt(-5, 30, 40)).toBe(0);
    expect(columnAt(5000, 30, 40)).toBe(39);
    expect(visibleRange(0, 300, 30, 40)).toEqual([0, 9]);
    expect(visibleRange(45, 300, 30, 40)).toEqual([1, 11]);
    expect(visibleRange(900, 300, 30, 40)).toEqual([30, 39]);
  });

  it("draws at least a view more on either side of the columns in view", () => {
    for (let offset = 0; offset <= 100 * 30 - 310; offset += 7) {
      const [first, last] = visibleRange(offset, 310, 30, 100);
      const [from, to] = drawnRange(offset, 310, 30, 100);
      expect(from).toBeLessThanOrEqual(Math.max(first - 11, 0));
      expect(to).toBeGreaterThanOrEqual(Math.min(last + 1 + 11, 100));
      expect(to - from).toBeLessThanOrEqual(4 * 11);
    }
    expect(drawnRange(500, 310, 30, 100)).toEqual(
      drawnRange(530, 310, 30, 100),
    );
    expect(drawnRange(0, 310, 77.5, 4)).toEqual([0, 4]);
    expect(drawnRange(0, 0, 30, 0)).toEqual([0, 0]);
  });

  it("counts the chart's position in efforts to its right edge", () => {
    // 40 columns of 30 in a 300 wide view: at the start column 9's right edge is at the view's.
    expect(chartPosition(0, 300, 30)).toBe(9);
    const third = chartPosition(10, 300, 30)!;
    expect(third).toBeCloseTo(9 + 1 / 3);
    expect(chartPosition(0, 0, 30)).toBeNull();
    // Scrolling to a position is the way back, kept within the plot's ends.
    expect(offsetFor(third, 300, 30, 40)).toBeCloseTo(10);
    expect(offsetFor(2, 300, 30, 40)).toBe(0);
    expect(offsetFor(45, 300, 30, 40)).toBe(900);
    // Few efforts fill the width and cannot scroll.
    expect(offsetFor(1, 300, 75, 4)).toBe(0);
  });

  it("scrolls a column into the middle of the view, within the plot's ends", () => {
    // Column 20's centre is 615 px in; half the 300 px view before it.
    expect(centredOffset(20, 300, 30, 40)).toBe(465);
    expect(centredOffset(1, 300, 30, 40)).toBe(0);
    expect(centredOffset(39, 300, 30, 40)).toBe(900);
    expect(centredOffset(2, 300, 75, 4)).toBe(0);
  });

  it("counts a column in view once its centre shows", () => {
    expect(newestInView(9, 40)).toBe(9);
    expect(newestInView(9.49, 40)).toBe(9);
    expect(newestInView(9.5, 40)).toBe(10);
    expect(newestInView(39, 40)).toBe(39);
    expect(newestInView(-1, 40)).toBe(0);
  });
});

describe("progress chart values", () => {
  it("draws better up", () => {
    const span = [1440, 1620] as const;
    expect(valueY(1440, span, false, 10, 190)).toBe(10);
    expect(valueY(1620, span, false, 10, 190)).toBe(190);
    expect(valueY(1620, span, true, 10, 190)).toBe(10);
    expect(valueY(5, [5, 5], true, 10, 190)).toBe(100);
  });

  it("smooths the trend with a Gaussian average from five efforts on", () => {
    for (const value of smoothTrend([5, 5, 5, 5, 5]))
      expect(value).toBeCloseTo(5);
    const spike = smoothTrend([0, 0, 10, 0, 0]);
    expect(spike[2]).toBeLessThan(10);
    expect(spike[2]).toBeGreaterThan(spike[1]);
    expect(spike[1]).toBeGreaterThan(spike[0]);
    expect(spike[1]).toBeCloseTo(spike[3]);
    expect(trend([1, 1, 1, 1])).toBeNull();
    expect(trend([1, 1, 1, 1, 1])).toHaveLength(5);
  });

  it("smooths a long history as if every effort weighed in", () => {
    const values = Array.from(
      { length: 200 },
      (_, index) => 1500 + ((index * 7919) % 400),
    );
    const smoothed = smoothTrend(values);
    values.forEach((_, index) => {
      const weights = values.map((_, other) =>
        Math.exp(-(((other - index) / TREND_SPREAD) ** 2) / 2),
      );
      const total = weights.reduce((sum, weight) => sum + weight);
      const all = values.reduce(
        (sum, value, other) => sum + value * weights[other],
        0,
      );
      expect(smoothed[index]).toBeCloseTo(all / total, 9);
    });
  });

  it("joins few efforts with straight lines and curves through many", () => {
    const points: [number, number][] = [
      [0, 0],
      [10, 10],
      [20, 0],
    ];
    expect(linePath(points, false)).toBe("M0 0 L10 10 L20 0");
    expect(linePath(points, true)).toBe("M0 0 Q0 0 5 5 Q10 10 15 5 L20 0");
  });

  it("gives each dot its medal", () => {
    expect(dotKind(1, 1)).toEqual({ kind: "best" });
    expect(dotKind(2, 1)).toEqual({ kind: "podium", rank: 2 });
    expect(dotKind(3, 2)).toEqual({ kind: "podium", rank: 3 });
    expect(dotKind(7, 3)).toEqual({ kind: "year", rank: 3 });
    expect(dotKind(7, 4)).toEqual({ kind: "plain" });
  });
});

describe("progress chart years", () => {
  it("pins the year in view and skips a year too short for its label", () => {
    const years = [2024, 2024, 2024, 2025, 2026, 2026, 2026, 2026];
    const labels = (offset: number) =>
      yearLabels(years, offset, 300, 30, width);
    // At the start, 2025 has one column, too narrow for its label before 2026's, so it gives way.
    expect(labels(0)).toEqual([label(2024, 19), label(2026, 139)]);
    // Scrolled a little: 2024 stays pinned at the left edge.
    expect(labels(40)[0]).toEqual(label(2024, 44));
    // Scrolled further: 2025's mark pushes 2024 left, still whole while it is clear of the edge.
    expect(labels(65)[0]).toEqual(label(2024, 105 - 28 - 8));
    expect(startsYear(0, years)).toBe(true);
    expect(startsYear(3, years)).toBe(true);
    expect(startsYear(2, years)).toBe(false);
  });

  it("fades the outgoing year instead of cutting it", () => {
    const years = [2024, 2024, 2024, 2025, 2026, 2026, 2026, 2026];
    const labels = (offset: number) =>
      yearLabels(years, offset, 300, 30, width);
    expect(labels(66)[0]).toEqual(label(2024, 69, 0.75));
    expect(labels(70)[0]).toEqual(label(2026, 139));
    expect(labels(160)).toEqual([label(2026, 164)]);
  });

  it("keeps a year's label beside its mark until the mark leaves, without jumping", () => {
    const years = [2024, 2024, 2024, 2025, 2025, 2025, 2026, 2026];
    const label2025 = (offset: number) =>
      yearLabels(years, offset, 300, 30, width).find(
        ({ year }) => year === 2025,
      );
    expect(label2025(95)).toEqual(label(2025, 109));
    expect(label2025(110)).toEqual(label(2025, 114));
    for (let step = 0; step < 160; step++) {
      const offset = 70 + step * 0.5;
      const before = label2025(offset)!;
      const after = label2025(offset + 0.5)!;
      expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(0.5);
      expect(after.opacity).toBe(1);
    }
  });

  it("never swaps a short year's label with the next one's", () => {
    const years = [2021, 2021, 2021, 2023, ...Array<number>(8).fill(2024)];
    expect([...labelledYears(years, 30, width)].toSorted()).toEqual([0, 4]);
    for (let step = 0; step <= 400; step++) {
      const offset = step * 0.5;
      const labels = yearLabels(years, offset, 120, 30, width);
      expect(labels.some(({ year }) => year === 2023)).toBe(false);
      const mark2024 = columnX(4, 30);
      if (mark2024 >= offset && mark2024 <= offset + 120)
        expect(labels.some(({ year }) => year === 2024)).toBe(true);
    }
  });

  it("pulls a year near the right edge in to fit", () => {
    const years = [...Array<number>(9).fill(2025), 2026];
    expect(yearLabels(years, 0, 300, 30, width)).toEqual([
      label(2025, 19),
      label(2026, 300 - 28 - 4),
    ]);
    // A year mark past the right edge is not labelled.
    expect(yearLabels(years, 0, 270, 30, width)).toEqual([label(2025, 19)]);
  });
});

describe("chart and history in step", () => {
  /* Rows for efforts 12, 11 and 10, newest first, each 60 high, with a 40 high gap between 11 and 10. */
  const tops = new Map([
    [12, 280],
    [11, 340],
    [10, 440],
  ]);

  it("moves the list's position smoothly from row to row", () => {
    expect(listPosition(tops, 200)).toBe(12);
    expect(listPosition(tops, 280)).toBe(12);
    expect(listPosition(tops, 295)).toBe(11.75);
    expect(listPosition(tops, 390)).toBe(10.5);
    expect(listPosition(tops, 600)).toBe(10);
    expect(listPosition(new Map(), 0)).toBeNull();
  });

  it("aims the list at where the chart's position falls", () => {
    expect(listTarget(12, tops)).toBe(280);
    expect(listTarget(10.5, tops)).toBe(390);
    expect(listTarget(12.5, tops)).toBe(280);
    expect(listTarget(4.5, tops)).toBeNull();
  });

  it("gives the chart's position back once the list is scrolled to it", () => {
    const floor = 300;
    for (let step = 0; step <= 40; step++) {
      const position = 10 + step * 0.05;
      const target = listTarget(position, tops)!;
      const scrolled = new Map(
        [...tops].map(([key, top]) => [key, top - (target - floor)]),
      );
      expect(listPosition(scrolled, floor)).toBeCloseTo(position, 9);
    }
  });

  it("fills dots from the oldest effort the list has reached", () => {
    expect(reachedFrom(tops, 420, 13)).toBe(11);
    expect(reachedFrom(tops, 460, 13)).toBe(10);
    expect(reachedFrom(tops, 280, 13)).toBe(13);
  });

  it("needs only the rows around the edges", () => {
    // 200 rows, newest first, some with a year's heading above them.
    let at = 0;
    const rows = Array.from({ length: 200 }, (_, row) => {
      at += row % 7 === 0 ? 96 : 60;
      return at;
    });
    const index = (row: number) => rows.length - 1 - row;
    for (let scroll = -900; scroll < 14_000; scroll += 53) {
      let measured = 0;
      const topOf = (row: number) => {
        measured++;
        return rows[row] - scroll;
      };
      const [floor, bottom] = [360, 844];
      const near = rowsAround(rows.length, [floor, bottom], topOf);
      expect(measured).toBeLessThanOrEqual(16);
      const some = new Map(
        [...near].map((row) => [index(row), rows[row] - scroll]),
      );
      const all = new Map(rows.map((top, row) => [index(row), top - scroll]));
      expect(listPosition(some, floor)).toBe(listPosition(all, floor));
      expect(reachedFrom(some, bottom, 200)).toBe(
        reachedFrom(all, bottom, 200),
      );
    }
    expect(rowsAround(0, [10], () => 0).size).toBe(0);
    // A row exactly at the bottom of the screen is not reached yet.
    const edge = rowsAround(3, [120], (row) => row * 60);
    expect(
      reachedFrom(new Map([...edge].map((row) => [2 - row, row * 60])), 120, 3),
    ).toBe(1);
  });
});
