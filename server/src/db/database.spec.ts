import { describe, expect, it, vi } from 'vitest';

import { numberArray, numberArrayParser } from 'src/db/database';

// Reads the binary form back the way PostgreSQL's array_recv does.
const decode = (parameter: unknown) => {
  const bytes = parameter as Buffer;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dimensions = view.getInt32(0);
  const header = { dimensions, hasNulls: view.getInt32(4), elementType: view.getInt32(8) };
  if (dimensions === 0) {
    return { ...header, values: [] as (number | null)[], length: bytes.byteLength, read: 12 };
  }
  const count = view.getInt32(12);
  const values: (number | null)[] = [];
  let offset = 20;
  for (let index = 0; index < count; index += 1) {
    const size = view.getInt32(offset);
    offset += 4;
    if (size === -1) {
      values.push(null);
    } else {
      values.push(view.getFloat64(offset));
      offset += size;
    }
  }
  return { ...header, lowerBound: view.getInt32(16), values, length: bytes.byteLength, read: offset };
};

describe(numberArray.name, () => {
  it('is a buffer, which node-postgres sends as a binary parameter', () => {
    expect(Buffer.isBuffer(numberArray([1, 2]))).toBe(true);
  });

  it('holds a one-dimensional double precision array starting at 1', () => {
    const decoded = decode(numberArray([1.5, -2.25, 0, 1e-300, Number.MAX_SAFE_INTEGER]));

    expect(decoded).toMatchObject({ dimensions: 1, hasNulls: 0, elementType: 701, lowerBound: 1 });
    expect(decoded.values).toEqual([1.5, -2.25, 0, 1e-300, Number.MAX_SAFE_INTEGER]);
    expect(decoded.read).toBe(decoded.length);
  });

  it('marks missing samples as null and says that it holds some', () => {
    const decoded = decode(numberArray([1, null, undefined, 4]));

    expect(decoded).toMatchObject({ hasNulls: 1, values: [1, null, null, 4] });
    expect(decoded.read).toBe(decoded.length);
  });

  it('keeps NaN and the infinities, which the text form of JSON cannot', () => {
    expect(decode(numberArray([NaN, Infinity, -Infinity])).values).toEqual([NaN, Infinity, -Infinity]);
  });

  it('writes an empty array with no dimensions', () => {
    expect(decode(numberArray([]))).toEqual({
      dimensions: 0,
      hasNulls: 0,
      elementType: 701,
      values: [],
      length: 12,
      read: 12,
    });
  });
});

const setupParser = () => {
  const fallback = vi.fn((text: string) => `fallback:${text}`);
  return { fallback, parse: numberArrayParser(fallback) };
};

describe(numberArrayParser.name, () => {
  it('reads a flat array of numbers and nulls itself', () => {
    const { fallback, parse } = setupParser();

    expect(parse('{1,2.5,NULL,-3e-7}')).toEqual([1, 2.5, null, -3e-7]);
    expect(parse('{}')).toEqual([]);
    expect(fallback).not.toHaveBeenCalled();
  });

  it('reads missing samples itself, telling NaN from NULL', () => {
    const { fallback, parse } = setupParser();

    expect(parse('{NaN,1,NULL,NaN,-2.5}')).toEqual([NaN, 1, null, NaN, -2.5]);
    expect(parse('{NaN}')).toEqual([NaN]);
    expect(fallback).not.toHaveBeenCalled();
  });

  it.each(['{Infinity}', '{NaN,-Infinity}', '{{1,2},{3,4}}', '{{NaN,2},{3,4}}', '[0:1]={1,2}'])(
    'leaves %s to the general reader',
    (text) => {
      const { parse } = setupParser();

      expect(parse(text)).toBe(`fallback:${text}`);
    },
  );
});
