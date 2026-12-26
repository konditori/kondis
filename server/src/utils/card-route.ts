import { TRACK_SIMPLIFY_TOLERANCE_DEG } from 'src/constants';

// Simplifying takes time in the square of the number of points for a route that zigzags wider and wider. Simplified in
// parts of this many points, no route holds up the server; the ends of the parts are kept.
const PART_POINTS = 1000;

type Position = [longitude: number, latitude: number];

// The square of the distance from `point` to the line between `start` and `end`, in degrees.
const squaredDistance = (point: Position, start: Position, end: Position): number => {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const length = dx * dx + dy * dy;
  const along = length === 0 ? 0 : ((point[0] - start[0]) * dx + (point[1] - start[1]) * dy) / length;
  const nearest = Math.min(1, Math.max(0, along));
  const x = point[0] - start[0] - nearest * dx;
  const y = point[1] - start[1] - nearest * dy;
  return x * x + y * y;
};

/**
A route as a list draws it, on a small map: without the details that are less than a thousandth of its extent, or less
than about two metres. The first and the last position stay. This is the rule of selectCardTrack, for finished
activities (Douglas-Peucker). It is not left to PostGIS here: a route in progress is stored as points, and making a
line of them takes the database longer than reading them.
*/
export const cardRoute = (route: Position[]): Position[] => {
  if (route.length < 3) {
    return route;
  }
  const min: Position = [Infinity, Infinity];
  const max: Position = [-Infinity, -Infinity];
  for (const [longitude, latitude] of route) {
    min[0] = Math.min(min[0], longitude);
    min[1] = Math.min(min[1], latitude);
    max[0] = Math.max(max[0], longitude);
    max[1] = Math.max(max[1], latitude);
  }
  const tolerance = Math.max(TRACK_SIMPLIFY_TOLERANCE_DEG, (max[0] - min[0]) / 1000, (max[1] - min[1]) / 1000);

  const kept = [route[0]!];
  // The ends of the stretches that are still to be drawn, the nearest one last.
  const ends: number[] = [];
  for (let end = route.length - 1; end > 0; end -= PART_POINTS) {
    ends.push(end);
  }
  let start = 0;
  while (ends.length > 0) {
    const end = ends.at(-1)!;
    let furthest = start;
    let furthestDistance = tolerance * tolerance;
    for (let index = start + 1; index < end; index++) {
      const distance = squaredDistance(route[index]!, route[start]!, route[end]!);
      if (distance > furthestDistance) {
        furthest = index;
        furthestDistance = distance;
      }
    }
    if (furthest === start) {
      kept.push(route[end]!);
      start = end;
      ends.pop();
    } else {
      ends.push(furthest);
    }
  }
  return kept;
};
