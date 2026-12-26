import type { ActivityDetail } from "#lib/types.ts";

/**
 * A list of thousands of GPS samples as columns of small whole numbers, which compress to less than
 * half of what the samples do. Anything that would not come back exactly the same stays as it is.
 */
export type Packed =
  | unknown[]
  | { scale: number; steps: number[] }
  | { keys: string[] | null; columns: Packed[] };

const SCALES = [1, 10, 100, 1000, 10_000, 100_000, 1_000_000];
/** Differences between whole numbers up to here are exact. */
const LARGEST = 2 ** 52;

/** Each number as its difference from the one before, in units of the largest step that fits them all. */
function packNumbers(values: unknown[]): Packed {
  const steps = new Array<number>(values.length);
  for (const scale of SCALES) {
    let previous = 0;
    let index = 0;
    for (; index < values.length; index++) {
      const value = values[index];
      if (typeof value !== "number") return values;
      const whole = Math.round(value * scale);
      if (whole / scale !== value || Math.abs(whole) > LARGEST) break;
      steps[index] = whole - previous;
      previous = whole;
    }
    if (index === values.length) return { scale, steps };
  }
  return values;
}

/** How many values an item has. A loop, as Object.keys would make a list for each of thousands of items. */
function size(item: unknown): number {
  if (Array.isArray(item)) return item.length;
  let count = 0;
  for (const _ in item as object) count++;
  return count;
}

export function pack(items: unknown[]): Packed {
  const first = items[0];
  if (typeof first === "number") return packNumbers(items);
  if (typeof first !== "object" || first === null) return items;

  const isList = Array.isArray(first);
  const keys = Object.keys(first);
  if (!keys.length) return items;
  for (const item of items)
    if (Array.isArray(item) !== isList || size(item) !== keys.length)
      return items;

  const columns: Packed[] = [];
  for (const key of keys) {
    const values = items.map((item) => (item as Record<string, unknown>)[key]);
    if (values.includes(undefined)) return items;
    columns.push(pack(values));
  }
  return { keys: isList ? null : keys, columns };
}

/** Plain loops: this mostly runs once for a page, before the browser has compiled it, on phones too. */
export function unpack(packed: Packed): unknown[] {
  if (Array.isArray(packed)) return packed;
  if ("steps" in packed) {
    const { scale, steps } = packed;
    const values = new Array<number>(steps.length);
    let whole = 0;
    for (let index = 0; index < steps.length; index++) {
      whole += steps[index]!;
      values[index] = whole / scale;
    }
    return values;
  }
  const { keys } = packed;
  const columns = packed.columns.map(unpack);
  const rows: unknown[] = new Array(columns[0]!.length);
  for (let row = 0; row < rows.length; row++)
    rows[row] = keys ? {} : new Array(columns.length);
  for (let index = 0; index < columns.length; index++) {
    const key = keys ? keys[index]! : index;
    const column = columns[index]!;
    for (let row = 0; row < rows.length; row++)
      (rows[row] as Record<string, unknown>)[key] = column[row];
  }
  return rows;
}

type Lists = {
  track: ActivityDetail["track"];
  analysis: ActivityDetail["analysis"];
  heatmapRoute?: ActivityDetail["heatmapRoute"];
};

/** The same activity with every long list of samples changed by `change`. */
const withLists = (activity: Lists, change: (list: never) => unknown) => {
  const { track, analysis, heatmapRoute } = activity;
  return {
    ...activity,
    ...(track && {
      track: { ...track, coordinates: change(track.coordinates as never) },
    }),
    ...(analysis && {
      analysis: {
        ...analysis,
        profile: change(analysis.profile as never),
        route: change(analysis.route as never),
      },
    }),
    ...(heatmapRoute && { heatmapRoute: change(heatmapRoute as never) }),
  };
};

/**
 * What the string starts with, so that it is not JSON. A tab that was open while the server was upgraded
 * may still read it as that. It then fails, and SvelteKit loads the page anew with the new scripts.
 */
export const MARK = "packed:";

/** The activity as one string for its page. */
export const packActivity = (activity: ActivityDetail): string =>
  MARK + JSON.stringify(withLists(activity, pack));

export const unpackActivity = (packed: string): ActivityDetail =>
  withLists(
    JSON.parse(packed.slice(MARK.length)) as Lists,
    unpack,
  ) as ActivityDetail;
