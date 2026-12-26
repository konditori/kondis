import { cardRoute } from 'src/utils/card-route';
import { describe, expect, it } from 'vitest';

type Position = [number, number];

const distanceToSegment = (point: Position, start: Position, end: Position) => {
  const [dx, dy] = [end[0] - start[0], end[1] - start[1]];
  const length = dx ** 2 + dy ** 2;
  const along = length === 0 ? 0 : ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / length;
  const nearest = Math.min(1, Math.max(0, along));
  return Math.hypot(point[0] - start[0] - nearest * dx, point[1] - start[1] - nearest * dy);
};

// How far the simplified route is from the point it misses the most.
const largestDeviation = (route: Position[], simplified: Position[]) => {
  let largest = 0;
  let next = 1;
  let start = simplified[0]!;
  for (const point of route.slice(1)) {
    const end = simplified[next]!;
    largest = Math.max(largest, distanceToSegment(point, start, end));
    if (point === end && next < simplified.length - 1) {
      start = end;
      next++;
    }
  }
  return largest;
};

// A winding ride of one point a second, a few kilometres an hour, with some noise in every position.
const ride = (points: number): Position[] =>
  Array.from({ length: points }, (_, second) => [
    18 + second * 5e-5 + Math.sin(second / 40) * 1e-3 + Math.sin(second * 12.9898) * 1e-5,
    59 + Math.sin(second / 300) * 2e-2 + Math.sin(second * 78.233) * 1e-5,
  ]);

describe(cardRoute.name, () => {
  it('returns a route without a shape to simplify as it is', () => {
    for (const route of [
      [],
      [[18, 59]],
      [
        [18, 59],
        [18.1, 59],
      ],
    ] as Position[][]) {
      expect(cardRoute(route)).toEqual(route);
    }
  });

  it('keeps turns and leaves out what is on the way', () => {
    const turn: Position = [18.1, 59];
    const route: Position[] = [[18, 59], [18.02, 59.00005], [18.07, 58.99995], turn, [18.1, 59.04], [18.1, 59.1]];

    expect(cardRoute(route)).toEqual([[18, 59], turn, [18.1, 59.1]]);
  });

  it('keeps the far end of a way out and back', () => {
    const out: Position[] = Array.from({ length: 50 }, (_, index) => [18 + index * 1e-3, 59]);

    expect(cardRoute([...out, ...out.toReversed()])).toEqual([
      [18, 59],
      [18.049, 59],
      [18, 59],
    ]);
  });

  it('keeps details of more than about two metres on a small route', () => {
    const route: Position[] = [
      [18, 59],
      [18.0005, 59.00003],
      [18.001, 59],
      [18.0015, 59.00001],
      [18.002, 59],
    ];

    expect(cardRoute(route)).toEqual([
      [18, 59],
      [18.0005, 59.00003],
      [18.002, 59],
    ]);
  });

  it.each([600, 1001, 21_600])('stays within a thousandth of the extent over %i points', (points) => {
    const route = ride(points);
    const extent = Math.max(
      ...[0, 1].map((axis) => {
        const values = route.map((point) => point[axis]!);
        return Math.max(...values) - Math.min(...values);
      }),
    );

    const simplified = cardRoute(route);

    expect(simplified[0]).toBe(route[0]);
    expect(simplified.at(-1)).toBe(route.at(-1));
    expect(simplified.length).toBeLessThan(points / 4);
    expect(largestDeviation(route, simplified)).toBeLessThanOrEqual(extent / 1000);
  });

  it('does not take long over a route that zigzags wider and wider', () => {
    const route = Array.from({ length: 40_000 }, (_, index): Position => [
      18 + index * 1e-5,
      59 + (index % 2) * index * 1e-7,
    ]);

    // Comparing every point with every other takes longer than a test may take.
    expect(cardRoute(route).at(-1)).toBe(route.at(-1));
  });
});
