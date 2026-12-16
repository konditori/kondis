import { describe, expect, it } from "vitest";
import {
  gaussianBlur,
  renderHeat,
  segmentSeconds,
  stampPath,
} from "#lib/heatmap.ts";

const alphaAt = (
  pixels: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
) => pixels[(y * width + x) * 4 + 3]!;
const redAt = (
  pixels: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
) => pixels[(y * width + x) * 4]!;
const greenAt = (
  pixels: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
) => pixels[(y * width + x) * 4 + 1]!;

describe("segmentSeconds", () => {
  it("gives each segment its own duration", () => {
    expect(Array.from(segmentSeconds([0, 1, 3, 4]))).toEqual([0, 1, 2, 1]);
  });

  it("caps a pause so it does not paint a bright line", () => {
    const seconds = segmentSeconds([0, 1, 2, 3, 4, 600]);
    expect(seconds[5]).toBe(30);
  });
});

describe("stampPath", () => {
  it("adds the same weight per pixel along a straight line", () => {
    const grid = new Float32Array(40 * 10);
    stampPath(
      [
        { x: 5, y: 5 },
        { x: 35, y: 5 },
      ],
      null,
      grid,
      40,
      10,
    );
    expect(grid[5 * 40 + 12]).toBeCloseTo(grid[5 * 40 + 28]!, 5);
  });

  it("counts a place twice when the path passes it twice", () => {
    const once = new Float32Array(40 * 10);
    const twice = new Float32Array(40 * 10);
    const out = { x: 5, y: 5 };
    const back = { x: 35, y: 5 };
    stampPath([out, back], null, once, 40, 10);
    stampPath([out, back, out], null, twice, 40, 10);
    expect(twice[5 * 40 + 20]).toBeCloseTo(once[5 * 40 + 20]! * 2, 5);
  });

  it("skips segments far outside the canvas", () => {
    const grid = new Float32Array(10 * 10);
    const centers = stampPath(
      [
        { x: 500, y: 500 },
        { x: 600, y: 500 },
      ],
      null,
      grid,
      10,
      10,
    );
    expect(centers).toHaveLength(0);
  });
});

describe("gaussianBlur", () => {
  it("keeps the total weight", () => {
    const grid = new Float32Array(41 * 41);
    grid[20 * 41 + 20] = 1;
    const blurred = gaussianBlur(grid, 41, 41, 3);
    expect(blurred.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1, 4);
    expect(blurred[20 * 41 + 20]).toBeGreaterThan(blurred[20 * 41 + 26]!);
  });
});

describe("renderHeat", () => {
  it("is hotter where more time was spent", () => {
    const width = 120;
    const height = 40;
    // Ten seconds on the left half, one on the right: the left lingers.
    const points = [
      { x: 10, y: 20 },
      { x: 60, y: 20 },
      { x: 110, y: 20 },
    ];
    const pixels = renderHeat(points, [0, 10, 11], width, height)!;
    expect(alphaAt(pixels, width, 35, 20)).toBeGreaterThan(200);
    expect(alphaAt(pixels, width, 85, 20)).toBeGreaterThan(200);
    // More time runs from olive towards red-orange, which has less green.
    expect(greenAt(pixels, width, 35, 20)).toBeLessThan(
      greenAt(pixels, width, 85, 20),
    );
    expect(redAt(pixels, width, 85, 20)).toBeGreaterThan(100);
  });

  it("fades out away from the path", () => {
    const width = 80;
    const height = 80;
    const pixels = renderHeat(
      [
        { x: 10, y: 40 },
        { x: 70, y: 40 },
      ],
      null,
      width,
      height,
    )!;
    expect(alphaAt(pixels, width, 40, 40)).toBeGreaterThan(
      alphaAt(pixels, width, 40, 48),
    );
    expect(alphaAt(pixels, width, 40, 2)).toBe(0);
  });

  it("draws nothing when the path is off the canvas", () => {
    expect(
      renderHeat(
        [
          { x: -500, y: -500 },
          { x: -400, y: -500 },
        ],
        null,
        50,
        50,
      ),
    ).toBeNull();
  });
});
