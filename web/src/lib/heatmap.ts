/**
 * Heatmap rasterizing for activity maps, kept free of Leaflet and the DOM so it can be tested.
 *
 * The path is stamped into a density grid at even pixel spacing, so crossings and repeated
 * laps add up while a straight line keeps an even strength. With sample times each segment
 * carries the seconds spent on it, which makes slow stretches and stops run hotter: the map
 * shows where the time went. The grid is then blurred twice, a core and a narrow halo; the core
 * is coloured from olive to red-orange and the halo becomes a dark rim around it.
 */

export type HeatPoint = { x: number; y: number };

/** From olive where little time was spent, through amber, to red-orange. Stops are [position, r, g, b]. */
export const HEAT_STOPS: readonly (readonly [
  number,
  number,
  number,
  number,
])[] = [
  [0, 150, 140, 62],
  [0.3, 181, 159, 72],
  [0.55, 214, 142, 65],
  [0.8, 230, 112, 48],
  [1, 236, 98, 43],
];

/** The dark red-brown edge that outlines the trail against the map. */
const RIM = [71, 32, 11] as const;

export const heatGradientCss = (): string =>
  `linear-gradient(90deg, ${HEAT_STOPS.map(
    ([at, r, g, b]) => `rgb(${r} ${g} ${b}) ${Math.round(at * 100)}%`,
  ).join(", ")})`;

const heatLookup = (() => {
  const table = new Uint8ClampedArray(256 * 3);
  for (let index = 0; index < 256; index++) {
    const at = index / 255;
    let stop = 1;
    while (stop < HEAT_STOPS.length - 1 && HEAT_STOPS[stop]![0] < at) stop++;
    const [fromAt, ...from] = HEAT_STOPS[stop - 1]!;
    const [toAt, ...to] = HEAT_STOPS[stop]!;
    const ratio = Math.min(1, Math.max(0, (at - fromAt) / (toAt - fromAt)));
    for (let channel = 0; channel < 3; channel++) {
      table[index * 3 + channel] =
        from[channel]! + (to[channel]! - from[channel]!) * ratio;
    }
  }
  return table;
})();

/**
 * Seconds carried by each segment, the one ending at that index. Gaps such as auto-pause are
 * capped so a long pause between two distant points does not paint a bright false line.
 */
export function segmentSeconds(times: readonly number[]): Float32Array {
  const seconds = new Float32Array(times.length);
  const gaps: number[] = [];
  for (let index = 1; index < times.length; index++) {
    const gap = times[index]! - times[index - 1]!;
    if (gap > 0) gaps.push(gap);
  }
  gaps.sort((left, right) => left - right);
  const typical = gaps[Math.floor(gaps.length / 2)] ?? 1;
  const cap = Math.max(30, typical * 10);
  for (let index = 1; index < times.length; index++) {
    seconds[index] = Math.min(
      cap,
      Math.max(0, times[index]! - times[index - 1]!),
    );
  }
  return seconds;
}

/**
 * Adds the path to the grid with bilinear stamps one `spacing` apart and returns where the
 * stamps fell, so the caller can read the path's own strength after blurring.
 * Without `seconds` every pixel of path weighs the same and the map counts passes.
 */
export function stampPath(
  points: readonly HeatPoint[],
  seconds: Float32Array | null,
  grid: Float32Array,
  width: number,
  height: number,
  spacing = 1,
): HeatPoint[] {
  const centers: HeatPoint[] = [];
  const add = (x: number, y: number, weight: number) => {
    if (x < 0 || y < 0 || x >= width - 1 || y >= height - 1) return;
    const left = Math.floor(x);
    const top = Math.floor(y);
    const right = x - left;
    const down = y - top;
    const at = top * width + left;
    grid[at] += weight * (1 - right) * (1 - down);
    grid[at + 1] += weight * right * (1 - down);
    grid[at + width] += weight * (1 - right) * down;
    grid[at + width + 1] += weight * right * down;
    centers.push({ x, y });
  };
  for (let index = 1; index < points.length; index++) {
    const from = points[index - 1]!;
    const to = points[index]!;
    const length = Math.hypot(to.x - from.x, to.y - from.y);
    const outside = (value: number, limit: number) =>
      value < -length || value > limit + length;
    if (
      (outside(from.x, width) && outside(to.x, width)) ||
      (outside(from.y, height) && outside(to.y, height))
    ) {
      continue;
    }
    const stamps = Math.max(1, Math.ceil(length / spacing));
    const weight = seconds ? seconds[index]! / stamps : length / stamps;
    if (weight <= 0) continue;
    for (let stamp = 0; stamp < stamps; stamp++) {
      const ratio = (stamp + 0.5) / stamps;
      add(
        from.x + (to.x - from.x) * ratio,
        from.y + (to.y - from.y) * ratio,
        weight,
      );
    }
  }
  return centers;
}

