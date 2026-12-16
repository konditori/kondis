import {
  activeGym,
  DEFAULT_KG_GYM_ID,
  DEFAULT_LB_GYM_ID,
  defaultGyms,
  type Gym,
  kiloSetup,
  normalizeGyms,
  UNLIMITED_PLATES,
  withKiloSetup,
} from 'src/strength/gyms';
import { describe, expect, it } from 'vitest';

const plates = [
  { weightKg: 20, count: 2 },
  { weightKg: 25, count: 8 },
];

describe('defaultGyms', () => {
  it('builds the kilo gym from bar, collar and plates, and a US gym in pounds', () => {
    const [kilo, pounds] = defaultGyms(15, 2.5, plates);
    expect(kilo).toMatchObject({
      id: DEFAULT_KG_GYM_ID,
      unit: 'kg',
      active: true,
      bar: 15,
      collar: 2.5,
      collarOn: true,
    });
    expect(kilo.bars).toContain(15);
    expect(kilo.plates).toEqual([
      { weight: 20, count: 2, color: null },
      { weight: 25, count: 8, color: null },
    ]);
    expect(pounds).toMatchObject({ id: DEFAULT_LB_GYM_ID, unit: 'lb', active: true, bar: 45, collarOn: false });
    expect(pounds.plates.every(({ count }) => count === null)).toBe(true);
  });

  it('starts the collar off, at 2.5 kg, when none is set', () => {
    expect(defaultGyms(20, 0, plates)[0]).toMatchObject({ collar: 2.5, collarOn: false });
  });
});

describe('normalizeGyms', () => {
  const fallback = defaultGyms(20, 0, plates);
  const gym = (changes: Partial<Gym>): Gym => ({ ...fallback[0], ...changes });

  it('keeps one active gym per unit and adds back a missing unit', () => {
    const gyms = normalizeGyms(
      [gym({ id: 'a', active: true }), gym({ id: 'b', active: true }), gym({ id: 'c', active: false })],
      fallback,
    );
    expect(gyms.filter((one) => one.unit === 'kg' && one.active).map(({ id }) => id)).toEqual(['a']);
    expect(activeGym(gyms, 'lb').id).toBe(DEFAULT_LB_GYM_ID);
  });

  it('makes the first gym of a unit active when none is', () => {
    const gyms = normalizeGyms([gym({ id: 'a', active: false }), gym({ id: 'b', active: false })], fallback);
    expect(activeGym(gyms, 'kg').id).toBe('a');
  });

  it('sorts bars with the current bar in them, and plates heaviest first without repeats', () => {
    const [tidy] = normalizeGyms(
      [
        gym({
          bars: [10, 20],
          bar: 15,
          plates: [
            { weight: 5, count: 2, color: null },
            { weight: 25, count: null, color: '#ff0000' },
            { weight: 5, count: 4, color: null },
          ],
        }),
      ],
      fallback,
    );
    expect(tidy.bars).toEqual([20, 15, 10]);
    expect(tidy.plates).toEqual([
      { weight: 25, count: null, color: '#ff0000' },
      { weight: 5, count: 2, color: null },
    ]);
  });

  it('drops a repeated id', () => {
    expect(
      normalizeGyms([gym({ id: 'a' }), gym({ id: 'a', bar: 10 })], fallback).filter(({ id }) => id === 'a'),
    ).toHaveLength(1);
  });
});

describe('kiloSetup and withKiloSetup', () => {
  it('mirrors the active kilo gym, with unlimited plates as a large count', () => {
    const gyms = defaultGyms(20, 0, plates);
    gyms[0] = { ...gyms[0], collarOn: true, plates: [{ weight: 25, count: null, color: null }] };
    expect(kiloSetup(gyms)).toEqual({ barKg: 20, collarKg: 2.5, plates: [{ weightKg: 25, count: UNLIMITED_PLATES }] });
  });

  it('applies an older client’s bar, collar and plates to the active kilo gym, keeping colours', () => {
    const gyms = defaultGyms(20, 0, plates);
    gyms[0] = { ...gyms[0], plates: [{ weight: 25, count: 8, color: '#123456' }] };
    const [kilo, pounds] = withKiloSetup(gyms, {
      barKg: 18,
      collarKg: 0,
      plates: [
        { weightKg: 25, count: 4 },
        { weightKg: 10, count: UNLIMITED_PLATES },
      ],
    });
    expect(kilo).toMatchObject({ bar: 18, collarOn: false });
    expect(kilo.bars).toContain(18);
    expect(kilo.plates).toEqual([
      { weight: 25, count: 4, color: '#123456' },
      { weight: 10, count: null, color: null },
    ]);
    expect(pounds).toBe(gyms[1]);
  });
});
