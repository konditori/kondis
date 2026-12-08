import { describe, expect, it } from 'vitest';

import { equipmentFromName } from 'src/strength/strengthlog-import';

describe(equipmentFromName.name, () => {
  it.each([
    ['Seated Axle Press', 'barbell'],
    ['Barbell hip thrust', 'barbell'],
    ['EZ-bar curl', 'barbell'],
    ['Trap bar deadlift', 'barbell'],
    ['Incline dumbbell press', 'dumbbell'],
    ['Kettlebell swing', 'kettlebell'],
    ['Cable fly', 'cable'],
    ['Smith machine squat', 'machine'],
    ['Pull-up bar hang', 'other'],
    ['Farmer’s walk', 'other'],
  ])('%s is done with a %s', (name, equipment) => {
    expect(equipmentFromName(name)).toBe(equipment);
  });
});