// Three box blurs approximate a gaussian at a cost that does not grow with its radius.
const boxRadii = (sigma: number): number[] => {
  const ideal = Math.sqrt((12 * sigma * sigma) / 3 + 1);
  let lower = Math.floor(ideal);
  if (lower % 2 === 0) lower--;
  const upper = lower + 2;
  const lowerCount = Math.round(
    (12 * sigma * sigma - 3 * lower * lower - 12 * lower - 9) /
      (-4 * lower - 4),
  );
  return [0, 1, 2].map((pass) =>
    Math.max(0, ((pass < lowerCount ? lower : upper) - 1) / 2),
  );
};

function blurRows(
  source: Float32Array,
  target: Float32Array,
  width: number,
  height: number,
  radius: number,
) {
  const scale = 1 / (radius * 2 + 1);
  for (let y = 0; y < height; y++) {
    const start = y * width;
    let sum = 0;
    for (let x = 0; x <= radius && x < width; x++) sum += source[start + x]!;
    for (let x = 0; x < width; x++) {
      target[start + x] = sum * scale;
      const leaving = x - radius;
      const entering = x + radius + 1;
      if (leaving >= 0) sum -= source[start + leaving]!;
      if (entering < width) sum += source[start + entering]!;
    }
  }
}

// Sweeps row by row with a running sum per column. Walking down one column at a time would miss
// the CPU cache on nearly every read.
function blurColumns(
  source: Float32Array,
  target: Float32Array,
  width: number,
  height: number,
  radius: number,
) {
  const scale = 1 / (radius * 2 + 1);
  const sums = new Float64Array(width);
  for (let y = 0; y <= radius && y < height; y++) {
    const start = y * width;
    for (let x = 0; x < width; x++) sums[x]! += source[start + x]!;
  }
  for (let y = 0; y < height; y++) {
    const start = y * width;
    for (let x = 0; x < width; x++) target[start + x] = sums[x]! * scale;
    if (y - radius >= 0) {
      const leaving = (y - radius) * width;
      for (let x = 0; x < width; x++) sums[x]! -= source[leaving + x]!;
    }
    if (y + radius + 1 < height) {
      const entering = (y + radius + 1) * width;
      for (let x = 0; x < width; x++) sums[x]! += source[entering + x]!;
    }
  }
}

/** How many pixels a blur spreads a value to each side. */
const blurReach = (sigma: number): number =>
  boxRadii(sigma).reduce((sum, radius) => sum + radius, 0);

export function gaussianBlur(
  grid: Float32Array,
  width: number,
  height: number,
  sigma: number,
): Float32Array {
  let source = Float32Array.from(grid);
  let target = new Float32Array(grid.length);
  for (const radius of boxRadii(sigma)) {
    if (radius === 0) continue;
    blurRows(source, target, width, height, radius);
    [source, target] = [target, source];
    blurColumns(source, target, width, height, radius);
    [source, target] = [target, source];
  }
  return source;
}

/** The part of the canvas the blurred path can reach; everything outside it stays empty. */
function reachedArea(
  centers: readonly HeatPoint[],
  width: number,
  height: number,
  reach: number,
) {
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (const { x, y } of centers) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  // A stamp covers the pixel it falls on and the next one.
  left = Math.max(0, Math.floor(left) - reach);
  top = Math.max(0, Math.floor(top) - reach);
  right = Math.min(width, Math.floor(right) + 2 + reach);
  bottom = Math.min(height, Math.floor(bottom) + 2 + reach);
  return { left, top, width: right - left, height: bottom - top };
}

function crop(
  grid: Float32Array,
  gridWidth: number,
  area: { left: number; top: number; width: number; height: number },
): Float32Array {
  const cropped = new Float32Array(area.width * area.height);
  for (let y = 0; y < area.height; y++) {
    const from = (area.top + y) * gridWidth + area.left;
    cropped.set(grid.subarray(from, from + area.width), y * area.width);
  }
  return cropped;
}

const smoothstep = (value: number): number => {
  const clamped = Math.min(1, Math.max(0, value));
  return clamped * clamped * (3 - 2 * clamped);
};

const quantile = (sorted: Float32Array, at: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(at * (sorted.length - 1)))] ??
  0;

export type HeatOptions = {
  /** Pixels per CSS pixel; widths below are in CSS pixels. */
  scale?: number;
  core?: number;
  halo?: number;
  /** Strength of the halo next to the core on a single pass. */
  glow?: number;
  /** Blur width that sets the colour, wide enough to be even across the trail. */
  warmth?: number;
};

/** Rasterizes the path into RGBA pixels, or returns null when nothing falls on the canvas. */
export function renderHeat(
  points: readonly HeatPoint[],
  times: readonly number[] | null,
  width: number,
  height: number,
  {
    scale = 1,
    core = 1.8,
    halo = 3.5,
    glow = 0.35,
    warmth = 6,
  }: HeatOptions = {},
): Uint8ClampedArray<ArrayBuffer> | null {
  if (width < 2 || height < 2 || points.length < 2) return null;
  const stamped = new Float32Array(width * height);
  const seconds =
    times && times.length === points.length ? segmentSeconds(times) : null;
  const centers = stampPath(points, seconds, stamped, width, height, scale);
  if (centers.length === 0) return null;

  const coreSigma = core * scale;
  const haloSigma = halo * scale;
  const warmSigma = warmth * scale;
  // The canvas extends past the view, so a path that fits the view covers only part of it.
  const area = reachedArea(
    centers,
    width,
    height,
    Math.max(...[coreSigma, haloSigma, warmSigma].map(blurReach)),
  );
  const grid = crop(stamped, width, area);
  const coreGrid = gaussianBlur(grid, area.width, area.height, coreSigma);
  const haloGrid = gaussianBlur(grid, area.width, area.height, haloSigma);
  // The colour comes from a wider blur, which barely changes across the trail, so a stretch is
  // one colour edge to edge instead of hotter along its centre line.
  const warmGrid = gaussianBlur(grid, area.width, area.height, warmSigma);
  // A line's peak falls with its blur width; rescale so `glow` is relative to the core's peak.
  const haloWeight = glow * (haloSigma / coreSigma);
  const shape = coreGrid;
  for (let index = 0; index < shape.length; index++) {
    shape[index]! += haloGrid[index]! * haloWeight;
  }

  // Read the path's own strength where it was stamped, so the blur's fading tails do not
  // decide the scale. The faint end keeps every stretch visible; the bright end saturates.
  const stride = Math.max(1, Math.floor(centers.length / 6000));
  const shapeAlong: number[] = [];
  const warmAlong: number[] = [];
  for (let index = 0; index < centers.length; index += stride) {
    const { x, y } = centers[index]!;
    const at =
      (Math.round(y) - area.top) * area.width + Math.round(x) - area.left;
    shapeAlong.push(shape[at]!);
    warmAlong.push(warmGrid[at]!);
  }
  const shapeSorted = Float32Array.from(shapeAlong).sort();
  const warmSorted = Float32Array.from(warmAlong).sort();
  const faint = Math.max(quantile(shapeSorted, 0.08), 1e-9);
  const warmFaint = Math.max(quantile(warmSorted, 0.08), 1e-9);
  const warmBright = Math.max(quantile(warmSorted, 0.97), warmFaint * 3);
  const range = Math.log1p(warmBright / warmFaint);

  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let index = 0; index < shape.length; index++) {
    const value = shape[index]!;
    if (value <= faint * 0.01) continue;
    // The outer fade includes the halo, so the trail gets a dark rim; the body starts inside it.
    const outer = smoothstep(value / (faint * 0.3));
    const body = smoothstep((value / faint - 0.3) / 0.6);
    const heat = Math.min(
      1,
      Math.max(0, Math.log1p(warmGrid[index]! / warmFaint) - Math.LN2) /
        (range - Math.LN2),
    );
    const color = Math.round(heat * 255) * 3;
    const column = index % area.width;
    const row = (index - column) / area.width;
    const pixel = ((area.top + row) * width + area.left + column) * 4;
    for (let channel = 0; channel < 3; channel++) {
      pixels[pixel + channel] =
        RIM[channel]! + (heatLookup[color + channel]! - RIM[channel]!) * body;
    }
    pixels[pixel + 3] = outer * 240;
  }
  return pixels;
}
